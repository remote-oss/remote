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
  restoreUserSettings,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {closeAllButLocal, dismissals} from '../windows/maintenance.ts';
import {toastDetails} from '../windows/renderer.ts';
import {slowInstallSettings, withoutStaleLocks} from './install-support.ts';
import {lookAtHost} from './lock-listing.ts';

/** The window that installs, and the window that waits for it through the other alias. */
const FIRST = 'c2821-first';
const SECOND = 'c2821-second';

/** The retry stage of the waiting window: its words, with the attempt's number to be read out. */
const RETRY =
  /^Setting up SSH Host harness-second: (?:\(details\) )?Connect to VS Code Server - retry (\d+)$/u;

/** How many times the waiting window's notification is read, and how long apart. */
const READS = 12;
const READ_MILLISECONDS = 500;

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
      const reads: Array<{
        retry: number;
        progress: string;
        links: string[];
        buttons: string[];
      }> = [];
      for (let read = 0; read < READS; read += 1) {
        for (const toast of await toastDetails(SECOND)) {
          const found = RETRY.exec(toast.message);
          if (found !== null) {
            reads.push({
              retry: Number(found[1]),
              progress: toast.progress,
              links: toast.links.map(link => link.text),
              buttons: toast.buttons,
            });
          }
        }
        await new Promise(resolve => setTimeout(resolve, READ_MILLISECONDS));
      }
      const attempts = [...new Set(reads.map(each => each.retry))];
      deepStrictEqual(
        {
          first: attempts[0],
          rising: attempts.every((each, index) => each === index + 1),
          several: attempts.length >= 3,
          progress: [...new Set(reads.map(each => each.progress))],
          links: [...new Set(reads.map(each => each.links.join(',')))],
          buttons: [...new Set(reads.map(each => each.buttons.join(',')))],
        },
        {
          first: 1,
          rising: true,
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
});
