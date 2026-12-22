/**
 * @fileoverview Explore a Volume in a window on an SSH host that is also an engine (card #4890, F-0705 AC-26 and
 * AC-16b): the command reaches the host's own Docker through the window's exec server. With that Docker unreachable the
 * dialog is the one of a window that already has a remote, with Retry, Close Remote and More Actions... and no Cancel,
 * and with it reachable a picked volume of the host opens the window on the host's engine.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch. The host is a
 * Linux container of the job's own engine, so the programs the rows put on it are shell scripts.
 */

import {deepStrictEqual} from 'node:assert';
import {
  editorEngine,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  inWindow,
  nextEmptyWindow,
  reopenInContainer,
  runLabelArguments,
  connectedToContainer,
  openWindowNames,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  allQuickPickRows,
  answerDialog,
  chooseQuickPickRow,
  pressEscape,
  quickPickFacts,
  statusBarText,
  windowTitle,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.inspectVolume';
const NAME = 'c3991-remote-down';
const MORE = 'c3991-remote-more';
const CLOSE = 'c3991-remote-close';
const EXPLORE = 'c0705-ssh-explore';
const REOPEN = 'c1302-ssh-reopen';
/** The name the harness gives the window of an explored volume: its title's folder, `volume`. */
const EXPLORED = 'volume';
const DOCKER_PATH = 'dev.containers.dockerPath';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

const DETAIL =
  'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.';

describe('Explore a Volume in a window on an SSH host that is also an engine (card #4890)', function () {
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

  /** Puts a `docker` on the host, in the account's folder `name`, that says the daemon is not there, and gives its path. */
  async function daemonDownProgram(name: string): Promise<string> {
    const folder = `/home/engine/${name}-program`;
    await engineHost().inHost(
      'sh',
      '-c',
      `mkdir -p ${folder} && printf '#!/bin/sh\\necho "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2\\nexit 1\\n' > ${folder}/docker && chmod 755 ${folder}/docker`,
    );
    return `${folder}/docker`;
  }

  /** Runs `steps` in a window on the host whose Docker is down after the command, and puts everything back. */
  async function inDownWindow(
    name: string,
    steps: () => Promise<void>,
  ): Promise<void> {
    await setUserSetting(DOCKER_PATH, await daemonDownProgram(name));
    await engineHost().open(name);
    try {
      startInWindow(name, COMMAND).catch(() => undefined);
      await steps();
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(DOCKER_PATH, undefined);
      await engineHost()
        .inHost('rm', '-rf', `/home/engine/${name}-program`)
        .catch(() => undefined);
    }
  }

  it('F-0705 AC-16b (c3991-remote-down): the dialog offers Retry, Close Remote and More Actions... and no Cancel, and Retry shows it again', async () => {
    await inDownWindow(NAME, async () => {
      const first = await waitForDialog(NAME);
      await answerDialog(NAME, 'Retry');
      const again = await waitForDialog(NAME);
      await pressEscape(NAME);
      deepStrictEqual(
        [first, again],
        Array.from({length: 2}, () => ({
          message: '',
          details: DETAIL,
          buttons: coreButtons(['Close Remote', 'More Actions...', 'Retry']),
        })),
      );
    });
  });

  it('F-0705 AC-16b (c3991-remote-more): More Actions... opens the pick of Retry, Open Recent... and Open Documentation', async () => {
    await inDownWindow(MORE, async () => {
      await waitForDialog(MORE);
      await answerDialog(MORE, 'More Actions...');
      await waitFor(
        'the pick of More Actions...',
        async () => (await quickPickFacts(MORE)) !== undefined,
        30_000,
      );
      const labels = (await allQuickPickRows(MORE)).map(entry => entry.label);
      await pressEscape(MORE);
      deepStrictEqual(labels, [
        'Retry',
        'Open Recent...',
        'Open Documentation',
      ]);
    });
  });

  it('F-0705 AC-16b (c3991-remote-close): Close Remote ends the window’s connection: its extension host deactivates', async () => {
    await inDownWindow(CLOSE, async () => {
      await waitForDialog(CLOSE);
      const before = windowEvents(CLOSE).length;
      await answerDialog(CLOSE, 'Close Remote');
      await waitFor(
        'the window to end its connection',
        () =>
          Promise.resolve(
            windowEvents(CLOSE)
              .slice(before)
              .some(each => each.event === 'deactivated'),
          ),
        60_000,
      );
    });
  });

  it('F-0705 AC-26 (c0705-ssh-explore): a volume of the host picked in an SSH window opens the window on the host’s engine, on the volume, with the editor having no engine of its own', async () => {
    const volume = runScopedName(EXPLORE);
    await engineHost().inHost('docker', 'volume', 'create', volume);
    await engineHost().open(EXPLORE);
    try {
      const windowsBefore = openWindowNames().length;
      await startInWindow(EXPLORE, COMMAND);
      await waitForQuickPick(EXPLORE, 120_000);
      await chooseQuickPickRow(EXPLORE, ` ${volume}`);
      await waitFor(
        'the explore window',
        () => Promise.resolve(openWindowNames().includes(EXPLORED)),
        120_000,
      );
      await connectedToContainer(EXPLORED, 240_000).catch(
        async (caught: unknown) => {
          throw new Error(
            `${String(caught)}; the window reads ${JSON.stringify(await windowState(EXPLORED))}`,
            {cause: caught},
          );
        },
      );
      const state = await windowState(EXPLORED);
      const connected = {
        remoteName: state.remoteName,
        title: await windowTitle(EXPLORED),
        windows: openWindowNames().length - windowsBefore,
        indicator: await statusBarText(EXPLORED, 'status.host'),
        mounted: (
          await engineHost().inHost(
            'docker',
            'ps',
            '--filter',
            `volume=${volume}`,
            '--format',
            '{{.ID}}',
          )
        )
          .trim()
          .split('\n')
          .filter(line => line !== '').length,
        editor: await editorEngine(),
      };
      const empty = await nextEmptyWindow(() =>
        inWindow(EXPLORED, 'workbench.action.remote.close'),
      );
      const local = await windowState(empty);
      deepStrictEqual(
        {
          connected,
          closed: {remoteName: local.remoteName, folders: local.folders},
        },
        {
          connected: {
            remoteName: 'dev-container',
            title: '[volume [Inspect Volume]]',
            windows: 0,
            indicator: 'Inspect Volume',
            mounted: 1,
            editor: {dockerHost: null, dockerPrograms: []},
          },
          closed: {remoteName: null, folders: []},
        },
      );
      await closeWindow(empty).catch(() => undefined);
    } finally {
      await closeWindow(EXPLORED).catch(() => undefined);
      await closeWindow(EXPLORE).catch(() => undefined);
      await engineHost()
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter volume=${volume}); docker volume rm -f ${volume}`,
        )
        .catch(() => undefined);
    }
  });

  it('F-1302 AC-1 (c1302-ssh-reopen): Reopen in Container in a window on the SSH host reloads that window in place into its container, made on the host’s engine and not on this machine, whose editor has no engine of its own', async () => {
    const host = engineHost();
    await host.holdsDevContainerImage();
    await host.inHost(
      'sh',
      '-c',
      `mkdir -p /home/engine/${REOPEN}/.devcontainer && printf '%s' '${JSON.stringify(
        {
          name: 'Ssh Reopen',
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: runLabelArguments(),
        },
      )}' > /home/engine/${REOPEN}/.devcontainer/devcontainer.json`,
    );
    await host.open(REOPEN);
    try {
      const before = (await windowState(REOPEN)).remoteName;
      await reopenInContainer(REOPEN, 600_000);
      const state = await windowState(REOPEN);
      deepStrictEqual(
        {
          before,
          remoteName: state.remoteName,
          mounted: (
            await host.inHost(
              'docker',
              'ps',
              '--filter',
              `label=devcontainer.local_folder=/home/engine/${REOPEN}`,
              '--format',
              '{{.ID}}',
            )
          )
            .trim()
            .split('\n')
            .filter(line => line !== '').length,
          editor: await editorEngine(),
        },
        {
          before: 'ssh-remote',
          remoteName: 'dev-container',
          mounted: 1,
          editor: {dockerHost: null, dockerPrograms: []},
        },
      );
    } finally {
      await closeWindow(REOPEN).catch(() => undefined);
      await host
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=/home/engine/${REOPEN})`,
        )
        .catch(() => undefined);
    }
  });
});
