/**
 * @fileoverview The client lock of one alias in two windows (card #2824, F-2408 card E): the second window waits for
 * the first, ends in the dialog after two minutes, and after Retry takes the lock over once its file is four
 * minutes old, while the first window still installs. The file's age is set, not waited for.
 */

import {deepStrictEqual} from 'node:assert';
import {readdirSync, statSync, utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  appendScript,
  closeWindow,
  connectionLog,
  onHost,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  waitFor,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {lookAtHost} from './lock-listing.ts';
import {aroundDialog, holdingTheHostLock, retryAnswer} from './wait-support.ts';

/** The window that installs and holds both locks, and the window of the same alias that waits for it. */
const OWNER = 'c2824-owner';
const TAKER = 'c2824-taker';

/** The client lock files of the editor's temporary folder. */
const CLIENT_LOCK = /^vscode-remote-ssh-[0-9a-f]{8}-install\.lock$/u;

/** How old the lock file is made, in seconds: a few seconds short of the four minutes after which a waiting window takes it. */
const AGED_SECONDS = 235;

/** The paths of the client lock files now. */
function clientLocks(): string[] {
  return readdirSync(tmpdir())
    .filter(name => CLIENT_LOCK.test(name))
    .map(name => path.join(tmpdir(), name));
}

describe('the client lock of one alias in two windows (card #2824, F-2408)', function () {
  this.timeout(900_000);

  after(async () => {
    await closeAllButLocal();
  });

  it('F-2408 AC-35 (c2824-takeover): after one Retry, a window waiting for the client lock of its alias takes it over when the file is four minutes old, while the first window installs, and meets the first window’s host lock with Connect to VS Code Server - retry 1', async () => {
    const saved = readUserSettings();
    try {
      await holdingTheHostLock(OWNER);
      await waitFor(
        'the client lock file of the owner',
        () => Promise.resolve(clientLocks().length === 1),
        60_000,
      );
      appendScript([retryAnswer(TAKER)]);
      await openWindow('harness', TAKER);
      await waitFor(
        'the dialog after two minutes',
        () => recordLines('failureDialog', TAKER).length > 0,
        300_000,
      );
      const aged = new Date(Date.now() - AGED_SECONDS * 1000);
      for (const lock of clientLocks()) {
        utimesSync(lock, aged, aged);
      }
      await waitFor(
        'the retry stage of the taker',
        () => Promise.resolve(aroundDialog(TAKER).after.length > 0),
        120_000,
      ).catch((failure: unknown) => {
        throw new Error(
          `${(failure as Error).message}; the records of the window: ${JSON.stringify(recordLines(undefined, TAKER).map(line => [line.surface, line.question, line.answer]))}; the temporary folder: ${JSON.stringify(
            readdirSync(tmpdir())
              .filter(name => name.includes('remote-ssh'))
              .map(name => [
                name,
                Math.round(
                  (Date.now() - statSync(path.join(tmpdir(), name)).mtimeMs) /
                    1000,
                ),
              ]),
          )}; the log: ${connectionLog({withTimes: true})
            .filter(line => /lock|timed|Waiting|Acquir|failed/iu.test(line))
            .slice(-40)
            .join(' | ')}`,
          {cause: failure},
        );
      });
      const records = recordLines(undefined, TAKER).map(line => line.question);
      deepStrictEqual(
        {
          waited: records.some(each =>
            each.includes('Waiting for other windows to connect'),
          ),
          first: aroundDialog(TAKER).after[0],
          dialogs: recordLines('failureDialog', TAKER).length,
          hostLockHeld: (await lookAtHost()).locks.length > 0,
          ownerDialogs: recordLines('failureDialog', OWNER).length,
        },
        {
          waited: true,
          first: 1,
          dialogs: 1,
          hostLockHeld: true,
          ownerDialogs: 0,
        },
      );
    } finally {
      await closeWindow(TAKER).catch(() => undefined);
      await closeWindow(OWNER).catch(() => undefined);
      // The bracket keeps pkill's pattern from matching this shell's own command line.
      await onHost('sh', '-c', "pkill -f '[/]hang/' || true");
      restoreUserSettings(saved);
    }
  });
});
