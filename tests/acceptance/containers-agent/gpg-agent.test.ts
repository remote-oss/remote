/**
 * @fileoverview F-1004 AC-1, AC-2, AC-3, AC-7, AC-12, AC-15, AC-25 (first connect) and AC-30 (card #5719): with the
 * run's GnuPG agent reachable from the editor, a container that has GnuPG gets the agent's socket and the host's
 * keyring files, and one that has none gets nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  reloadWindow,
  reopenInContainer,
  waitFor,
} from '../windows/harness.ts';
import {dialogOf, noticesOnceSettled} from '../windows/renderer.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {openedTerminal, printedInTerminal} from '../windows/attach-support.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  WITH_GNUPG,
  gpgFolder,
  hostColons,
  hostKey,
  askedOfPinentry,
  clearedAsked,
  hostKeyOf,
  hostLoopbackAllowed,
  hostOwnertrust,
  hostOwnertrustSet,
  ownertrustLines,
  hostKeyboxSum,
  inspected,
  primaryFingerprints,
  releasedAsked,
  removedHostKey,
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

  /** `script` as the remote user `node` in a container of the run's image with GnuPG. */
  function asNode(containerId: string, script: string): Promise<string> {
    return inContainer(containerId, 'node', script);
  }

  /** The folder of a container with GnuPG whose remote user is `node`. */
  function nodeFolder(name: string): string {
    return gpgFolder(name, WITH_GNUPG, {remoteUser: 'node'});
  }

  /** Runs `script` as `node` with its output and its exit status. */
  function exiting(containerId: string, script: string): Promise<string> {
    return asNode(containerId, `${script} 2>&1; echo "exit=$?"`);
  }

  it('F-1004 AC-4 (c5821-keygen): a key generation in the container fails with GnuPG’s own Forbidden, makes no key, and leaves the host’s keys as they were', async () => {
    const hostBefore = await hostColons();
    await withContainer(nodeFolder('c5821-keygen'), async containerId => {
      const attempt = await exiting(
        containerId,
        "gpg --batch --passphrase '' --quick-generate-key 'X <x@example.invalid>'",
      );
      process.stdout.write(`c5821-keygen: ${JSON.stringify(attempt)}\n`);
      deepStrictEqual(
        [
          attempt.includes('Forbidden'),
          attempt.includes('exit=0'),
          (
            await asNode(
              containerId,
              'gpg --batch --with-colons --list-secret-keys 2>&1',
            )
          ).includes('x@example.invalid'),
          await hostColons(),
        ],
        [true, false, false, hostBefore],
      );
    });
  });

  it('F-1004 AC-5 (c5821-loopback): a signature with the passphrase supplied by --pinentry-mode loopback is refused with GnuPG’s own Forbidden, with the right passphrase and with a wrong one, whether the host agent allows loopback pinentry or not', async () => {
    const protectedKey = await hostKeyOf(
      'Protected Loopback <c5821a@example.invalid>',
      'right-passphrase',
    );
    try {
      await withContainer(nodeFolder('c5821-loopback'), async containerId => {
        function sign(passphrase: string): Promise<string> {
          return exiting(
            containerId,
            `echo t | gpg --batch --pinentry-mode loopback --passphrase '${passphrase}' -u ${protectedKey} --clearsign`,
          );
        }
        function refused(text: string): boolean {
          return text.includes('Forbidden') && !text.includes('exit=0');
        }
        const allowed = [
          refused(await sign('right-passphrase')),
          refused(await sign('wrong-passphrase')),
        ];
        await hostLoopbackAllowed(false);
        const disallowed = [
          refused(await sign('right-passphrase')),
          refused(await sign('wrong-passphrase')),
        ];
        process.stdout.write(
          `c5821-loopback: ${JSON.stringify(await sign('right-passphrase'))}\n`,
        );
        deepStrictEqual(
          [allowed, disallowed],
          [
            [true, true],
            [true, true],
          ],
        );
      });
    } finally {
      await hostLoopbackAllowed(true);
      await removedHostKey(protectedKey);
    }
  });

  it('F-1004 AC-8 (c5821-rebuild-copies): with the keybox and the trust database in the container, after the host gains a key and a changed trust level, Rebuild Container gives the new container both keys, the host’s trust levels and the host’s keybox byte for byte', async () => {
    const folder = nodeFolder('c5821-rebuild-copies');
    let name = '';
    let added = '';
    try {
      name = await reopened(folder);
      const first = await containerOf(folder);
      const present = await asNode(
        first,
        'test -s "$HOME/.gnupg/pubring.kbx" && test -s "$HOME/.gnupg/trustdb.gpg" && echo both',
      );
      added = await hostKeyOf('Added Later <c5821b@example.invalid>', '');
      await hostOwnertrustSet(fingerprint, 5);
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const rebuilt = await containerOf(folder);
      deepStrictEqual(
        [
          present,
          primaryFingerprints(
            await asNode(rebuilt, 'gpg --batch --with-colons --list-keys'),
          ).sort(),
          ownertrustLines(
            await asNode(rebuilt, 'gpg --batch --export-ownertrust'),
          ),
          (await asNode(rebuilt, 'sha256sum "$HOME/.gnupg/pubring.kbx"')).split(
            ' ',
          )[0],
          (await hostOwnertrust()).includes(`${fingerprint}:5:`),
        ],
        [
          'both',
          [fingerprint, added].sort(),
          await hostOwnertrust(),
          await hostKeyboxSum(),
          true,
        ],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
      if (added !== '') {
        await removedHostKey(added);
      }
    }
  });

  it('F-1004 AC-9 (c5821-new-host-key): a key added to the host after the connect is not listed by gpg --list-keys in the terminal that was open before, nor in a new one, with no rebuild or restart, and both still list the first key', async () => {
    await withContainer(
      nodeFolder('c5821-new-host-key'),
      async (containerId, windowName) => {
        await openedTerminal(windowName);
        const added = await hostKeyOf(
          'Added After <c5821c@example.invalid>',
          '',
        );
        try {
          function counts(): string {
            return `$(gpg --batch --with-colons --list-keys | grep -c ${added}):$(gpg --batch --with-colons --list-keys | grep -c ${fingerprint})`;
          }
          const before = await printedInTerminal(
            windowName,
            'c5821old',
            counts(),
          );
          await openedTerminal(windowName);
          const fresh = await printedInTerminal(
            windowName,
            'c5821new',
            counts(),
          );
          const listed = await asNode(
            containerId,
            'gpg --batch --with-colons --list-keys',
          );
          deepStrictEqual(
            [before, fresh, listed.includes(added)],
            ['0:1', '0:1', false],
          );
        } finally {
          await removedHostKey(added);
        }
      },
    );
  });

  it('F-1004 AC-10 (c5821-no-pinentry): a plain signature with a passphrase-protected key, the host’s pinentry never answering, is still running when it is interrupted after 20 s, with the clear text and no signature, the host’s pinentry was asked for the passphrase, and nothing is shown in the window; interrupted, it makes no signature', async () => {
    const protectedKey = await hostKeyOf(
      'Protected Plain <c5821d@example.invalid>',
      'right-passphrase',
    );
    clearedAsked();
    try {
      await withContainer(
        nodeFolder('c5821-no-pinentry'),
        async (containerId, windowName) => {
          const began = Date.now();
          const attempt = await exiting(
            containerId,
            `echo t | timeout -s INT 20 gpg -u ${protectedKey} --clearsign`,
          );
          process.stdout.write(
            `c5821-no-pinentry: ${JSON.stringify(attempt)}\n`,
          );
          deepStrictEqual(
            [
              Date.now() - began >= 19_000,
              attempt.includes('BEGIN PGP SIGNED MESSAGE'),
              attempt.includes('BEGIN PGP SIGNATURE'),
              attempt.includes('exit=0'),
              askedOfPinentry(),
              await noticesOnceSettled(windowName),
            ],
            [true, true, false, false, 'GETPIN received\n', []],
          );
        },
      );
    } finally {
      releasedAsked();
      await removedHostKey(protectedKey);
    }
  });

  it('F-1004 AC-11 (c5821-delete-key): gpg --delete-key of the host’s key in the container is refused with GnuPG’s own message and leaves the key listed', async () => {
    await withContainer(nodeFolder('c5821-delete-key'), async containerId => {
      const attempt = await exiting(
        containerId,
        `gpg --batch --yes --delete-key ${fingerprint}`,
      );
      process.stdout.write(`c5821-delete-key: ${JSON.stringify(attempt)}\n`);
      deepStrictEqual(
        [
          attempt.includes('--delete-secret-keys'),
          attempt.includes('exit=0'),
          (
            await asNode(containerId, 'gpg --batch --with-colons --list-keys')
          ).includes(fingerprint),
        ],
        [true, false, true],
      );
    });
  });

  it('F-1004 AC-13 (c5821-other-user): root, which is not the container’s remote user, has no agent socket and none of the host’s keys in its own home', async () => {
    await withContainer(nodeFolder('c5821-other-user'), async containerId => {
      deepStrictEqual(
        [
          await inContainer(
            containerId,
            'root',
            'find /root -name "S.gpg-agent*" 2>/dev/null | wc -l',
          ),
          (
            await inContainer(
              containerId,
              'root',
              'gpg --batch --no-autostart --with-colons --list-keys 2>&1',
            )
          ).includes(fingerprint),
        ],
        ['0', false],
      );
    });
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
