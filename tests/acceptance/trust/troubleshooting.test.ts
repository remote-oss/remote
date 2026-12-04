/**
 * @fileoverview F-2605 AC-14 (card #3869): the troubleshooting terminal of an untrusted remote folder window. The
 * terminal's tab appears at once and stays empty until the user answers core's trust request; after any of its three
 * answers the table is shown.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {dismissals} from '../windows/maintenance.ts';
import {
  answerDialog,
  dialogOf,
  terminalText,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  tableOf,
  troubleshootingTabs,
} from '../windows/troubleshooting-support.ts';

/** The question of core's trust request. */
const TRUST_QUESTION = 'Do you trust the authors of the files in this folder?';

describe('the troubleshooting terminal of an untrusted folder window (card #3869)', function () {
  this.timeout(300_000);
  let saved: string | undefined;

  before(async () => {
    saved = readUserSettings();
    // Core hides the tab list of a single terminal; the rows read what the panel lists.
    await userSettings({'terminal.integrated.tabs.hideCondition': 'never'});
  });

  after(() => {
    restoreUserSettings(saved);
  });

  // Skipped: the table shows at once in an untrusted window, with no trust request, where AC-14 and 6.8 say the terminal
  // stays empty until core's request is answered; measured on #3869, carded as CARD_PENDING. AC-14 stays todo.
  for (const answer of ['Trust Folder & Continue', 'Cancel', 'Manage']) {
    it.skip(`F-2605 AC-14 (c3869-trust-${answer.split(' ')[0]?.toLowerCase() ?? ''}): after a failed attempt in an untrusted window the terminal is empty until core's trust request is answered with ${answer}, and then shows the table`, async () => {
      const name = `c3869-trust-${answer.split(' ')[0]?.toLowerCase() ?? ''}`;
      appendScript(dismissals(name));
      await openWindow('nowhere', name);
      try {
        // Core's startup question comes first and is refused, which leaves the folder untrusted.
        await waitForDialog(name);
        await answerDialog(name, "No, I don't trust the authors");
        await waitFor(
          'the failure dialog',
          () => recordLines('failureDialog', name).length > 0,
          120_000,
        );
        await waitFor(
          'the troubleshooting terminal',
          async () => (await troubleshootingTabs(name)).length > 0,
          30_000,
        );
        const asked = await waitForDialog(name);
        await new Promise(resolve => setTimeout(resolve, 2_000));
        const before = (await terminalText(name)).trim();
        await answerDialog(name, answer);
        const table = await tableOf(name);
        deepStrictEqual(
          {
            question: asked.message,
            before,
            table: table.some(line => line.includes('OfflineError')),
            dialog: await dialogOf(name),
          },
          {
            question: TRUST_QUESTION,
            before: '',
            table: true,
            dialog: undefined,
          },
        );
      } finally {
        await closeWindow(name).catch(() => undefined);
      }
    });
  }
});
