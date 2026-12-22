/**
 * @fileoverview Two windows on one host through two aliases while the first installs (card #2821, F-2408 card C): the
 * second window waits for the host lock in legacy mode and says so in its progress notification. The first window
 * downloads from the run's slow source, which holds the install lock for about a minute.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  onHost,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  waitFor,
  windowEvents,
} from '../windows/harness.ts';
import {closeAllButLocal, dismissals} from '../windows/maintenance.ts';
import {toastDetails} from '../windows/renderer.ts';
import {slowInstallSettings, withoutStaleLocks} from './install-support.ts';
import {lookAtHost} from './lock-listing.ts';
import {
  aroundDialog,
  holdingTheHostLock,
  LAST_ATTEMPT,
  retryAnswer,
} from './wait-support.ts';

/** The window that installs, and the window that waits for it through the other alias. */
const FIRST = 'c2821-first';
const SECOND = 'c2821-second';

/** The windows of the restart row, named apart from the rows before it, whose scripted answers stay in the run's script. */
const HOLDING = 'c2821-holding';
const RESTARTING = 'c2821-restarting';

/** The retry stage of the waiting window: its words, with the attempt's number to be read out. */
const RETRY =
  /^Setting up SSH Host harness-second: (?:\(details\) )?Connect to VS Code Server - retry (\d+)$/u;

/** How many times the waiting window's notification is read, and how long apart. */
const READS = 12;
const READ_MILLISECONDS = 500;

/** What a retry notification reads: its attempt, its progress, its links and its buttons. */
interface Reading {
  retry: number;
  progress: string;
  links: string[];
  buttons: string[];
}

/** What the retry notification of window `name` reads now; none when it is not shown. */
async function retryNow(name: string): Promise<Reading | undefined> {
  for (const toast of await toastDetails(name)) {
    const found = RETRY.exec(toast.message);
    if (found !== null) {
      return {
        retry: Number(found[1]),
        progress: toast.progress,
        links: toast.links.map(link => link.text),
        buttons: toast.buttons,
      };
    }
  }
  return undefined;
}

/** Whether window `name`'s agent has reported it deactivated and then activated again. */
function reloaded(name: string): boolean {
  const names = windowEvents(name).map(event => event.event);
  const left = names.indexOf('deactivated');
  return left >= 0 && names.slice(left).includes('activated');
}

describe('two windows on one host through two aliases (card #2821, F-2408)', function () {
  this.timeout(600_000);

  after(async () => {
    await closeAllButLocal();
  });

  it('F-2408 AC-10 (c2821-retry): while the first window installs, the second window on another alias of the host shows Connect to VS Code Server - retry N, N rising by one from 1, with infinite progress, a details link and no buttons', async () => {
    const saved = readUserSettings();
    try {
      await withoutStaleLocks();
      await userSettings(slowInstallSettings({}));
      appendScript(dismissals(FIRST));
      appendScript(dismissals(SECOND));
      const installing = openWindow('harness', FIRST);
      await waitFor(
        'the first window to hold the install lock',
        async () => (await lookAtHost()).locks.length > 0,
        120_000,
      );
      await installing;
      await openWindow('harness-second', SECOND);
      const reads: Reading[] = [];
      for (let read = 0; read < READS; read += 1) {
        const now = await retryNow(SECOND);
        if (now !== undefined) {
          reads.push(now);
        }
        await new Promise(resolve => setTimeout(resolve, READ_MILLISECONDS));
      }
      const attempts = reads.map(each => each.retry);
      const distinct = [...new Set(attempts)];
      deepStrictEqual(
        {
          first: attempts[0],
          steps: attempts.every(
            (each, index) =>
              index === 0 ||
              [attempts[index - 1], (attempts[index - 1] ?? 0) + 1].includes(
                each,
              ),
          ),
          several: distinct.length >= 3,
          progress: [...new Set(reads.map(each => each.progress))],
          links: [...new Set(reads.map(each => each.links.join(',')))],
          buttons: [...new Set(reads.map(each => each.buttons.join(',')))],
        },
        {
          first: 1,
          steps: true,
          several: true,
          progress: ['infinite'],
          links: ['details'],
          buttons: [''],
        },
      );
    } finally {
      await closeWindow(SECOND).catch(() => undefined);
      await closeWindow(FIRST).catch(() => undefined);
      // The bracket keeps pkill's pattern from matching this shell's own command line.
      await onHost('sh', '-c', "pkill -f '[/]slow/' || true");
      restoreUserSettings(saved);
    }
  });
  it('F-2408 AC-16 (c2821-retry-restart): in the dialog after 30 attempts, Retry reloads the window and the wait starts again at retry 1', async () => {
    const saved = readUserSettings();
    try {
      await holdingTheHostLock(HOLDING);
      appendScript([retryAnswer(RESTARTING)]);
      await openWindow('harness-second', RESTARTING);
      await waitFor(
        'the dialog after 30 attempts',
        () => recordLines('failureDialog', RESTARTING).length > 0,
        300_000,
      );
      const detail = recordLines('failureDialog', RESTARTING)[0]?.question;
      await waitFor(
        'the retry notification after the reload',
        () =>
          Promise.resolve(
            aroundDialog(RESTARTING).after.length > 0 && reloaded(RESTARTING),
          ),
        120_000,
      ).catch((failure: unknown) => {
        throw new Error(
          `${(failure as Error).message}; the records of the window: ${JSON.stringify(recordLines(undefined, RESTARTING).map(line => [line.surface, line.question, line.answer]))}`,
          {cause: failure},
        );
      });
      const around = aroundDialog(RESTARTING);
      deepStrictEqual(
        {
          detail,
          lastBefore: around.before.at(-1),
          reloaded: reloaded(RESTARTING),
          first: around.after[0],
        },
        {
          detail: 'Could not establish connection to "harness-second".',
          lastBefore: LAST_ATTEMPT,
          reloaded: true,
          first: 1,
        },
      );
    } finally {
      await closeWindow(RESTARTING).catch(() => undefined);
      await closeWindow(HOLDING).catch(() => undefined);
      // The bracket keeps pkill's pattern from matching this shell's own command line.
      await onHost('sh', '-c', "pkill -f '[/]hang/' || true");
      restoreUserSettings(saved);
    }
  });
});
