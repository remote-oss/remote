/**
 * @fileoverview The "Help and feedback" section with two installed extensions contributing (card containers-218, AC-24):
 * activating one of its rows shows VS Code core's own quick pick, one entry per contributing extension, and dismissing it
 * opens nothing. The pick is core's, not the reimplementation's: the row's entries and placeholder are read straight from
 * the window. Choosing an entry opens that extension's link ([oss] `src/vs/platform/remoteTunnel/...`'s
 * `takeAction` -> `openerService.open`), which the harness cannot trigger: opening the pick takes the window's focus away
 * to a walkthrough window, so the window can no longer hold the focus the pick needs to accept an entry (issue comment
 * notes the measured difference).
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {closeWindow, inWindow, variable, waitFor} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  activateHelpPanelRow,
  focusWindow,
  paneExpanded,
  pressEscape,
  quickPickOf,
  quickPickRows,
  remoteExplorerSections,
  togglePane,
  waitForQuickPick,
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

  it("F-0105 AC-24 (c218-picker): activating a row of the section shows core's pick, one entry per contributing extension with its link, and dismissing it opens nothing", async () => {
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
      const expected = sortedRows([
        [OTHER.displayName, OTHER.getStarted],
        [OURS.displayName, OURS.getStarted],
      ]);
      deepStrictEqual(
        {
          placeholder: pick.placeholder,
          rows,
          nothingOpened: openedUrls(),
        },
        {
          placeholder: 'Select url to open',
          rows: expected,
          nothingOpened: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
