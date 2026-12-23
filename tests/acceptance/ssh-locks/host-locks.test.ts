/**
 * @fileoverview The host's lock files while a window installs and after (card #2820, F-2408 card B): where the lock is
 * (the install folder, or `/tmp` with `remote.SSH.lockfilesInTmp`) and that `remote.SSH.useFlock` false gives the two names
 * of `ln` with link count 2, gone once the window has connected. The launch names no CLI source, so the install is the script's
 * with its host lock; the download is the run's slow source, so the install lasts about a minute and is looked at once a
 * second. The rows assert the names of the spec (F-2408 BR-1).
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  connected,
  connectedWithin,
  editorProduct,
  onHost,
  onHostAs,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  signal,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {OPENING_INDICATOR} from '../windows/indicator.ts';
import {
  closeAllButLocal,
  DATA_FOLDER,
  INSTALL_MILLISECONDS,
} from '../windows/maintenance.ts';
import {
  indicatorDisconnects,
  notifications,
  statusBarText,
} from '../windows/renderer.ts';
import {
  distinctLocks,
  INSTALL_LOCK,
  installedWith,
  LINKED_LOCKS,
  slowInstallSettings,
  TEMPORARY_LOCK,
  withoutStaleLocks,
} from './install-support.ts';
import {lookAtHost} from './lock-listing.ts';
import {recordedButtons} from '../windows/platform-forms.ts';

/** The path of the `/tmp` lock of the commit, cut from the constant the suite's listing names it by. */
function temporaryLockPath(): string {
  const [lock] = TEMPORARY_LOCK.split('|');
  if (lock === undefined) {
    throw new Error('the temporary lock constant holds no path');
  }
  return lock.replaceAll('<commit>', editorProduct().commit);
}

/** The stat of the lock file as root reads it: owner, mode, bytes and mtime. */
async function lockStat(lockPath: string): Promise<string> {
  return onHostAs('root', 'stat', '-c', '%U|%a|%s|%Y', lockPath);
}

