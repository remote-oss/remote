/**
 * @fileoverview Clone Repository in Container Volume from a window on an SSH host that is also an engine, with no
 * Docker on this machine (card #5025, F-1302 AC-12, AC-21): the clone, its volume and its container are the host's,
 * and the repository's access check runs on the host, so a repository only this machine reaches is refused there,
 * though the editor has this machine's git.
 *
 * The row is a part of AC-12 (the whole row, confirmation included, is card #5061 in a fresh-profile launch): the confirmation before the clone is not read, since the profile's clone-trust record can only be
 * read by the harness, not cleared, and a launch whose earlier row gave the confirmation its Got It would make a read of it order-dependent.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepository,
  startServedRepository,
} from '../windows/broken-repository.ts';
import {
  editorEngine,
  localProgramLinked,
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
import {startCloneIn} from '../windows/clone-start.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  waitForDialog,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';

/** The repository the clone row serves, whose configuration builds on the run's own image. */
const REPOSITORY = 'c5025-ssh-clone';
/** The window on the host each row starts from. */
const ORIGIN = 'c5025-ssh-origin';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;
/** How long the clone, the build and the reload may take. */
const CLONE_MILLISECONDS = 900_000;

describe('Clone Repository in Container Volume from a window on an SSH host (card #5025)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;
  let served: ServedRepository | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    served = await startServedRepository('ssh-clone', REPOSITORY, {
      '.devcontainer/devcontainer.json': JSON.stringify({
        name: 'Ssh Clone',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
      'README.md': 'cloned on the SSH host\n',
    });
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await served?.stop();
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /** Opens the plain window `ORIGIN` on the host and waits until it reads its folder. */
  async function originWindow(): Promise<void> {
    await engineHost().inHost('mkdir', '-p', `/home/engine/${ORIGIN}`);
    await engineHost().open(ORIGIN);
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(ORIGIN, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      WINDOW_READS_FOLDER_MILLISECONDS,
    );
  }

  /** The host's lines of `docker` for `argv`, without empty ones. */
  async function hostLines(...argv: string[]): Promise<string[]> {
    return (await engineHost().inHost('docker', ...argv))
      .split('\n')
      .filter(line => line !== '');
  }

  /** Removes the host's containers and volumes of the clone of `url`. */
  async function removeHostClone(url: string): Promise<void> {
    await engineHost()
      .inHost(
        'sh',
        '-c',
        `docker rm -f $(docker ps -aq --filter label=vsch.local.repository=${url}) $(docker ps -aq --filter label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}); docker volume rm -f $(docker volume ls -q --filter label=vsch.local.repository=${url})`,
      )
      .catch(() => undefined);
  }

  it('F-1302 AC-12 (c5025-ssh-clone-part): the repository is cloned into a volume of the host, whose engine builds and starts its container, the window reloading in place into it', async () => {
    const url = served?.url ?? '';
    await originWindow();
    try {
      await startCloneIn(ORIGIN, url);
      await connectedToContainer(REPOSITORY, CLONE_MILLISECONDS);
      const state = await windowState(REPOSITORY);
      deepStrictEqual(
        {
          remoteName: state.remoteName,
          volumes: (
            await hostLines(
              'volume',
              'ls',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          containers: (
            await hostLines(
              'ps',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          editor: await editorEngine(),
        },
        {
          remoteName: 'dev-container',
          volumes: 1,
          containers: 1,
          editor: {dockerHost: null, dockerPrograms: []},
        },
      );
    } finally {
      await closeWindow(REPOSITORY).catch(() => undefined);
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(url);
    }
  });

  it('F-1302 AC-21 (c5025-ssh-unreachable): a repository only this machine reaches fails the host’s access check with its dialog, and the window stays on the host with no volume or container made', async () => {
    const onlyHere = await startServedRepository(
      'ssh-only-here',
      'only-here',
      {'README.md': 'only this machine reaches this repository\n'},
      {loopbackOnly: true},
    );
    const {url} = onlyHere;
    // This machine's own git reaches the repository, so only a check on the host can find it unreachable.
    const unlinkGit = localProgramLinked('git');
    await originWindow();
    try {
      await startCloneIn(ORIGIN, url);
      const dialog = await waitForDialog(ORIGIN, 300_000);
      const shown = {details: dialog.details, buttons: dialog.buttons};
      await answerDialog(ORIGIN, 'OK');
      const state = await windowState(ORIGIN);
      deepStrictEqual(
        {
          shown,
          remoteName: state.remoteName,
          title: withoutAdministratorMark(await windowTitle(ORIGIN)),
          after: await dialogOf(ORIGIN),
          notices: await notifications(ORIGIN),
          volumes: (
            await hostLines(
              'volume',
              'ls',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          containers: (
            await hostLines(
              'ps',
              '-aq',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
        },
        {
          shown: {
            details: `Cannot access the repository '${url}'.`,
            buttons: ['OK'],
          },
          remoteName: 'ssh-remote',
          title: `[${ORIGIN} [SSH: ${engineHost().alias}]]`,
          after: undefined,
          notices: [],
          volumes: 0,
          containers: 0,
        },
      );
    } finally {
      unlinkGit();
      await onlyHere.stop();
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(url);
    }
  });
});
