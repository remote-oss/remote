/**
 * @fileoverview Clone Repository in Container Volume from a window on an SSH host that is also an engine, in a launch
 * of its own (card #5061, F-1302 AC-12): its profile is fresh, so the clone warning has never been given in it and the
 * row reads it whole, and the repository is cloned into a volume of the host, whose engine builds and starts its
 * container, the window reloading in place into it.
 *
 * The other files of ssh-containers-exec give the warning to the profile they share, so they run the row without its
 * confirmation read: no row can clear the clone-trust record of a running editor.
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
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  runLabelArguments,
  variable,
  windowState,
} from '../windows/harness.ts';
import {startCloneIn} from '../windows/clone-start.ts';
import {
  hostLines,
  ORIGIN,
  originWindow,
  removeHostClone,
} from './host-clone.ts';

/** The repository the clone row serves, whose configuration builds on the run's own image. */
const REPOSITORY = 'c5025-ssh-clone';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the clone, the build and the reload may take. */
const CLONE_MILLISECONDS = 900_000;

describe('Clone Repository in Container Volume from a window on an SSH host in a profile that never gave the warning (card #5061)', function () {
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

  it('F-1302 AC-12 (c5025-ssh-clone): the clone warning shows, and the repository is cloned into a volume of the host, whose engine builds and starts its container, the window reloading in place into it', async () => {
    const url = served?.url ?? '';
    await originWindow(engineHost());
    try {
      const {warned} = await startCloneIn(ORIGIN, url);
      await connectedToContainer(REPOSITORY, CLONE_MILLISECONDS);
      const state = await windowState(REPOSITORY);
      deepStrictEqual(
        {
          warned,
          remoteName: state.remoteName,
          volumes: (
            await hostLines(
              engineHost(),
              'volume',
              'ls',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          containers: (
            await hostLines(
              engineHost(),
              'ps',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          editor: await editorEngine(),
        },
        {
          warned: true,
          remoteName: 'dev-container',
          volumes: 1,
          containers: 1,
          editor: {dockerHost: null, dockerPrograms: []},
        },
      );
    } finally {
      await closeWindow(REPOSITORY).catch(() => undefined);
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(engineHost(), url);
    }
  });
});
