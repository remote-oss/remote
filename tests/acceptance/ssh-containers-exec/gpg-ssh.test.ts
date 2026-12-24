/**
 * @fileoverview GnuPG agent forwarding on a host that is reached over Remote - SSH (card #5878, F-1004 AC-29): the SSH
 * account has no GnuPG home, and Reopen in Container for an image that ships `gpg` connects the first time, runs every
 * lifecycle command and leaves no keyring file in the container. With a GnuPG home on the SSH account (F-1004 AC-21) the
 * container gets that account's keyring and its agent's socket, not the local machine's. The editor's own GnuPG home is
 * the run's, empty.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {primaryFingerprints} from '../containers-agent/gpg-support.ts';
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
  onContainerAs,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hostLines} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const NO_HOME = 'c5878-ssh-no-gnupg';
const KEYRING = 'c5878-ssh-keyring';
const HOST_KEY = 'c5878 SSH Host <c5878@example.invalid>';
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

  /** The editor's own GnuPG home of the run, which has no keyring. */
  function localHome(): string {
    return path.join(variable('HARNESS_RUN_FOLDER'), 'gnupg');
  }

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

  /** Writes the folder `name` of the SSH account: an image that ships gpg, with the configuration's `extra` members. */
  async function writtenFolder(
    name: string,
    extra: Record<string, string>,
  ): Promise<string> {
    const folder = `/home/engine/${name}`;
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    const configuration = JSON.stringify({
      name,
      build: {dockerfile: 'Dockerfile'},
      runArgs: runLabelArguments(),
      ...extra,
    });
    await engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '${configuration}' > ${folder}/.devcontainer/devcontainer.json; printf 'FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\\nRUN apk add --no-cache gnupg\\n' > ${folder}/.devcontainer/Dockerfile`,
    );
    return folder;
  }

  /** Opens the folder `name` of the SSH account in a window and reopens it in its container, until it is connected. */
  async function reopenedInContainer(name: string): Promise<void> {
    await engineHost().open(name);
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(name, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      240_000,
    );
    await startInWindow(name, 'remote-containers.reopenInContainer');
    await connectedToContainer(name, 900_000);
  }

  /** The id of the running container of `folder` of the SSH account. */
  async function containerOfFolder(folder: string): Promise<string> {
    const [container] = await hostLines(
      engineHost(),
      'ps',
      '-q',
      '--filter',
      `label=devcontainer.local_folder=${folder}`,
    );
    return String(container);
  }

  /** Closes the window `name` and removes the containers of `folder`. */
  async function closedAndRemoved(name: string, folder: string): Promise<void> {
    await closeWindow(name).catch(() => undefined);
    await engineHost()
      .inHost(
        'sh',
        '-c',
        `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=${folder})`,
      )
      .catch(() => undefined);
  }

  it('F-1004 AC-29 (c5878-ssh-no-gnupg): with no GnuPG home on the SSH account, Reopen in Container of an image that ships gpg connects the first time, runs the initialize, onCreate and postAttach commands, removes no Docker object and leaves no pubring.kbx, pubring.gpg or trustdb.gpg in the container', async () => {
    const host = engineHost();
    const folder = await writtenFolder(NO_HOME, {
      initializeCommand: 'touch marker-initialize',
      onCreateCommand: 'touch marker-create',
      postAttachCommand: 'touch marker-attach',
    });
    const before = await objectsOfHost();
    try {
      await reopenedInContainer(NO_HOME);
      await waitFor(
        'the three markers of the lifecycle commands',
        async () =>
          (await host.inHost('sh', '-c', `ls ${folder} | grep -c '^marker-'`))
            .trim()
            .startsWith('3'),
        120_000,
      );
      const container = await containerOfFolder(folder);
      const after = await objectsOfHost();
      deepStrictEqual(
        [
          before.filter(each => !after.includes(each)),
          await hostLines(
            host,
            'ps',
            '--filter',
            `id=${container}`,
            '--format',
            '{{.State}}',
          ),
          await host.inHost(
            'docker',
            'exec',
            container,
            'sh',
            '-c',
            `command -v gpg >/dev/null && echo gpg; ls -A /root/.gnupg 2>/dev/null | grep -Ec '${FILES}'; true`,
          ),
        ],
        [[], ['running'], 'gpg\n0\n'],
      );
    } finally {
      await closedAndRemoved(NO_HOME, folder);
    }
  });

  describe('with a GnuPG home on the SSH account', () => {
    const KEYRING_SUMS =
      'sha256sum "$1/pubring.kbx" "$1/trustdb.gpg" | cut -d" " -f1';

    before(async () => {
      await onContainerAs(
        engineHost().engine.container,
        'root',
        'apk',
        'add',
        '--no-cache',
        'gnupg',
      );
      await engineHost().inHost(
        'gpg',
        '--batch',
        '--pinentry-mode',
        'loopback',
        '--passphrase',
        '',
        '--quick-generate-key',
        HOST_KEY,
        'default',
        'default',
        'never',
      );
      const [fingerprint] = primaryFingerprints(
        await engineHost().inHost(
          'gpg',
          '--batch',
          '--with-colons',
          '--fingerprint',
          `=${HOST_KEY}`,
        ),
      );
      await engineHost().inHost(
        'sh',
        '-c',
        `printf '%s:6:\\n' '${String(fingerprint)}' | gpg --batch --import-ownertrust`,
      );
      await engineHost().inHost('gpgconf', '--launch', 'gpg-agent');
    });

    after(async () => {
      await engineHost()
        .inHost('sh', '-c', 'gpgconf --kill all; rm -rf "$HOME/.gnupg"')
        .catch(() => undefined);
    });

    /** The sha256 sums of the keyring files of the home `home` of this machine, or `none` when it has none. */
    function localSums(home: string): string[] {
      return ['pubring.kbx', 'trustdb.gpg'].map(file =>
        existsSync(path.join(home, file))
          ? createHash('sha256')
              .update(readFileSync(path.join(home, file)))
              .digest('hex')
          : 'none',
      );
    }

    /** The fields of each `kind` line of `gpg --with-colons` output `colons`. */
    function rows(colons: string, kind: string): string[][] {
      return colons
        .split('\n')
        .filter(line => line.startsWith(`${kind}:`))
        .map(line => line.split(':'));
    }

    it('F-1004 AC-21 (c5878-ssh-keyring): Reopen in Container through an SSH window gives the container the agent’s socket and copies of the SSH account’s pubring.kbx and trustdb.gpg, not this machine’s, and gpg --list-keys there shows the SSH account’s key with its trust', async () => {
      const host = engineHost();
      const folder = await writtenFolder(KEYRING, {});
      const home = (
        await host.inHost('sh', '-c', 'echo "$HOME/.gnupg"')
      ).trim();
      const hostColons = await host.inHost(
        'gpg',
        '--batch',
        '--with-colons',
        '--list-keys',
      );
      const hostSums = (
        await host.inHost('sh', '-c', KEYRING_SUMS, 'sums', home)
      )
        .trim()
        .split('\n');
      try {
        await reopenedInContainer(KEYRING);
        const container = await containerOfFolder(folder);
        function inside(command: string): Promise<string> {
          return host.inHost('docker', 'exec', container, 'sh', '-c', command);
        }
        const socket = await inside(
          'test -S /root/.gnupg/S.gpg-agent && echo socket',
        );
        const sums = (
          await inside(KEYRING_SUMS.replaceAll('$1', '/root/.gnupg'))
        )
          .trim()
          .split('\n');
        const listed = await inside('gpg --batch --with-colons --list-keys');
        deepStrictEqual(
          [
            socket,
            sums,
            sums.some((each, index) => each === localSums(localHome())[index]),
            rows(listed, 'pub').map(fields => fields[1]),
            rows(listed, 'uid').map(fields => fields[9]),
          ],
          [
            'socket\n',
            hostSums,
            false,
            rows(hostColons, 'pub').map(fields => fields[1]),
            [HOST_KEY],
          ],
        );
      } finally {
        await closedAndRemoved(KEYRING, folder);
      }
    });
  });
});
