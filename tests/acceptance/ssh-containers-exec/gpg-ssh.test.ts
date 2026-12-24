/**
 * @fileoverview GnuPG agent forwarding on a host that is reached over Remote - SSH (card #5878, F-1004 AC-29): the SSH
 * account has no GnuPG home, and Reopen in Container for an image that ships `gpg` connects the first time, runs every
 * lifecycle command and leaves no keyring file in the container. The editor's own GnuPG home is the run's, empty.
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
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hostLines} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const NO_HOME = 'c5878-ssh-no-gnupg';
const FILES = '^(pubring[.]kbx|pubring[.]gpg|trustdb[.]gpg)$';

describe('GnuPG agent forwarding for a window of an SSH host (card #5878, F-1004)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;
  let kept = false;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    kept =
      (
        await host.inHost(
          'sh',
          '-c',
          'if [ -e "$HOME/.gnupg" ]; then mv "$HOME/.gnupg" "$HOME/.gnupg.c5878"; echo kept; fi',
        )
      ).trim() === 'kept';
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    if (kept) {
      await host?.inHost(
        'sh',
        '-c',
        'rm -rf "$HOME/.gnupg"; mv "$HOME/.gnupg.c5878" "$HOME/.gnupg"',
      );
    }
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /** The ids of the Docker objects of the host: containers, volumes and images. */
  async function objectsOfHost(): Promise<string[]> {
    const lines = await Promise.all([
      hostLines(engineHost(), 'ps', '-a', '-q', '--no-trunc'),
      hostLines(engineHost(), 'volume', 'ls', '-q'),
      hostLines(engineHost(), 'image', 'ls', '-q', '--no-trunc'),
    ]);
    return lines.flat();
  }

  it('F-1004 AC-29 (c5878-ssh-no-gnupg): with no GnuPG home on the SSH account, Reopen in Container of an image that ships gpg connects the first time, runs the initialize, onCreate and postAttach commands, removes no Docker object and leaves no pubring.kbx, pubring.gpg or trustdb.gpg in the container', async () => {
    const host = engineHost();
    const folder = `/home/engine/${NO_HOME}`;
    await host.inHost('rm', '-rf', folder);
    await host.inHost('mkdir', '-p', `${folder}/.devcontainer`);
    const configuration = JSON.stringify({
      name: NO_HOME,
      build: {dockerfile: 'Dockerfile'},
      runArgs: runLabelArguments(),
      initializeCommand: 'touch marker-initialize',
      onCreateCommand: 'touch marker-create',
      postAttachCommand: 'touch marker-attach',
    });
    await host.inHost(
      'sh',
      '-c',
      `printf '%s' '${configuration}' > ${folder}/.devcontainer/devcontainer.json; printf 'FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\\nRUN apk add --no-cache gnupg\\n' > ${folder}/.devcontainer/Dockerfile`,
    );
    const before = await objectsOfHost();
    await host.open(NO_HOME);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(NO_HOME, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      await startInWindow(NO_HOME, 'remote-containers.reopenInContainer');
      await connectedToContainer(NO_HOME, 900_000);
      await waitFor(
        'the three markers of the lifecycle commands',
        async () =>
          (await host.inHost('sh', '-c', `ls ${folder} | grep -c '^marker-'`))
            .trim()
            .startsWith('3'),
        120_000,
      );
      const [container] = await hostLines(
        host,
        'ps',
        '-q',
        '--filter',
        `label=devcontainer.local_folder=${folder}`,
      );
      const after = await objectsOfHost();
      deepStrictEqual(
        [
          before.filter(each => !after.includes(each)),
          await hostLines(
            host,
            'ps',
            '--filter',
            `id=${String(container)}`,
            '--format',
            '{{.State}}',
          ),
          await host.inHost(
            'docker',
            'exec',
            String(container),
            'sh',
            '-c',
            `command -v gpg >/dev/null && echo gpg; ls -A /root/.gnupg 2>/dev/null | grep -Ec '${FILES}'; true`,
          ),
        ],
        [[], ['running'], 'gpg\n0\n'],
      );
    } finally {
      await closeWindow(NO_HOME).catch(() => undefined);
      await host
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=${folder})`,
        )
        .catch(() => undefined);
    }
  });
});
