/**
 * @fileoverview The host-requirements dialog of a Reopen in Container from a Remote-SSH window (F-0206 AC-44): the
 * dialog appears, Cancel leaves the SSH window as it was, and Continue connects with no limit.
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
  connectedToContainer,
  inWindow,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The window, and the folder of the host it opens. */
const NAME = 'c5566-ssh-window';
const FOLDER = `/home/engine/${NAME}`;

/** The message of the host-requirements dialog, and the shape of its details: the daemon’s figures, then the configuration’s. */
const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';
const DETAILS =
  /^Docker daemon: CPUs \d+, RAM [\d.]+gb(, GPU)?\s*devcontainer\.json: CPUs 4096, RAM 512gb$/;

describe('The host-requirements dialog from a Remote-SSH window (F-0206 AC-44)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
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

  /** Where the window is: its remote, its authority and its folders. */
  async function placeOf(): Promise<{
    remoteName: string | null;
    remoteAuthority: string | null;
    folders: string[];
  }> {
    const {remoteName, remoteAuthority, folders} = await windowState(NAME);
    return {remoteName, remoteAuthority, folders};
  }

  /** The containers of the host's daemon that were made for the folder, one id per line. */
  async function containersOfFolder(): Promise<string[]> {
    return (
      await engineHost().inHost(
        'docker',
        'ps',
        '-aq',
        '--filter',
        `label=devcontainer.local_folder=${FOLDER}`,
      )
    )
      .split('\n')
      .filter(line => line !== '');
  }

  /** Starts Reopen in Container in the window and gives the dialog it raises, with the command still pending. */
  async function reopenToDialog(): Promise<{
    message: string;
    details: string;
    buttons: string[];
    running: Promise<unknown>;
  }> {
    const running = inWindow(NAME, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(NAME, 300_000);
    return {
      message: dialog.message,
      details: dialog.details,
      buttons: [...dialog.buttons].sort(),
      running,
    };
  }

  it('F-0206 AC-44 (c5566-ssh-window): for a Remote-SSH window on a folder with unmet cpus and memory, Reopen in Container shows the dialog, Cancel leaves the SSH window as it was with no container, and Continue connects with no limit applied', async () => {
    await engineHost().inHost('rm', '-rf', FOLDER);
    await engineHost().inHost('mkdir', '-p', `${FOLDER}/.devcontainer`);
    const configuration = JSON.stringify({
      name: 'Ssh Requirements',
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      hostRequirements: {cpus: 4096, memory: '512gb'},
    });
    await engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '${configuration.replaceAll("'", "'\\''")}' > ${FOLDER}/.devcontainer/devcontainer.json`,
    );
    await engineHost().open(NAME);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(NAME, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      const before = await placeOf();
      const cancelled = await reopenToDialog();
      await answerDialog(NAME, 'Cancel');
      await cancelled.running;
      const afterCancel = {
        place: await placeOf(),
        containers: await containersOfFolder(),
      };
      const continued = await reopenToDialog();
      await answerDialog(NAME, 'Continue');
      // The window reloads into the container, which ends the command's own call.
      await continued.running.catch(() => undefined);
      await connectedToContainer(NAME, 900_000);
      const [containerId = ''] = await containersOfFolder();
      const limits = (
        await engineHost().inHost(
          'docker',
          'inspect',
          '--format',
          '{{.HostConfig.NanoCpus}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}}',
          containerId,
        )
      ).trim();
      deepStrictEqual(
        {
          before,
          dialogs: [cancelled, continued].map(shown => ({
            message: shown.message,
            details: DETAILS.test(shown.details),
            buttons: shown.buttons,
          })),
          afterCancel,
          limits,
        },
        {
          before: {...before, remoteName: 'ssh-remote'},
          dialogs: [cancelled, continued].map(() => ({
            message: MESSAGE,
            details: true,
            buttons: coreButtons(['Cancel', 'Continue']).sort(),
          })),
          afterCancel: {place: before, containers: []},
          limits: '0 0 0',
        },
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await engineHost()
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=${FOLDER}); rm -rf ${FOLDER}`,
        )
        .catch(() => undefined);
    }
  });
});
