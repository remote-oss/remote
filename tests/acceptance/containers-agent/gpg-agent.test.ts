/**
 * @fileoverview F-1004 AC-1, AC-2, AC-3, AC-7, AC-12, AC-15, AC-25 (first connect) and AC-30 (card #5719): with the
 * run's GnuPG agent reachable from the editor, a container that has GnuPG gets the agent's socket and the host's
 * keyring files, and one that has none gets nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  WITH_GNUPG,
  gpgFolder,
  hostKey,
  inspected,
  stopHostAgent,
} from './gpg-support.ts';

describe('a dev container with the run’s GnuPG agent reachable (card #5719, F-1004)', function () {
  this.timeout(900_000);

  let fingerprint = '';

  before(async () => {
    fingerprint = await hostKey();
  });

  after(async () => {
    await stopHostAgent().catch(() => undefined);
  });

  /** Opens `folder`, reopens it in its container and gives the container; the window is closed after `rows`. */
  async function withContainer(
    folder: string,
    rows: (containerId: string) => Promise<void>,
  ): Promise<void> {
    let name = '';
    try {
      name = await reopened(folder);
      await rows(await containerOf(folder));
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  }

  it('F-1004 AC-1, AC-2, AC-3, AC-12, AC-15 (c5719-gpg-live): the remote user’s ~/.gnupg has the agent’s socket and both keyring files, gpg --list-keys shows the host’s key, a signature is made with no private key in the container, and the container’s environment and mounts name nothing of GnuPG', async () => {
    await withContainer(
      gpgFolder('c5719-gpg-live', WITH_GNUPG),
      async containerId => {
        const files = await inContainer(
          containerId,
          'root',
          'ls -A "$HOME/.gnupg"; test -S "$HOME/.gnupg/S.gpg-agent" && echo socket',
        );
        const listed = await inContainer(
          containerId,
          'root',
          'gpg --batch --with-colons --list-keys',
        );
        const signed = await inContainer(
          containerId,
          'root',
          'echo test | gpg --batch --clearsign',
        );
        const privateKeys = await inContainer(
          containerId,
          'root',
          'test -e "$HOME/.gnupg/private-keys-v1.d" && echo yes || echo no',
        );
        const imageEnvironment = JSON.parse(
          await inspected(
            '{{json .Config.Env}}',
            await inspected('{{.Image}}', containerId),
          ),
        ) as string[];
        const addedEnvironment = (
          JSON.parse(
            await inspected('{{json .Config.Env}}', containerId),
          ) as string[]
        ).filter(entry => !imageEnvironment.includes(entry));
        const named = [
          addedEnvironment.join('\n'),
          await inspected('{{json .Mounts}}', containerId),
          await inspected('{{json .Config.Labels}}', containerId),
        ].filter(text => /gpg|gnupg/iu.test(text));
        deepStrictEqual(
          [
            files.split('\n'),
            listed.includes(fingerprint),
            signed.startsWith('-----BEGIN PGP SIGNED MESSAGE-----') &&
              signed.includes('-----BEGIN PGP SIGNATURE-----'),
            privateKeys,
            named,
          ],
          [
            ['S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'socket'],
            true,
            true,
            'no',
            [],
          ],
        );
      },
    );
  });

  it('F-1004 AC-30 (c5719-gpg-home): a GNUPGHOME in the configuration’s containerEnv names the directory that is made mode 0700 with the socket and both files, and ~/.gnupg is not made', async () => {
    const home = '/root/gnupg-alt';
    await withContainer(
      gpgFolder('c5719-gpg-home', WITH_GNUPG, {
        containerEnv: {GNUPGHOME: home},
      }),
      async containerId => {
        deepStrictEqual(
          await inContainer(
            containerId,
            'root',
            `stat -c '%a' ${home}; ls -A ${home}; test -e "$HOME/.gnupg" && echo default || echo none`,
          ),
          ['700', 'S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'none'].join(
            '\n',
          ),
        );
      },
    );
  });

  it('F-1004 AC-7 (c5719-gpg-kept): a keyring file that the image already has is left as it is and the file it lacks is copied, though the host has both', async () => {
    await withContainer(
      gpgFolder(
        'c5719-gpg-kept',
        `${WITH_GNUPG}\nRUN mkdir -m 700 /root/.gnupg && echo kept > /root/.gnupg/pubring.kbx`,
      ),
      async containerId => {
        deepStrictEqual(
          [
            await inContainer(
              containerId,
              'root',
              'cat "$HOME/.gnupg/pubring.kbx"',
            ),
            await inContainer(
              containerId,
              'root',
              'test -s "$HOME/.gnupg/trustdb.gpg" && echo copied',
            ),
          ],
          ['kept', 'copied'],
        );
      },
    );
  });

  it('F-1004 AC-25 (c5719-gpg-absent-half): a container with no gpg gets no ~/.gnupg, no socket and no copy on its first connect', async () => {
    await withContainer(
      gpgFolder('c5719-gpg-absent', ''),
      async containerId => {
        deepStrictEqual(
          await inContainer(
            containerId,
            'root',
            'command -v gpg || echo no-gpg; test -e "$HOME/.gnupg" && echo made || echo none',
          ),
          'no-gpg\nnone',
        );
      },
    );
  });
});
