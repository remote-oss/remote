/**
 * @fileoverview F-2005's Restricted-Mode row (card #2488): in a folder window that answers core's startup question
 * with the refusal, the palette lists "Remote-SSH: Report Issue...", and running it activates the extension and
 * opens the reporter with the same preselection as in every other window kind. athena's ruling on PR #4603 puts the
 * Restricted cases of AC-1 and AC-7 in the trust suite, whose launch installs the run's extensions.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {isTrusted, startInWindow, variable} from '../windows/harness.ts';
import {sshActivations, windowWithLog} from '../windows/activation-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  closeReported,
  reporterAppears,
  reporterForm,
} from '../windows/issue-reporter.ts';

/** The answer of core's startup question that keeps the folder in Restricted Mode. */
const REFUSE = "No, I don't trust the authors";

/** How long the row lets the window settle after the answer, so that an activation that would come has come. */
const SETTLE_MILLISECONDS = 5000;

describe('F-2005 in a Restricted-Mode folder window (card #2488)', function () {
  this.timeout(300_000);

  afterEach(async () => {
    await closeAllButLocal();
  });

  it('F-2005 AC-1, AC-7 (c2488-restricted): the palette lists the command and running it activates the extension and opens the reporter in a Restricted-Mode folder window', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c2488-restricted-folder',
    );
    mkdirSync(folder, {recursive: true});
    const {name, logFile} = await windowWithLog(() => openFolderWindow(folder));
    await waitForDialog(name, 60_000);
    await answerDialog(name, REFUSE);
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    const listed = (await paletteItems(name, 'Remote-SSH: Report')).includes(
      'Remote-SSH: Report Issue...',
    );
    const before = sshActivations(logFile);
    const trusted = await isTrusted(name);
    let address: string | undefined;
    try {
      await startInWindow(name, 'opensshremotes.reportIssue');
      const reporter = await reporterAppears(20_000);
      address = reporter?.webSocketDebuggerUrl;
      const after = sshActivations(logFile);
      const form = await reporterForm(address);
      const issueType = form?.selects.find(
        select => select.id === 'issue-type',
      );
      const source = form?.selects.find(select => select.id === 'issue-source');
      const extension = form?.selects.find(
        select => select.id === 'extension-selector',
      );
      console.log(
        `c2488-restricted the activations ${JSON.stringify([before, after])} the form ${JSON.stringify(form)}`,
      );
      deepStrictEqual(
        {
          trusted,
          listed,
          activationsBefore: before,
          activationsAfter: after,
          reporter: reporter !== undefined,
          formTitle: form?.title,
          issueType: issueType?.selected,
          source: source?.selected,
          extension: extension?.selected,
        },
        {
          trusted: false,
          listed: true,
          activationsBefore: [],
          activationsAfter: ['onCommand:opensshremotes.reportIssue'],
          reporter: true,
          formTitle: 'Issue Reporter',
          issueType: 'Bug Report',
          source: 'A VSCodium extension',
          extension: 'Remote - SSH',
        },
      );
    } finally {
      await closeReported(address);
    }
  });
});
