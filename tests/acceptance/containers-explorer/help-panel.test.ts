/**
 * @fileoverview The "Help and feedback" section of the Remote Explorer (card containers-218): where it is present, how it
 * folds, and what its rows do. A dev-container window matches one contributor's `remoteName`, so its rows open that
 * contributor's link directly (AC-13, AC-14); a virtual workspace hides Get Started from the palette while the section
 * still lists it (AC-18); with no remote matching either contributor the rows show core's pick (AC-24, in the
 * extensionpack launch).
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {closeWindow, inWindow, variable, waitFor} from '../windows/harness.ts';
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
  paneExpanded,
  paletteRows,
  quickPickRows,
  remoteExplorerSections,
  togglePane,
  waitForQuickPick,
  type IssueReporterForm,
} from '../windows/renderer.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The section's title and its rows, in the order the section holds them. */
const SECTION = 'Help and feedback';
const PANEL_ROWS = [
  'Get Started',
  'Read Documentation',
  'Review Issues',
  'Report Issue',
];

/** The title the get-started command holds in the palette, category first. */
const GET_STARTED = 'Dev Containers: Get Started with Dev Containers';

/** The `remoteHelp` field `key` of `links`, or an error naming the package that has none. */
function requiredLink(
  links: Record<string, string>,
  key: string,
  packageName: string,
): string {
  const value = links[key];
  if (value === undefined) {
    throw new Error(`${packageName} names no ${key} link`);
  }
  return value;
}

/** The display name a package contributes, and its `remoteHelp` links, read from its manifest under `packages`. */
function helpLinksOf(packageName: string): {
  displayName: string;
  getStarted: string;
  documentation: string;
  issues: string;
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
  return {
    displayName: manifest.displayName,
    getStarted: requiredLink(
      manifest.contributes.remoteHelp,
      'getStarted',
      packageName,
    ),
    documentation: requiredLink(
      manifest.contributes.remoteHelp,
      'documentation',
      packageName,
    ),
    issues: requiredLink(
      manifest.contributes.remoteHelp,
      'issues',
      packageName,
    ),
  };
}

/** The reimplementation's own links (the reference's `aka.ms` values are reference data, not asserted). */
const LINKS = helpLinksOf('remote-containers');

/** A folder of the run named `label`, with no files. */
function plainFolder(label: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** Waits for the section of the Remote Explorer of `name`, opening the explorer first. */
async function sectionOf(name: string): Promise<void> {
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
}

/** Whether the section of the Remote Explorer of `name` is expanded. */
function isExpanded(name: string): Promise<boolean | undefined> {
  return paneExpanded(name, SECTION);
}

/** Expands the section of `name` when it is folded, with no wait for the rows: a row's settle belongs to the click. */
async function sectionExpanded(name: string): Promise<void> {
  if ((await isExpanded(name)) === false) {
    await togglePane(name, SECTION);
  }
}

/** Waits for the section's rows of `name` drawn as `PANEL_ROWS`, in order. */
async function panelRowsDrawn(name: string): Promise<void> {
  await waitFor(
    `the rows of the ${SECTION} section of window ${name}`,
    async () => {
      const labels = await helpPanelRows(name).catch(
        (): string[] | undefined => [],
      );
      return (
        (labels ?? []).length === PANEL_ROWS.length &&
        (labels ?? []).every((label, index) => label === PANEL_ROWS[index])
      );
    },
    30_000,
  );
}

/**
 * Activates the row labelled `row` of the section of `name` and waits for its link to reach the recording browser,
 * answering core's link-protection prompt when it shows; the address the row opens, once.
 */
async function rowOpened(name: string, rowLabel: string): Promise<string> {
  await activateHelpPanelRow(name, rowLabel);
  await waitFor(
    `the ${rowLabel} row of window ${name} to open its link`,
    async () => {
      const prompt = await dialogOf(name);
      if (prompt !== undefined) {
        await answerDialog(name, 'Open');
      }
      return openedUrls().length > 0;
    },
    30_000,
  );
  const urls = openedUrls();
  if (urls.length !== 1) {
    throw new Error(
      `the ${rowLabel} row of window ${name} opened ${String(urls.length)} links`,
    );
  }
  const opened = urls[0];
  if (opened === undefined) {
    throw new Error(
      `the ${rowLabel} row of window ${name} opened an unnamed link`,
    );
  }
  return opened;
}

/** Whether two addresses name the same link: core re-encodes a URL's query when it opens one, so the query is compared decoded. */
function sameUrl(first: string, second: string): boolean {
  const left = new URL(first);
  const right = new URL(second);
  return (
    left.origin === right.origin &&
    left.pathname === right.pathname &&
    decodeURIComponent(left.search) === decodeURIComponent(right.search)
  );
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
