/**
 * @fileoverview The fingerprint pick for the wording of OpenSSH 10 while the connect's progress offers "details" (F-2305
 * Q3): the pick stands in for the masked box of the reference, which stays open when the focus moves, so a click on
 * "details" leaves it open and its Continue lets the connect go on. The launch runs the pinned client, which writes
 * that wording; the classic wording's pick closes on a loss of focus and is a row of the unit tests.
 */

import {deepStrictEqual} from 'node:assert';
import {openAsking} from '../windows/asking-host.ts';
import {
  closeWindow,
  connectedWithin,
  connectionLog,
  readUserSettings,
  restoreUserSettings,
  waitFor,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {
  clickQuickPickRow,
  clickToastLink,
  panelShown,
  quickPickOf,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** The start of the message of the progress notification that carries the "details" link. */
const PROGRESS = 'Setting up SSH Host';

/** The part of ssh's fingerprint line that tells the wording of OpenSSH 10: a colon after "is". */
const OPENSSH_10_WORDING = 'key fingerprint is:';

describe('the fingerprint pick and "details" (card #3855, F-2305 Q3)', function () {
  this.timeout(300_000);
  let saved: string | undefined;

  before(async () => {
    saved = readUserSettings();
    await closeAllButLocal();
  });

  after(async () => {
    restoreUserSettings(saved);
    await closeAllButLocal();
  });

  it('F-2305 AC-43 (c3855-details-pick): with the wording of OpenSSH 10 the pick stays open when "details" takes the focus, and its Continue lets the connect go on', async () => {
    const name = 'c3855-details-pick';
    const logMark = connectionLog().length;
    await openAsking(name, false);
    await waitForQuickPick(name, 90_000);
    const wording = connectionLog()
      .slice(logMark)
      .some(line => line.includes(OPENSSH_10_WORDING));
    await clickToastLink(name, PROGRESS, 'details');
    await waitFor('the panel after "details"', () => panelShown(name), 30_000);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const afterDetails = (await quickPickOf(name))?.items;
    // The click on "details" moved the focus to the panel: the user's way back to the pick is a click on its row.
    await clickQuickPickRow(name, 'Continue');
    await connectedWithin(name, 120_000);
    await closeWindow(name);
    deepStrictEqual(
      {wording, afterDetails},
      {
        wording: true,
        afterDetails: ['Continue', 'Cancel'],
      },
    );
  });
});