/** The remote indicator of window `name` reads `prefix` within `milliseconds`, or fails naming its last read. */
async function indicatorWithin(
  name: string,
  prefix: string,
  milliseconds: number,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  let text = '';
  while (Date.now() < deadline) {
    text = await statusBarText(name, 'status.host').catch(() => '');
    if (text.startsWith(prefix)) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(
    `the indicator of ${name} never read ${JSON.stringify(prefix)} within ${String(milliseconds / 1000)} s; its last read was ${JSON.stringify(text)}`,
  );
}

/**
 * The AC-41 row of F-2408 for one `useFlock` value: another user's `/tmp` lock file holds the connect as a busy lock
 * through the three states of 7.E10 — the one retry toast on screen first — and the same connect succeeds once the
 * file is removed. The failure dialog's Retry is a held script entry the row signals after removing the file, the
 * suite's way of clicking it.
 */
async function foreignLockPart(useFlock: boolean): Promise<void> {
  const lockPath = temporaryLockPath();
  const kind = useFlock ? 'flock' : 'ln';
  const name = `c2820-tmp-foreign-${kind}`;
  const saved = readUserSettings();
  // The dialog's Retry stays held until the run signals it: the row removes the lock file, then releases it.
  const retrySignal = `c2820-tmp-foreign-${kind}-retry`;
  appendScript([
    {
      surface: 'failureDialog',
      match: 'Could not establish connection',
      answer: {button: 'Retry'},
      window: name,
      after: retrySignal,
    },
  ]);
  try {
    await withoutStaleLocks();
    await userSettings(
      slowInstallSettings({
        'remote.SSH.lockfilesInTmp': true,
        'remote.SSH.useFlock': useFlock,
      }),
    );
    await onHostAs(
      'root',
      'install',
      '-m',
      '644',
      '-o',
      'nobody',
      '/dev/null',
      lockPath,
    );
    const before = await lockStat(lockPath);
    const openedAt = Date.now();
    await openWindow('harness', name);
    // State 1: within 15 s the window is opening, the busy lock's retry is recorded with its details link, the one
    // toast on screen is that retry, and no failure dialog has been recorded.
    await indicatorWithin(name, OPENING_INDICATOR, 15_000);
    await waitFor(
      `the retry notification of ${name}`,
      () =>
        recordLines('progress', name).some(
          line =>
            line.question === 'Connect to VS Code Server - retry 1' &&
            line.details === true,
        ),
      Math.max(0, openedAt + 15_000 - Date.now()),
    );
    let state1Toasts: readonly string[] = [];
    await waitFor(
      `the one retry toast of ${name}`,
      async () => {
        const shown = await notifications(name);
        if (shown.length > 1) {
          throw new Error(
            `the window showed more than one toast at state 1: ${JSON.stringify(shown)}`,
          );
        }
        state1Toasts = shown;
        const first = shown[0] ?? '';
        return (
          shown.length === 1 &&
          first.includes('Setting up SSH Host harness') &&
          first.includes('Connect to VS Code Server - retry 1')
        );
      },
      Math.max(0, openedAt + 15_000 - Date.now()),
    );
    const state1Dialogs = recordLines('failureDialog', name);
    // State 2: by 100 s the 7.E1 dialog, the indicator disconnected, no notification, and no connection.
    await waitFor(
      `the failure dialog of ${name}`,
      () => recordLines('failureDialog', name).length >= 1,
      Math.max(0, openedAt + 100_000 - Date.now()),
    );
    const state2Dialogs = recordLines('failureDialog', name).map(line => [
      line.question,
      line.buttons,
    ]);
    await indicatorDisconnects(name);
    const indicator = await statusBarText(name, 'status.host');
    const state2 = [
      indicator.startsWith('Disconnected from SSH'),
      await notifications(name),
      await connected(name),
    ];
    // State 3: at 160 s the window is still disconnected, with no notification.
    await new Promise(resolve =>
      setTimeout(resolve, Math.max(0, openedAt + 160_000 - Date.now())),
    );
    await indicatorWithin(name, 'Disconnected from SSH', 5_000);
    const state3 = [await notifications(name), await connected(name)];
    // Final: no server, and the file unchanged and still the other user's.
    const contents = await onHost(
      'sh',
      '-c',
      `ls -A ${DATA_FOLDER}/bin/${editorProduct().commit} 2>/dev/null`,
    );
    const after = await lockStat(lockPath);
    deepStrictEqual(
      [
        state1Dialogs,
        state1Toasts,
        state2Dialogs,
        state2,
        state3,
        [contents, before === after, before.split('|').slice(0, 3)],
      ],
      [
        [],
        [
          'Setting up SSH Host harness: (details) Connect to VS Code Server - retry 1',
        ],
        [
          [
            'Could not establish connection to "harness".',
            recordedButtons(['Close Remote', 'Retry', 'More Actions...']),
          ],
        ],
        [true, [], false],
        [[], false],
        ['', true, ['nobody', '644', '0']],
      ],
    );
    // Then: the file removed, and the held Retry answers, so the same connect succeeds.
    await onHostAs('root', 'rm', '-f', lockPath);
    signal(retrySignal);
    await connectedWithin(name, INSTALL_MILLISECONDS);
  } finally {
    await onHostAs('root', 'rm', '-f', lockPath).catch(() => undefined);
    await closeWindow(name).catch(() => undefined);
    restoreUserSettings(saved);
  }
}

describe('the host lock files (card #2820, F-2408)', function () {
  this.timeout(600_000);

  after(async () => {
    await onHostAs('root', 'rm', '-f', temporaryLockPath());
    await closeAllButLocal();
  });

  it('c2820-listing-sees: the listing sees a lock-named file where one is, with its size and link count, whichever find and stat the host has, so an empty list means none', async () => {
    const name = '/tmp/vscode-remote-lock.harness.c2820probe';
    await withoutStaleLocks();
    await onHost('sh', '-c', `: > ${name}`);
    try {
      deepStrictEqual((await lookAtHost()).locks, [`${name}|0|1`]);
    } finally {
      await onHost('rm', '-f', name);
    }
  });

  it('F-2408 AC-4, AC-29 (c2820-install-lock-false): with useExecServer false and the default lock settings the install holds one 0-byte lock file in the install folder of the data folder and none in /tmp', async () => {
    await installedWith(
      'c2820-lock-false',
      {'remote.SSH.useExecServer': false},
      install => {
        deepStrictEqual(distinctLocks(install.during), [INSTALL_LOCK]);
        return Promise.resolve();
      },
    );
  });

  it('F-2408 AC-4, AC-29 (c2820-install-lock-true): with useExecServer true and the default lock settings the install holds one 0-byte lock file in the install folder of the data folder and none in /tmp', async () => {
    await installedWith(
      'c2820-lock-true',
      {'remote.SSH.useExecServer': true},
      install => {
        deepStrictEqual(distinctLocks(install.during), [INSTALL_LOCK]);
        return Promise.resolve();
      },
    );
  });

  it('F-2408 AC-7 (c2820-lock-tmp): with lockfilesInTmp true the lock file is in /tmp and the install folder holds none', async () => {
    await installedWith(
      'c2820-tmp',
      {'remote.SSH.lockfilesInTmp': true},
      install => {
        deepStrictEqual(distinctLocks(install.during), [TEMPORARY_LOCK]);
        return Promise.resolve();
      },
    );
  });

  it('F-2408 AC-8 (c2820-lock-ln): with useFlock false the lock location holds the two names of ln, 0 bytes with link count 2, during the install, and none once the window is connected', async () => {
    await installedWith('c2820-ln', {'remote.SSH.useFlock': false}, install => {
      deepStrictEqual(
        [distinctLocks(install.during), distinctLocks([install.after])],
        [LINKED_LOCKS, []],
      );
      return Promise.resolve();
    });
  });

  it("F-2408 AC-41 (c2820-tmp-foreign-flock): another user's /tmp lock file holds the connect as a busy lock: the retry notification, then the connection-failure dialog with the window disconnected, no server, and the connect succeeds once the file is removed", () =>
    foreignLockPart(true));

  it("F-2408 AC-41 (c2820-tmp-foreign-ln): another user's /tmp lock file holds the connect as a busy lock: the retry notification, then the connection-failure dialog with the window disconnected, no server, and the connect succeeds once the file is removed", () =>
    foreignLockPart(false));
});
