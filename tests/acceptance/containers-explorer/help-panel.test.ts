/**
 * @fileoverview The "Help and feedback" section of the Remote Explorer (card containers-218): where it is present, how it
 * folds, and what its rows do. A dev-container window matches one contributor's `remoteName`, so its rows open that
 * contributor's link directly (AC-13, AC-14); a virtual workspace hides Get Started from the palette while the section
 * still lists it (AC-18); with no remote matching either contributor the rows show core's pick (AC-24, in the
 * extensionpack launch).
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {closeWindow, variable, waitFor} from '../windows/harness.ts';
import {
  connectedWindow,
  openFolderWindow,
  openMemoryWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';
import {
  activateHelpPanelRow,
  answerDialog,
  clickQuickPickRow,
  closeIssueReporter,
  dialogOf,
  focusWindow,
  helpPanelRows,
  issueReporterForm,
  issueReporterWindows,
  paletteRows,
  quickPickRows,
  waitForQuickPick,
  type IssueReporterForm,
} from '../windows/renderer.ts';
import {
  helpLinksOf,
  isExpanded,
  PANEL_ROWS,
  panelRowsDrawn,
  rowOpened,
  sameUrl,
  sectionExpanded,
  sectionOf,
} from '../windows/help-section.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The title the get-started command holds in the palette, category first. */
const GET_STARTED = 'Dev Containers: Get Started with Dev Containers';

/** The reimplementation's own links (the reference's `aka.ms` values are reference data, not asserted). */
const LINKS = helpLinksOf('remote-containers');

/** A folder of the run named `label`, with no files. */
function plainFolder(label: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return folder;
}

describe('the Help and feedback section (card containers-218)', function () {
  this.timeout(900_000);

  it('F-0105 AC-7 (c218-panel): in a local folder window, in a window with no folder at all and in a dev-container window, the section is present, collapsed by default, and expands to its four rows in order', async () => {
    const kinds = [
      ['folder', () => openFolderWindow(plainFolder('c218-panel-folder'))],
      ['none', emptyLocalWindow],
      ['dev-container', () => connectedWindow('c218-panel')],
    ] as const;
    const results: unknown[] = [];
    for (const [kind, open] of kinds) {
      if (kind === 'dev-container') {
        const {name, folder} = await (
          open as () => Promise<{
            name: string;
            folder: string;
          }>
        )();
        try {
          await sectionOf(name);
          const collapsedByDefault = (await isExpanded(name)) === false;
          await sectionExpanded(name);
          await panelRowsDrawn(name);
          const rows = (await helpPanelRows(name)) ?? [];
          results.push({kind, collapsedByDefault, rows});
        } finally {
          await closeWindow(name).catch(() => undefined);
          await removeContainers(folder).catch(() => undefined);
        }
      } else {
        const name = await open();
        try {
          await sectionOf(name);
          const collapsedByDefault = (await isExpanded(name)) === false;
          await sectionExpanded(name);
          await panelRowsDrawn(name);
          const rows = (await helpPanelRows(name)) ?? [];
          results.push({kind, collapsedByDefault, rows});
        } finally {
          await closeWindow(name).catch(() => undefined);
        }
      }
    }
    deepStrictEqual(
      results,
      ['folder', 'none', 'dev-container'].map(kind => ({
        kind,
        collapsedByDefault: true,
        rows: PANEL_ROWS,
      })),
    );
  });

  it("F-0105 AC-13, AC-14 (c218-devcontainer): in a dev-container window, the section's three link rows each open the reimplementation's own link for that row, and its Report Issue row opens the Issue Reporter for Dev Containers with an empty description", async () => {
    const {name, folder} = await connectedWindow('c218-dc');
    try {
      await focusWindow(name);
      await sectionOf(name);
      await sectionExpanded(name);
      for (const [rowLabel, url] of [
        ['Get Started', LINKS.getStarted],
        ['Read Documentation', LINKS.documentation],
        ['Review Issues', LINKS.issues],
      ] as const) {
        installBrowser();
        const opened = await rowOpened(name, rowLabel);
        if (!sameUrl(opened, url)) {
          throw new Error(
            `the ${rowLabel} row of window ${name} opened ${opened}, not ${url}`,
          );
        }
      }
      // The Report Issue row opens the Issue Reporter preset to Dev Containers, with no description of its own.
      installBrowser();
      await activateHelpPanelRow(name, 'Report Issue');
      await waitFor(
        'the Issue Reporter window',
        async () => (await issueReporterWindows()) === 1,
        60_000,
      );
      let form: IssueReporterForm | undefined;
      await waitFor(
        'the reporter form to name its extension',
        async () => {
          form = await issueReporterForm();
          return form.extension !== undefined;
        },
        30_000,
      );
      const settled = form;
      if (settled === undefined) {
        throw new Error('the reporter form named no extension');
      }
      deepStrictEqual(
        {
          opened: openedUrls(),
          source: settled.source,
          extension: settled.extension,
          emptyDescription: settled.body === undefined || settled.body === '',
        },
        {
          opened: [],
          source: 'A VSCodium extension',
          extension: 'Dev Containers',
          emptyDescription: true,
        },
      );
    } finally {
      await closeIssueReporter().catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it("F-0105 AC-18 (c218-virtual): in a window whose only root is virtual, Get Started is absent from the palette, while the section still holds its four rows, and picking this extension's entry of its Get Started row's pick opens the reimplementation's link", async () => {
    const name = await openMemoryWindow();
    try {
      await focusWindow(name);
      const getStartedAbsent = !(
        await paletteRows(name, 'Dev Containers: Get Started')
      ).includes(GET_STARTED);
      await sectionOf(name);
      await sectionExpanded(name);
      await panelRowsDrawn(name);
      const rows = (await helpPanelRows(name)) ?? [];
      // With no remote connection matching either contributor, the row shows core's pick, whose entry names the link.
      installBrowser();
      await activateHelpPanelRow(name, 'Get Started');
      await waitForQuickPick(name, 30_000);
      const descriptions = (await quickPickRows(name)).map(
        each => each.description,
      );
      // Picking this extension's entry opens the reimplementation's link, and nothing of the other contributor's.
      const pickedFrom = openedUrls().length;
      await clickQuickPickRow(name, LINKS.displayName);
      await waitFor(
        `the pick's entry for ${LINKS.displayName} of window ${name} to open its link`,
        async () => {
          const prompt = await dialogOf(name);
          if (prompt !== undefined) {
            await answerDialog(name, 'Open');
          }
          return openedUrls().length > pickedFrom;
        },
        30_000,
      );
      deepStrictEqual(
        {
          getStartedAbsent,
          rows,
          linkInPick: descriptions.includes(LINKS.getStarted),
          pickedOpened: openedUrls().slice(pickedFrom),
        },
        {
          getStartedAbsent: true,
          rows: PANEL_ROWS,
          linkInPick: true,
          pickedOpened: [LINKS.getStarted],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
