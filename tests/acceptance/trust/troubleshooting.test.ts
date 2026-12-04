/**
 * @fileoverview F-2605 AC-14 (card #3869, #4035): the troubleshooting terminal of an untrusted remote folder window,
 * as the reference had it: a window that opens in Restricted Mode with no startup trust question. The terminal stays
 * empty while F-2601's dialog is open; once it is closed core asks for trust before it starts the terminal, and the
 * table appears when that request is answered with any of its three buttons.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  isTrusted,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  terminalNames,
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
  TROUBLESHOOTING_NAME,
} from '../windows/troubleshooting-support.ts';

/** The question of core's trust request. */
const TRUST_QUESTION = 'Do you trust the authors of the files in this folder?';

/** The answers of the request, and whether the folder is trusted after each. */
const ANSWERS = [
  ['Trust Folder & Continue', true],
  ['Cancel', false],
  ['Manage', false],
] as const;

describe('the troubleshooting terminal of an untrusted folder window (card #3869)', function () {
  this.timeout(300_000);
  let saved: string | undefined;

  before(async () => {
    saved = readUserSettings();
    await userSettings({
      // Core hides the tab list of a single terminal; the rows read what the panel lists.
      'terminal.integrated.tabs.hideCondition': 'never',
      // The reference's windows opened in Restricted Mode with no startup trust question.
      'security.workspace.trust.startupPrompt': 'never',
    });
  });

  after(() => {
    restoreUserSettings(saved);
  });

  it("F-2605 AC-14 (c3869-trust-answers): in an untrusted window a failed attempt leaves the terminal empty until core's trust request is answered, with each of Trust Folder & Continue, Cancel and Manage, and then it shows the table", async () => {
    const seen: Array<{
      answer: string;
      question: string;
      buttons: string[];
      terminals: number;
      before: string;
      table: boolean;
      dialog: unknown;
      trusted: boolean | undefined;
    }> = [];
    for (const [answer] of ANSWERS) {
      const name = `c3869-trust-${answer.split(' ')[0]?.toLowerCase() ?? ''}`;
      appendScript(dismissals(name));
      await openWindow('nowhere', name);
      try {
        await waitFor(
          'the failure dialog',
          () => recordLines('failureDialog', name).length > 0,
          120_000,
        );
        const asked = await waitForDialog(name);
        await new Promise(resolve => setTimeout(resolve, 2_000));
        const terminals = (await terminalNames(name)).filter(each =>
          each.includes(TROUBLESHOOTING_NAME),
        ).length;
        const before = (await terminalText(name)).trim();
        await answerDialog(name, answer);
        const table = await tableOf(name);
        seen.push({
          answer,
          question: asked.message,
          buttons: [...asked.buttons].sort(),
          terminals,
          before,
          table: table.some(line => line.includes('OfflineError')),
          dialog: await dialogOf(name),
          trusted: await isTrusted(name),
        });
      } finally {
        await closeWindow(name).catch(() => undefined);
      }
    }
    deepStrictEqual(
      seen,
      ANSWERS.map(([answer, trusted]) => ({
        answer,
        question: TRUST_QUESTION,
        buttons: ['Cancel', 'Manage', 'Trust Folder & Continue'],
        terminals: 1,
        before: '',
        table: true,
        dialog: undefined,
        trusted,
      })),
    );
  });
});
