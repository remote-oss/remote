/**
 * @fileoverview F-1004 AC-1, AC-2, AC-3, AC-7, AC-12, AC-15, AC-25 (first connect) and AC-30 (card #5719): with the
 * run's GnuPG agent reachable from the editor, a container that has GnuPG gets the agent's socket and the host's
 * keyring files, and one that has none gets nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  reloadWindow,
  waitFor,
} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {
  dialogOf,
  noticesOnceSettled,
  rememberPage,
} from '../windows/renderer.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  WITH_GNUPG,
  attachedTo,
  gpgFolder,
  hostColons,
  hostKey,
  inspected,
  stopHostAgent,
  unlistedAttach,
  validityOf,
} from './gpg-support.ts';

describe('a dev container with the run’s GnuPG agent reachable (card #5719, F-1004)', function () {
  this.timeout(900_000);

  let fingerprint = '';

  before(async () => {
    fingerprint = await hostKey();
    await rememberPage('local');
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

  /** Whether a signature is made in the container, which needs the agent behind the socket; no agent of the container's own is started in its place. */
  async function signs(containerId: string): Promise<boolean> {
    return (
      await inContainer(
        containerId,
        'root',
        'echo test | gpg --batch --no-autostart --clearsign',
      )
    ).includes('-----BEGIN PGP SIGNATURE-----');
  }

  /**
   * Opens `folder` in its container (window one), attaches a second window to that container (window two, the later
   * connect), and gives `rows` the container and the two windows; every window is closed after.
   */
  async function inTwoWindows(
    name: string,
    rows: (
      containerId: string,
      earlier: string,
      later: string,
    ) => Promise<void>,
  ): Promise<void> {
    const folder = gpgFolder(name, WITH_GNUPG, {shutdownAction: 'none'});
    let earlier = '';
    let later = '';
    try {
      earlier = await reopened(folder);
      const containerId = await containerOf(folder);
      later = await attachedTo(containerId);
      await rows(containerId, earlier, later);
    } finally {
      await unlistedAttach().catch(() => undefined);
      await closeWindow(later).catch(() => undefined);
      await closeWindow(earlier).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  }

  it('F-1004 AC-32 (c5719-two-windows-earlier-closes): a container with a window that reopened it and a window attached to it later, the earlier window closed, still signs with the host key 20 s later', async () => {
    await inTwoWindows('c5719-two-earlier', async (containerId, earlier) => {
      const before = await signs(containerId);
      await closeWindow(earlier);
      await new Promise(resolve => setTimeout(resolve, 20_000));
      deepStrictEqual([before, await signs(containerId)], [true, true]);
    });
  });

  it('F-1004 AC-33 (c5719-two-windows-latest-closes): the same two windows, the later one closed, no longer signs, and signs again after the earlier window reloads', async () => {
    await inTwoWindows(
      'c5719-two-latest',
      async (containerId, earlier, later) => {
        const before = await signs(containerId);
        await closeWindow(later);
        let lost = false;
        await waitFor(
          'the closed window’s agent to be gone from the container',
          async () => {
            lost = !(await signs(containerId));
            return lost;
          },
          90_000,
        );
        await reloadWindow(earlier);
        let again = false;
        try {
          await waitFor(
            'a signature after the earlier window reloaded',
            async () => {
              again = await signs(containerId);
              return again;
            },
            180_000,
          );
        } catch (caught) {
          throw new Error(
            `${String(caught)}; ${await inContainer(containerId, 'root', 'ls -la $HOME/.gnupg; ps; echo test | gpg --batch --clearsign 2>&1 | tail -5')}; ${JSON.stringify(containersLog().slice(-30))}`,
            {cause: caught},
          );
        }
        deepStrictEqual([before, lost, again], [true, true, true]);
      },
    );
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
