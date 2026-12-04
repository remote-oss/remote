/**
 * @fileoverview The "Help and feedback" section with two installed extensions contributing (card containers-218, AC-24):
 * activating one of its rows shows VS Code core's own quick pick, one entry per contributing extension with its link, and dismissing it
 * opens nothing. The pick is core's, not the reimplementation's: the row's entries and placeholder are read straight from
 * the window. The row's own click is what activates it, so the click alone opens the pick, and no Enter follows it — an
 * Enter there would be the pick's accept of the row it has focused. Choosing an entry opens that extension's link
 * ([oss] `src/vs/platform/remoteTunnel/...`'s `takeAction` -> `openerService.open`), or for Report Issue the Issue
 * Reporter preset to it, and the choice is the keys a user presses on the entry: the arrow keys from the pick's focused
 * row to the entry's row, and an Enter.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {closeWindow, inWindow, variable, waitFor} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  activateHelpPanelRow,
  answerDialog,
  chooseQuickPickRow,
  closeIssueReporter,
  dialogOf,
  focusWindow,
  issueReporterForm,
  issueReporterWindows,
  paneExpanded,
  pressEscape,
  quickPickOf,
  quickPickRows,
  remoteExplorerSections,
  togglePane,
  waitForQuickPick,
  type IssueReporterForm,
} from '../windows/renderer.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The section's title and the row the row activates. */
const SECTION = 'Help and feedback';
const ROW_LABEL = 'Get Started';

/** The `remoteHelp` links a package contributes, read from its manifest under `packages`. */
function helpLinksOf(packageName: string): {
  displayName: string;
  getStarted: string;
} {
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'packages',
        packageName,
        'package.json',
      ),
      'utf8',
    ),
  ) as {
    displayName: string;
    contributes: {remoteHelp: Record<string, string>};
  };
  const getStarted = manifest.contributes.remoteHelp.getStarted;
  if (getStarted === undefined) {
    throw new Error(`${packageName} names no getStarted link`);
  }
  return {displayName: manifest.displayName, getStarted};
}

/** The two contributors installed on top of the run, by their packages. */
const OURS = helpLinksOf('remote-containers');
const OTHER = helpLinksOf('remote-ssh');

/** A folder of the run named `label`, with no files. */
function plainFolder(label: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** The rows of a pick, as `[label, description]`, sorted by label so the two contributors' order does not matter. */
function sortedRows(rows: Array<[string, string]>): Array<[string, string]> {
  return [...rows].sort((first, second) => (first[0] < second[0] ? -1 : 1));
}

describe('the Help and feedback section with two contributors (card containers-218)', function () {
  this.timeout(300_000);

  it("F-0105 AC-24 (c218-picker): activating a row of the section shows core's pick, one entry per contributing extension with its link, and dismissing it opens nothing; picking this extension's entry opens that row's own link, or for Report Issue the Issue Reporter preset to it with an empty description; and picking the other extension's entry opens its link, and nothing of ours", async () => {
    const name = await openFolderWindow(plainFolder('c218-picker'));
    try {
      await focusWindow(name);
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        `the ${SECTION} section of window ${name}`,
        async () => {
          const sections = await remoteExplorerSections(name).catch(
            (): string[] => [],
          );
          return sections.includes(SECTION);
        },
        60_000,
      );
      if ((await paneExpanded(name, SECTION)) === false) {
        await togglePane(name, SECTION);
      }
      // Activated as soon as the section is usable: the pick's entries are read from the window.
      installBrowser();
      await activateHelpPanelRow(name, ROW_LABEL);
      const pick = await waitForQuickPick(name, 30_000);
      const rows = sortedRows(
        (await quickPickRows(name)).map<[string, string]>(each => [
          each.label,
          each.description,
        ]),
      );
      // Dismissed, the pick opens nothing.
      await pressEscape(name);
      await waitFor(
        `the pick over the ${ROW_LABEL} row of window ${name} to close`,
        async () => (await quickPickOf(name)) === undefined,
        10_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3_000));
      const dismissed = openedUrls();
      // Picking this extension's entry opens that row's own link, and nothing else.
      await activateHelpPanelRow(name, ROW_LABEL);
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, OURS.displayName);
      await waitFor(
        `the pick's entry for ${OURS.displayName} of window ${name} to open its link`,
        async () => {
          const prompt = await dialogOf(name);
          if (prompt !== undefined) {
            await answerDialog(name, 'Open');
          }
          return openedUrls().length > dismissed.length;
        },
        30_000,
      );
      const afterOurs = openedUrls().length;
      // Picking it for Report Issue opens the Issue Reporter preset to this extension, with an empty description.
      await activateHelpPanelRow(name, 'Report Issue');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, OURS.displayName);
      await waitFor(
        'the Issue Reporter window',
        async () => (await issueReporterWindows()) === 1,
        60_000,
      );
      let reporterForm: IssueReporterForm | undefined;
      await waitFor(
        'the reporter form to name its extension',
        async () => {
          reporterForm = await issueReporterForm();
          return reporterForm.extension !== undefined;
        },
        30_000,
      );
      const reporter = reporterForm;
      if (reporter === undefined) {
        throw new Error('the reporter form named no extension');
      }
      const reporterFacts = {
        source: reporter.source,
        extension: reporter.extension,
        emptyDescription: reporter.body === undefined || reporter.body === '',
      };
      await closeIssueReporter();
      // The Issue Reporter held the display's focus, so the window comes back to the front for its next row.
      await focusWindow(name);
      // Picking the other extension's entry opens its link, and nothing of ours.
      const beforeOther = openedUrls().length;
      await activateHelpPanelRow(name, ROW_LABEL);
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, OTHER.displayName);
      await waitFor(
        `the pick's entry for ${OTHER.displayName} of window ${name} to open its link`,
        async () => {
          const prompt = await dialogOf(name);
          if (prompt !== undefined) {
            await answerDialog(name, 'Open');
          }
          return openedUrls().length > beforeOther;
        },
        30_000,
      );
      const expected = sortedRows([
        [OTHER.displayName, OTHER.getStarted],
        [OURS.displayName, OURS.getStarted],
      ]);
      deepStrictEqual(
        {
          placeholder: pick.placeholder,
          rows,
          dismissed,
          ours: openedUrls().slice(dismissed.length, afterOurs),
          reporter: reporterFacts,
          other: openedUrls().slice(beforeOther),
        },
        {
          placeholder: 'Select url to open',
          rows: expected,
          dismissed: [],
          ours: [OURS.getStarted],
          reporter: {
            source: 'A VSCodium extension',
            extension: OURS.displayName,
            emptyDescription: true,
          },
          other: [OTHER.getStarted],
        },
      );
    } finally {
      await closeIssueReporter().catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
    }
  });
});
