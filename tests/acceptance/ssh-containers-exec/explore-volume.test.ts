/**
 * @fileoverview Explore a Volume in a window on an SSH host that is also an engine (card #4890, F-0705 AC-26 and
 * AC-16b): the command reaches the host's own Docker through the window's exec server. With that Docker unreachable the
 * dialog is the one of a window that already has a remote, with Retry, Close Remote and More Actions... and no Cancel,
 * and with it reachable a picked volume of the host opens the window on the host's engine.
 *
 * A volume cloned from a window on the host whose build fails keeps the host in its Recovery Container window and in the
 * build retried from it (card #6003, F-0410 AC-16 and AC-19).
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch. The host is a
 * Linux container of the job's own engine, so the programs the rows put on it are shell scripts.
 */

import {deepStrictEqual} from 'node:assert';
import {startServedRepository} from '../windows/broken-repository.ts';
import {
  localDocker,
  sampledBootstrapVolumes,
} from '../windows/bootstrap-volumes.ts';
import {startCloneIn} from '../windows/clone-start.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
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
  recentlyOpenedIn,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {type Sampled, sampledWindow} from '../windows/sampled-window.ts';
import {
  hostLines,
  ORIGIN,
  originWindow,
  removeHostClone,
} from './host-clone.ts';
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
/** The repository whose build always fails, and the folder and window of its clone. */
const BROKEN = 'c6003-ssh-recovery';
/** The repository whose build always fails when cloned for the failure dialog's row, and its folder and window. */
const DIALOG_CLONE = 'c6027-ssh-clone-dialog';
/** The generic detail of a build that fails (S034), as the local clone's dialog has it. */
const SETUP_FAILED = 'An error occurred setting up the container.';
/** The failure dialog's offer of the Recovery Container. */
const RECOVERY_BUTTON = 'Edit devcontainer.json in Recovery Container';
/** How long the clone, its failing build and the windows after it may take. */
const CLONE_MILLISECONDS = 900_000;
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

  /** What follows the first `@` of `authority`: the outer hop of a dev container window, empty for a window with none. */
  function outerHopOf(authority: string | null): string {
    return (authority ?? '').split('@').slice(1).join('@');
  }

  /**
   * The authority of the newest window on the clone's folder in the editor's Open Recent list, which a dev container
   * window records for itself and cannot report through its agent; none while the list holds no such window.
   */
  async function cloneAuthority(): Promise<string | null> {
    const entry = (await recentlyOpenedIn('local').catch(() => [])).find(
      each =>
        each.remoteAuthority?.startsWith('dev-container+') === true &&
        each.uri.endsWith(`/workspaces/${BROKEN}`),
    );
    return entry?.remoteAuthority ?? null;
  }

  /** Waits, up to `milliseconds`, until the newest authority of the clone's folder is another than `previous`; a wait that gives up is read as the value it has. */
  async function cloneAuthorityAfter(
    previous: string | null,
    milliseconds: number,
  ): Promise<string | null> {
    await waitFor(
      'the clone folder’s window in the Open Recent list',
      async () => {
        const current = await cloneAuthority();
        return current !== null && current !== previous;
      },
      milliseconds,
    ).catch(() => undefined);
    return cloneAuthority();
  }

  it('F-0410 AC-16, AC-19 (c6003-ssh-recovery): a volume cloned from a window on the SSH host whose build fails opens its Recovery Container window, and the build retried from it, on the same host: the windows keep the host in their authority, the retry runs on the host’s engine with the edit made in the recovery window, and the failure dialog has the same four buttons', async function () {
    this.timeout(2_400_000);
    const engine = engineHost();
    await engine.holdsDevContainerImage();
    const served = await startServedRepository('ssh-recovery', BROKEN, {
      '.devcontainer/Dockerfile': `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN exit 1\n`,
      '.devcontainer/devcontainer.json': JSON.stringify({
        name: 'Ssh Recovery',
        build: {dockerfile: 'Dockerfile'},
        runArgs: runLabelArguments(),
      }),
    });
    function hostLinesOf(...argv: string[]): Promise<string[]> {
      return hostLines(engine, ...argv);
    }
    function hostDocker(...argv: string[]): Promise<string> {
      return engine.inHost('docker', ...argv);
    }
    try {
      await originWindow(engine);
      await startCloneIn(ORIGIN, served.url);
      const failed = await waitForDialog(BROKEN, CLONE_MILLISECONDS);
      // The first attempt's window carries the hop too, so the recovery window is the one that is another.
      const firstAuthority = await cloneAuthorityAfter(null, 60_000);
      await answerDialog(BROKEN, RECOVERY_BUTTON);
      // A window that does not connect is read as a value below, not waited for until the end of the row.
      const recoveryConnected = await connectedToContainer(
        BROKEN,
        CLONE_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      );
      const recoveryAuthority = await cloneAuthorityAfter(
        firstAuthority,
        60_000,
      );
      const [volume = ''] = await hostLinesOf(
        'volume',
        'ls',
        '--filter',
        `label=vsch.local.repository=${served.url}`,
        '--format',
        '{{.Name}}',
      );
      const [recovery = ''] = await hostLinesOf(
        'ps',
        '-a',
        '-q',
        '--filter',
        `label=vsch.local.volume=${volume}`,
      );
      // An edit of the working tree, never committed, which the build that follows must find in the volume.
      await hostDocker(
        'exec',
        recovery,
        'sh',
        '-c',
        `echo c6003 > /workspaces/${BROKEN}/c6003-edit.txt`,
      ).catch(() => undefined);
      const mountedVolumes = sampledBootstrapVolumes(
        (...argv) => hostDocker(...argv),
        [recovery],
      );
      if (recoveryConnected) {
        await startInWindow(
          BROKEN,
          'remote-containers.reopenInContainer',
        ).catch(() => undefined);
      }
      const again = recoveryConnected
        ? await waitForDialog(BROKEN, CLONE_MILLISECONDS).catch(() => ({
            buttons: [],
            details: '',
          }))
        : {buttons: [], details: ''};
      const retryAuthority = await cloneAuthorityAfter(
        recoveryAuthority,
        120_000,
      );
      const mounted = await mountedVolumes();
      const attempted = mounted.at(-1);
      const edit =
        attempted === undefined
          ? ''
          : (
              await hostDocker(
                'run',
                '--rm',
                '--entrypoint',
                'cat',
                '-v',
                `${attempted}:/workspaces`,
                variable('HARNESS_DEVCONTAINER_IMAGE'),
                `/workspaces/${BROKEN}/c6003-edit.txt`,
              ).catch(() => '')
            ).trim();
      const hostVolumes = await hostLinesOf(
        'volume',
        'ls',
        '--filter',
        `label=vsch.local.repository=${served.url}`,
        '--format',
        '{{.Name}}',
      );
      const clientVolumes = (
        await localDocker(
          'volume',
          'ls',
          '--filter',
          `label=vsch.local.repository=${served.url}`,
          '--format',
          '{{.Name}}',
        )
      )
        .split('\n')
        .filter(line => line !== '');
      deepStrictEqual(
        {
          failed: failed.buttons,
          recoveryConnected,
          recoveryHop: outerHopOf(recoveryAuthority),
          retryHop: outerHopOf(retryAuthority),
          buttons: again.buttons,
          details: again.details,
          mounted,
          edit,
          hostVolumes,
          clientVolumes,
        },
        {
          failed: cloneFailureButtons(),
          recoveryConnected: true,
          recoveryHop: `ssh-remote+${engine.alias}`,
          retryHop: `ssh-remote+${engine.alias}`,
          buttons: cloneFailureButtons(),
          details: failed.details,
          mounted: [volume],
          edit: 'c6003',
          hostVolumes: [volume],
          clientVolumes: [],
        },
      );
    } finally {
      await closeWindow(BROKEN).catch(() => undefined);
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(engine, served.url);
      await served.stop();
    }
  });

  it('F-0410 AC-24 (c6027-ssh-clone-dialog): a volume cloned from a window on the SSH host whose build fails shows the four buttons of the local clone’s dialog, in its order and with its detail, with the Recovery Container edit button, and no [SSH: title bracket during the attempt', async function () {
    this.timeout(2_400_000);
    const engine = engineHost();
    await engine.holdsDevContainerImage();
    const served = await startServedRepository(
      'ssh-clone-dialog',
      DIALOG_CLONE,
      {
        '.devcontainer/Dockerfile': `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN exit 1\n`,
        '.devcontainer/devcontainer.json': JSON.stringify({
          name: 'Ssh Clone Dialog',
          build: {dockerfile: 'Dockerfile'},
          runArgs: runLabelArguments(),
        }),
      },
    );
    let stopSampling: (() => Promise<Sampled>) | undefined;
    try {
      await originWindow(engine);
      // The attempt's window is the one named for the clone's folder; the window the clone starts in is titled for the host until it reloads.
      stopSampling = sampledWindow(DIALOG_CLONE);
      await startCloneIn(ORIGIN, served.url);
      const dialog = await waitForDialog(DIALOG_CLONE, CLONE_MILLISECONDS);
      const seen = await stopSampling();
      stopSampling = undefined;
      deepStrictEqual(
        {
          buttons: dialog.buttons,
          details: dialog.details,
          sshInTitle: seen.titles.some(title => title.includes('[SSH: ')),
          edit: dialog.buttons.includes(RECOVERY_BUTTON),
        },
        {
          buttons: cloneFailureButtons(),
          details: SETUP_FAILED,
          sshInTitle: false,
          edit: true,
        },
      );
    } finally {
      await stopSampling?.().catch(() => undefined);
      await closeWindow(DIALOG_CLONE).catch(() => undefined);
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(engine, served.url);
      await served.stop();
    }
  });
});
