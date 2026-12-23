/**
 * @fileoverview F-1004 AC-1, AC-2, AC-3, AC-7, AC-12, AC-15, AC-25 (first connect) and AC-30 (card #5719): with the
 * run's GnuPG agent reachable from the editor, a container that has GnuPG gets the agent's socket and the host's
 * keyring files, and one that has none gets nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, reloadWindow, waitFor} from '../windows/harness.ts';
import {dialogOf, noticesOnceSettled} from '../windows/renderer.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  WITH_GNUPG,
  gpgFolder,
  hostColons,
  hostKey,
  inspected,
  stopHostAgent,
  validityOf,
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
    rows: (containerId: string, windowName: string) => Promise<void>,
  ): Promise<void> {
    let name = '';
    try {
      name = await reopened(folder);
      await rows(await containerOf(folder), name);
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  }

  it('F-1004 AC-1, AC-2, AC-3, AC-12, AC-15 (c5719-live-keys): with the remote user node, its ~/.gnupg has the agent’s socket and both keyring files and root’s has nothing, gpg --list-keys shows the host’s key with the host’s validity, a signature is made with no private key in the container, the container’s environment and mounts name nothing of GnuPG, and no notification or dialog came of it', async () => {
    await withContainer(
      gpgFolder('c5719-live-keys', WITH_GNUPG, {remoteUser: 'node'}),
      async (containerId, windowName) => {
        const noticed = (await noticesOnceSettled(windowName)).filter(text =>
          /gpg|gnupg|keyring|agent/iu.test(text),
        );
        const dialog = await dialogOf(windowName);
        const files = await inContainer(
          containerId,
          'node',
          'ls -A /home/node/.gnupg; test -S /home/node/.gnupg/S.gpg-agent && echo socket',
        );
        const rootsHome = await inContainer(
          containerId,
          'root',
          'test -e /root/.gnupg && echo made || echo none',
        );
        const listed = await inContainer(
          containerId,
          'node',
          'gpg --batch --with-colons --list-keys',
        );
        const signed = await inContainer(
          containerId,
          'node',
          'echo test | gpg --batch --clearsign',
        );
        const privateKeys = await inContainer(
          containerId,
          'node',
          'test -e /home/node/.gnupg/private-keys-v1.d && echo yes || echo no',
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
            rootsHome,
            listed.includes(fingerprint),
            validityOf(listed),
            signed.startsWith('-----BEGIN PGP SIGNED MESSAGE-----') &&
              signed.includes('-----BEGIN PGP SIGNATURE-----'),
            privateKeys,
            named,
            noticed,
            dialog,
          ],
          [
            ['S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'socket'],
            'none',
            true,
            validityOf(await hostColons()),
            true,
            'no',
            [],
            [],
            undefined,
          ],
        );
      },
    );
  });

  it('F-1004 AC-30 (c5719-alt-home): a GNUPGHOME in the configuration’s containerEnv names the directory that is made mode 0700 with the socket and both files, and ~/.gnupg is not made', async () => {
    const home = '/root/gnupg-alt';
    await withContainer(
      gpgFolder('c5719-alt-home', WITH_GNUPG, {
        containerEnv: {GNUPGHOME: home},
      }),
      async containerId => {
        const layout = await inContainer(
          containerId,
          'root',
          `stat -c '%a' ${home}; ls -A ${home}; test -e "$HOME/.gnupg" && echo default || echo none`,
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
        deepStrictEqual(
          [
            layout,
            listed.includes(fingerprint),
            signed.includes('-----BEGIN PGP SIGNATURE-----'),
          ],
          [
            ['700', 'S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'none'].join(
              '\n',
            ),
            true,
            true,
          ],
        );
      },
    );
  });

  it('F-1004 AC-7 (c5719-kept-file): a keyring file that the image already has is left as it is and the file it lacks is copied, though the host has both', async () => {
    await withContainer(
      gpgFolder(
        'c5719-kept-file',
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

  it('F-1004 AC-7 (c5719-reconnect): after trustdb.gpg is removed, a reload of the window copies it again and leaves pubring.kbx byte for byte and timestamp for timestamp as it was', async () => {
    const folder = gpgFolder('c5719-reconnect', WITH_GNUPG);
    let windowName = '';
    try {
      windowName = await reopened(folder);
      const containerId = await containerOf(folder);
      const home = '$HOME/.gnupg';
      await inContainer(containerId, 'root', `rm ${home}/trustdb.gpg`);
      const pubring = `${home}/pubring.kbx`;
      const before = await inContainer(
        containerId,
        'root',
        `stat -c '%Y' ${pubring}; cksum < ${pubring}`,
      );
      await reloadWindow(windowName);
      await waitFor(
        'trustdb.gpg to be copied again',
        async () =>
          (await inContainer(
            containerId,
            'root',
            `test -s ${home}/trustdb.gpg && echo copied`,
          )) === 'copied',
        180_000,
      );
      deepStrictEqual(
        await inContainer(
          containerId,
          'root',
          `stat -c '%Y' ${pubring}; cksum < ${pubring}`,
        ),
        before,
      );
    } finally {
      await closeWindow(windowName).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-1004 AC-25 (c5719-gpg-absent-half): a container with no gpg gets no ~/.gnupg, no socket and no copy on its first connect', async () => {
    await withContainer(gpgFolder('c5719-no-gnu', ''), async containerId => {
      deepStrictEqual(
        await inContainer(
          containerId,
          'root',
          'command -v gpg || echo no-gpg; test -e "$HOME/.gnupg" && echo made || echo none',
        ),
        'no-gpg\nnone',
      );
    });
  });
});
