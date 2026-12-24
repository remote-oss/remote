/**
 * @fileoverview The dotfiles block in a container that a window on an SSH host reopened (card #5942, F-1007 AC-23): the
 * repository named in the client's User settings is cloned into the container of the host's own engine, its install
 * script runs after the postCreate command and before the postStart command, the marker exists, and Rebuild Container
 * does it again.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  clearSettings,
  MARKER,
  ORDER_FILE,
  REPOSITORIES,
  setting,
} from '../containers/dotfiles-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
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
  reloadingCommand,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hostLines} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const NAME = 'c5713-ssh-dotfiles';

describe('the dotfiles block in a container of an SSH host (card #5942, F-1007 AC-23)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;
  let served: ServedRepositories | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    served = await startServedRepositories('c5713-ssh', REPOSITORIES);
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await clearSettings();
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

  /** The container of the window's folder on the host's engine, and what the block left in it. */
  async function reading(folder: string): Promise<{
    container: string;
    order: string[];
    marker: string;
    target: string;
  }> {
    const hostEngine = engineHost();
    const [container = ''] = await hostLines(
      hostEngine,
      'ps',
      '-q',
      '--filter',
      `label=devcontainer.local_folder=${folder}`,
    );
    await waitFor(
      'the post-start command to have run',
      async () =>
        (
          await hostEngine
            .inHost('docker', 'exec', container, 'cat', ORDER_FILE)
            .catch(() => '')
        ).includes('poststart'),
      240_000,
    );
    function inContainer(script: string): Promise<string> {
      return hostEngine.inHost('docker', 'exec', container, 'sh', '-c', script);
    }
    return {
      container,
      order: (await inContainer(`cat ${ORDER_FILE}`))
        .split('\n')
        .filter(line => line !== ''),
      marker: (
        await inContainer(`[ -e /root/${MARKER} ] && echo marker; true`)
      ).trim(),
      target: (
        await inContainer(`[ -e /root/dotfiles/.vimrc ] && echo target; true`)
      ).trim(),
    };
  }

  it('F-1007 AC-23 (c5713-ssh-dotfiles): Reopen in Container from a window on the SSH host clones the repository into the container of the host’s engine, runs the install script between the post-create and post-start commands and writes the marker, and Rebuild Container, which makes a new container, does the same again', async () => {
    const hostEngine = engineHost();
    const folder = `/home/engine/${NAME}`;
    await hostEngine.inHost('rm', '-rf', folder);
    await hostEngine.inHost('mkdir', '-p', `${folder}/.devcontainer`);
    const configuration = JSON.stringify({
      name: NAME,
      build: {dockerfile: 'Dockerfile'},
      runArgs: runLabelArguments(),
      postCreateCommand: `echo postcreate >> ${ORDER_FILE}`,
      postStartCommand: `echo poststart >> ${ORDER_FILE}`,
    });
    await hostEngine.inHost(
      'sh',
      '-c',
      `printf '%s' '${configuration}' > ${folder}/.devcontainer/devcontainer.json; printf 'FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\\nRUN apk add --no-cache git\\n' > ${folder}/.devcontainer/Dockerfile`,
    );
    await setting('dotfiles.repository', served?.urlOf('basic') ?? '');
    await hostEngine.open(NAME);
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
      await startInWindow(NAME, 'remote-containers.reopenInContainer');
      await connectedToContainer(NAME, 900_000);
      const first = await reading(folder);
      await reloadingCommand(NAME, 'remote-containers.rebuildContainer');
      await connectedToContainer(NAME, 900_000);
      const rebuilt = await reading(folder);
      const done = {
        order: ['postcreate', 'install', 'poststart'],
        marker: 'marker',
        target: 'target',
      };
      const {container: firstContainer, ...firstReading} = first;
      const {container: rebuiltContainer, ...rebuiltReading} = rebuilt;
      deepStrictEqual(
        [firstReading, rebuiltReading, rebuiltContainer !== firstContainer],
        [done, done, true],
        `the order file, the marker and the clone after the reopen and after the rebuild, and whether the rebuild made a new container: ${JSON.stringify([first, rebuilt])}`,
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await hostEngine
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=${folder})`,
        )
        .catch(() => undefined);
    }
  });
});
