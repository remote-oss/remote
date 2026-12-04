/**
 * @fileoverview F-2304 AC-32 read from the dialogs the editor draws (card #4006): the launch has no script, so the failure
 * dialog of a connect that timed out is the one the editor draws, in the order it draws it after core's trust dialog. The
 * rows of `trust-terminal` read the record, which logs when the extension asks for a dialog, not when the editor draws it.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  openWindow,
  recordLines,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  statusItemText,
  waitForDialog,
} from '../windows/renderer.ts';

/** The question of core's trust request. */
const TRUST_QUESTION = 'Do you trust the authors of the files in this folder?';

/** The window of the row. */
const WINDOW = 'c4006-drawn-order';

/** What a dialog shows, as one line: its message, its text and its buttons. */
function lineOf(
  shown:
    {message: string; details: string; buttons?: readonly string[]} | undefined,
): string {
  return shown === undefined
    ? 'none'
    : `${shown.message}|${shown.details}|${[...(shown.buttons ?? [])].join(',')}`;
}

describe('the failure dialog of a trust request left open (card #4006)', function () {
  this.timeout(300_000);

  it('F-2304 AC-32 (c4006-drawn-order): with the trust dialog left open until the connect timed out the editor draws only the trust dialog, and after the cancel it draws the dialog that the connect timed out', async () => {
    await openWindow('harness', WINDOW);
    try {
      await waitForDialog(WINDOW);
      await waitFor(
        'the progress to end',
        () => recordLines('progressEnd', WINDOW).length > 0,
        60_000,
      );
      // The extension has given up and asked for its dialog by now: what the editor draws is read for the next 3 seconds.
      const drawn = new Set<string>();
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        drawn.add(lineOf(await dialogOf(WINDOW)));
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const before = {
        drawn: [...drawn],
        progress: (await notifications(WINDOW)).filter(text =>
          text.startsWith('Setting up SSH Host'),
        ),
        // Nothing of the failure is drawn another way, as a notification, while the trust dialog is open.
        failure: (await notifications(WINDOW)).filter(text =>
          text.includes('Could not establish connection'),
        ),
        indicator: (
          await statusItemText(
            WINDOW,
            'status.host',
            'Disconnected from SSH: harness',
            15_000,
          )
        ).replace(/: harness$/u, ''),
      };
      await answerDialog(WINDOW, 'Cancel');
      await waitFor(
        'the failure dialog',
        async () => (await dialogOf(WINDOW))?.message !== TRUST_QUESTION,
        15_000,
      );
      const after = lineOf(await dialogOf(WINDOW));
      deepStrictEqual(
        {before, after},
        {
          before: {
            drawn: [`${TRUST_QUESTION}||Manage,Cancel,Trust Folder & Continue`],
            progress: [],
            failure: [],
            indicator: 'Disconnected from SSH',
          },
          after:
            '|Could not establish connection to "harness": Connecting with SSH timed out.|Retry,More Actions...,Close Remote',
        },
      );
    } finally {
      await closeWindow(WINDOW).catch(() => undefined);
    }
  });
});
