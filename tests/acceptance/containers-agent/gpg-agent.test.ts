/**
 * @fileoverview F-1004 AC-1, AC-2, AC-3, AC-7, AC-12, AC-15, AC-20, AC-25 (first connect and reconnect) and AC-30 (cards #5719
 * and #5877): with the run's GnuPG agent reachable from the editor, a container that has GnuPG gets the agent's socket
 * and the host's keyring files, and one that has none gets nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync} from 'node:fs';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  reloadWindow,
  reopenInContainer,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {openedTerminal, printedInTerminal} from '../windows/attach-support.ts';
import {
  dialogOf,
  noticesOnceSettled,
  rememberPage,
  windowTitle,
} from '../windows/renderer.ts';
import {containerOf, inContainer, reopened} from './support.ts';
import {
  BAKED_COMMON_CONF,
  BAKED_COMMON_CONF_TEXT,
  WITH_KEYBOXD_GNUPG,
  WITH_GNUPG,
  attachedTo,
  gpgFolder,
  hostColons,
  hostKey,
  askedOfPinentry,
  clearedAsked,
  hostExtraSocket,
  hostKeyOf,
  hostLoopbackAllowed,
  hostOwnertrust,
  hostOwnertrustSet,
  ownertrustLines,
  hostKeyboxSum,
  keyboxdProcesses,
  inspected,
  plainContainer,
  primaryFingerprints,
  releasedAsked,
  removedHostKey,
  stopHostAgent,
  unlistedAttach,
  withoutHostHome,
  removedPlainContainer,
  validityOf,
  withContainer,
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

  it('F-1004 AC-9 (c5821-new-host-key): a key added to the host after the connect is not listed by gpg --list-keys in the terminal that was open before, nor in a new one, even after gpg used the forwarded agent, with no rebuild or restart, and both still list the first key', async () => {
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
            return `$(gpg --batch --list-secret-keys >/dev/null 2>&1; gpg --batch --with-colons --list-keys | grep -c ${added}):$(gpg --batch --list-secret-keys >/dev/null 2>&1; gpg --batch --with-colons --list-keys | grep -c ${fingerprint})`;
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
            'gpg --batch --list-secret-keys >/dev/null 2>&1; gpg --batch --with-colons --list-keys',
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

  /** Whether a signature is made in the container, which needs the agent behind the socket; no agent of the container's own is started in its place. */
  async function signs(containerId: string): Promise<boolean> {
    return (
      await inContainer(
        containerId,
        'root',
        'echo t | gpg --batch --no-autostart --clearsign',
      )
    ).includes('-----BEGIN PGP SIGNATURE-----');
  }

  /** The shell text that prints `ok` when a signature is made and else the last line GnuPG wrote, short enough to stay on one line of the terminal. */
  const SIGNED =
    'r=$(echo t | gpg --batch --clearsign 2>&1); case "$r" in *"BEGIN PGP SIGNATURE"*) echo ok;; *) echo "$r" | tail -1 | cut -c1-50;; esac';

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

  it('F-1004 AC-32 (c5719-two-windows-earlier-closes): a container with a window that reopened it and a window attached to it later, the earlier window closed, lists the host’s secret key and signs with it in the second window’s open terminal, in a new terminal and 30 s later, with no notification or dialog', async () => {
    await inTwoWindows(
      'c5719-two-earlier',
      async (containerId, earlier, later) => {
        await openedTerminal(later);
        await closeWindow(earlier);
        const secretKeys = await printedInTerminal(
          later,
          'c5719sec',
          `$(gpg --batch --with-colons --list-secret-keys 2>&1 | grep -c ${fingerprint})`,
        );
        const openTerminal = await printedInTerminal(
          later,
          'c5719open',
          `$(${SIGNED})`,
        );
        await openedTerminal(later);
        const newTerminal = await printedInTerminal(
          later,
          'c5719new',
          `$(${SIGNED})`,
        );
        await new Promise(resolve => setTimeout(resolve, 30_000));
        const lateSignature = await printedInTerminal(
          later,
          'c5719late',
          `$(${SIGNED})`,
        );
        deepStrictEqual(
          [
            secretKeys,
            [openTerminal, newTerminal, lateSignature],
            await inContainer(
              containerId,
              'root',
              "ps | grep -c '[g]pg-agent --homedir'",
            ),
            await noticesOnceSettled(later),
            await dialogOf(later),
          ],
          ['1', ['ok', 'ok', 'ok'], '0', [], undefined],
        );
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

  it('F-1004 AC-33 (c5719-two-windows-latest-closes-part): the same two windows, the later one closed, signs no more with no agent of the container’s own started, and signs with the host key again in the earlier window’s terminal after that window reloads (the takeover from a live container agent is card #5837)', async () => {
    await inTwoWindows(
      'c5719-two-latest',
      async (containerId, earlier, later) => {
        await closeWindow(later);
        await waitFor(
          'the closed window’s agent to be gone from the container',
          async () => !(await signs(containerId)),
          90_000,
        );
        const mark = containersLog().length;
        await reloadWindow(earlier);
        await waitFor(
          'the reloaded window to connect and set up its relay host',
          () =>
            Promise.resolve(
              containersLogSince(mark).some(line => line.includes('gpg at ')) &&
                containersLogSince(mark).some(line =>
                  /^Resolving Remote: \d+ ms$/u.test(line),
                ),
            ),
          240_000,
        );
        await openedTerminal(earlier);
        deepStrictEqual(
          await printedInTerminal(earlier, 'c5719back', `$(${SIGNED})`),
          'ok',
        );
      },
    );
  });

  it('F-1004 AC-25 (c5719-gpg-absent-first): a container with no gpg gets no ~/.gnupg, no socket and no copy on its first connect', async () => {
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

  it('F-1004 AC-25 (c5877-gpg-absent-reconnect): a container whose onCreateCommand installs gpg has no ~/.gnupg after its first connect, and the same container reconnected without a rebuild gets the agent’s socket and both keyring files', async () => {
    const folder = gpgFolder('c5877-late-gnu', '', {
      onCreateCommand: 'apk add --no-cache --upgrade gnupg',
    });
    const asked =
      'socket=$(gpgconf --list-dirs agent-socket); test -S "$socket" && echo socket; ' +
      'for file in pubring.kbx trustdb.gpg; do test -s "$HOME/.gnupg/$file" && echo "$file"; done';
    let windowName = '';
    try {
      windowName = await reopened(folder);
      const containerId = await containerOf(folder);
      const first = await inContainer(
        containerId,
        'root',
        'command -v gpg >/dev/null && echo has-gpg; test -e "$HOME/.gnupg" && echo made || echo none',
      );
      await closeWindow(windowName);
      windowName = await reopened(folder);
      const again = await containerOf(folder);
      // The bound ends the wait without an error, so that what the container has is what the comparison reads.
      await waitFor(
        'the socket and both keyring files',
        async () =>
          (await inContainer(containerId, 'root', asked)).split('\n').length ===
          3,
        180_000,
      ).catch(() => undefined);
      deepStrictEqual(
        [
          first,
          again === containerId,
          await inContainer(containerId, 'root', asked),
        ],
        ['has-gpg\nnone', true, 'socket\npubring.kbx\ntrustdb.gpg'],
      );
    } finally {
      await closeWindow(windowName).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-1004 AC-14 (c5822-attach): a plain running container with GnuPG, attached to with Attach to Running Container, has the agent’s socket and both keyring files in the home of its user, lists the host’s key with the host’s validity, signs with it and shows no notification or dialog', async () => {
    const name = 'c5822-plain';
    let window = '';
    try {
      const containerId = await plainContainer(name);
      window = await attachedTo(containerId);
      const noticed = await noticesOnceSettled(window);
      const dialog = await dialogOf(window);
      const files = await inContainer(
        containerId,
        'root',
        'ls -A /root/.gnupg; test -S /root/.gnupg/S.gpg-agent && echo socket',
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
          files.split('\n'),
          listed.includes(fingerprint),
          validityOf(listed),
          signed.includes('-----BEGIN PGP SIGNATURE-----'),
          noticed,
          dialog,
        ],
        [
          ['S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'socket'],
          true,
          validityOf(await hostColons()),
          true,
          [],
          undefined,
        ],
      );
    } finally {
      await unlistedAttach().catch(() => undefined);
      await closeWindow(window).catch(() => undefined);
      await removedPlainContainer(name);
    }
  });

  it('F-1004 AC-6 (c5822-no-host-home): with no GnuPG home on the host at all, a connect shows no notification and copies no keyring file, and the first use of the socket from the container shows the notification with the socket’s path', async () => {
    await withoutHostHome(async () => {
      const socketPath = await hostExtraSocket();
      await withContainer(
        nodeFolder('c5822-no-host-home'),
        async (containerId, windowName) => {
          const atConnect = await noticesOnceSettled(windowName);
          const copied = await asNode(
            containerId,
            'ls -A "$HOME/.gnupg" 2>/dev/null | grep -Ec "^(pubring[.]kbx|trustdb[.]gpg)$"; true',
          );
          const used = await exiting(
            containerId,
            "gpg-connect-agent --no-autostart 'getinfo version' /bye",
          );
          const afterUse = await noticesOnceSettled(windowName);
          process.stdout.write(
            `c5822-no-host-home: ${JSON.stringify({used, afterUse})}\n`,
          );
          deepStrictEqual(
            [atConnect, copied, afterUse],
            [
              [],
              '0',
              [
                `Could not connect to gpg-agent on local host (${socketPath}). Make sure the service is running.`,
              ],
            ],
          );
        },
      );
    });
  });

  it('F-1004 AC-31 (c5822-remote-env-home): a GNUPGHOME only in remoteEnv leaves the socket and the keyring copies in ~/.gnupg, makes no folder of the remoteEnv value, shows no notification, and an integrated terminal sees the remoteEnv value', async () => {
    await withContainer(
      gpgFolder('c5822-remote-env-home', WITH_GNUPG, {
        remoteUser: 'node',
        remoteEnv: {GNUPGHOME: '/home/node/.gnupg-remote'},
      }),
      async (containerId, windowName) => {
        const noticed = await noticesOnceSettled(windowName);
        const files = await inContainer(
          containerId,
          'node',
          'ls -A /home/node/.gnupg; test -S /home/node/.gnupg/S.gpg-agent && echo socket',
        );
        const remoteFolder = await inContainer(
          containerId,
          'node',
          'test -e /home/node/.gnupg-remote && echo made || echo none',
        );
        await openedTerminal(windowName);
        const seen = await printedInTerminal(
          windowName,
          'c5822env',
          '$GNUPGHOME',
        );
        deepStrictEqual(
          [files.split('\n'), remoteFolder, noticed, seen],
          [
            ['S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'socket'],
            'none',
            [],
            '/home/node/.gnupg-remote',
          ],
        );
      },
    );
  });

  it('F-1004 AC-20 (c5877-classic-host-keyboxd-image): a classic host and an image whose common.conf is set up for keyboxd leave that file as the image has it, copy trustdb.gpg and no pubring.kbx, and the container’s own keyboxd lists the host’s key, imported from the host, with the host’s validity', async () => {
    await withContainer(
      gpgFolder(
        'c5877-baked-conf',
        `${WITH_KEYBOXD_GNUPG}\n${BAKED_COMMON_CONF}`,
      ),
      async containerId => {
        const listed = await inContainer(
          containerId,
          'root',
          'gpg --batch --with-colons --list-keys',
        );
        const mode = await inContainer(
          containerId,
          'root',
          'gpg --batch --list-keys | head -1',
        );
        deepStrictEqual(
          [
            await inContainer(
              containerId,
              'root',
              'cat /root/.gnupg/common.conf',
            ),
            await inContainer(
              containerId,
              'root',
              'test -f /root/.gnupg/trustdb.gpg && echo trust || echo none',
            ),
            mode,
            listed.includes(fingerprint),
            validityOf(listed),
            await keyboxdProcesses(containerId),
            await inContainer(
              containerId,
              'root',
              'test -e /root/.gnupg/pubring.kbx && echo yes || echo no',
            ),
          ],
          [
            BAKED_COMMON_CONF_TEXT.trimEnd(),
            'trust',
            '[keyboxd]',
            true,
            validityOf(await hostColons()),
            '1',
            'no',
          ],
        );
      },
    );
  });

  it('F-1004 AC-17 (c5822-agent-autostart): with the host’s home there and its agent not running, a connect starts the agent once the server has started and the window’s title reads [Dev Container:, within 10 s of the title, with no terminal and no command run, and a signature is then made in the container', async () => {
    await stopHostAgent();
    const socketFile = await hostExtraSocket();
    const folder = gpgFolder('c5822-agent-autostart', WITH_GNUPG, {
      remoteUser: 'node',
      name: 'Autostart',
    });
    const seen: {
      name: string;
      polling: boolean;
      titleAt?: number;
      serverAt?: number;
      agentAt?: number;
    } = {name: '', polling: true};
    const logMark = containersLog().length;
    const sightings = (async () => {
      while (seen.polling) {
        // The log line is read before the agent, so that an agent seen in the same round is not counted before a server it followed.
        if (
          seen.serverAt === undefined &&
          containersLog()
            .slice(logMark)
            .some(line => line.includes('server listening on'))
        ) {
          seen.serverAt = Date.now();
        }
        if (seen.agentAt === undefined && existsSync(socketFile)) {
          seen.agentAt = Date.now();
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    })();
    const titles = (async () => {
      while (seen.polling) {
        if (seen.name !== '' && seen.titleAt === undefined) {
          const title = await windowTitle(seen.name).catch(() => '');
          if (title.includes('[Dev Container:')) {
            seen.titleAt = Date.now();
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    })();
    try {
      const sightedBefore = existsSync(socketFile);
      seen.name = await openFolderWindow(folder);
      await reopenInContainer(seen.name);
      await waitFor(
        'the host agent to be seen',
        () => seen.agentAt !== undefined,
        15_000,
      );
      seen.polling = false;
      await Promise.all([sightings, titles]);
      const signed = await asNode(
        await containerOf(folder),
        'echo t | gpg --batch --no-autostart --clearsign',
      );
      process.stdout.write(
        `c5822-agent-autostart: ${JSON.stringify({titleAt: seen.titleAt, serverAt: seen.serverAt, agentAt: seen.agentAt})}\n`,
      );
      deepStrictEqual(
        [
          sightedBefore,
          seen.serverAt !== undefined &&
            seen.agentAt !== undefined &&
            seen.agentAt >= seen.serverAt,
          seen.titleAt !== undefined &&
            seen.agentAt !== undefined &&
            seen.agentAt - seen.titleAt <= 10_000,
          signed.includes('-----BEGIN PGP SIGNATURE-----'),
        ],
        [false, true, true, true],
      );
    } finally {
      seen.polling = false;
      await closeWindow(seen.name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
