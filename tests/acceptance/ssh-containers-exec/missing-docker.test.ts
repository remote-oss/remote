/**
 * @fileoverview Reopen in Container in a window on an SSH host that has no Docker program to run (card #4953, F-0201
 * AC-13): the remote host's dialog, with OK alone, on every attempt. The window is one of the engine host on the
 * CLI-source editor, so it has the exec server that the command needs before it checks the program.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  inWindow,
  onContainerAs,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, waitForDialogReading} from '../windows/renderer.ts';

const DOCKER_PATH = 'dev.containers.dockerPath';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const MISSING = 'docker-c4902-missing';
const MESSAGE = 'Docker version 17.12.0 or later required on remote host.';

describe('Reopen in Container on an SSH host that has no Docker program to run (card #4953)', function () {
  this.timeout(900_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /**
   * Opens a window on a folder of the host that has a dev container configuration, reopens it in a container twice, and
   * gives what each attempt showed and the window's remote after them.
   */
  async function reopenTwice(
    name: string,
  ): Promise<{shown: unknown[]; remoteName: string | null | undefined}> {
    const folder = `/home/engine/${name}`;
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    await engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '{"image": "x"}' > ${folder}/.devcontainer/devcontainer.json`,
    );
    await engineHost().open(name);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(name, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      const shown: unknown[] = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        shown.push(await waitForDialogReading(name, 60_000));
        await answerDialog(name, 'OK');
        await running.catch(() => undefined);
      }
      return {shown, remoteName: (await windowState(name)).remoteName};
    } finally {
      await closeWindow(name).catch(() => undefined);
      await engineHost()
        .inHost('rm', '-rf', folder)
        .catch(() => undefined);
    }
  }

  it('F-0201 AC-13 (c4902-ssh-missing): a name other than docker that the host lacks shows S145 with the name and OK alone on every attempt, and OK leaves the window on the host', async () => {
    await setUserSetting(DOCKER_PATH, MISSING);
    try {
      deepStrictEqual(await reopenTwice('c4953-missing-name'), {
        shown: Array.from({length: 2}, () => ({
          message: MESSAGE,
          details: `Command not found: '${MISSING}'.`,
          buttons: ['OK'],
          primary: 'OK',
          kind: 'error',
        })),
        remoteName: 'ssh-remote',
      });
    } finally {
      await setUserSetting(DOCKER_PATH, undefined);
    }
  });

  it('F-0201 AC-13 (c4953-default-docker): the default docker that the host lacks shows S145 alone (the one text the editor draws as the detail), with no Command not found sentence, and OK alone on every attempt, and OK leaves the window on the host', async () => {
    const found = (
      await onContainerAs(
        engineHost().engine.container,
        'root',
        'sh',
        '-c',
        'command -v docker',
      )
    ).trim();
    const hidden = '/root/docker.hidden';
    await onContainerAs(
      engineHost().engine.container,
      'root',
      'sh',
      '-c',
      `mv ${found} ${hidden} && { command -v docker; test $? -ne 0; }`,
    );
    try {
      deepStrictEqual(await reopenTwice('c4953-default-docker'), {
        shown: Array.from({length: 2}, () => ({
          message: '',
          details: MESSAGE,
          buttons: ['OK'],
          primary: 'OK',
          kind: 'error',
        })),
        remoteName: 'ssh-remote',
      });
    } finally {
      await onContainerAs(
        engineHost().engine.container,
        'root',
        'mv',
        hidden,
        found,
      );
    }
  });
});
