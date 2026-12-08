/**
 * @fileoverview The "Help and feedback" section of the Remote Explorer: where it is, how it folds, and what activating a
 * row does. The section's rows come from the `remoteHelp` links of the installed extensions that contribute them; core
 * opens a row's link directly when the window's remote matches one contributor's `remoteName`, and shows its own pick —
 * one entry per contributing extension — when it does not.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {inWindow, waitFor} from './harness.ts';
import {
  activateHelpPanelRow,
  answerDialog,
  dialogOf,
  helpPanelRows,
  paneExpanded,
  remoteExplorerSections,
  togglePane,
} from './renderer.ts';
import {openedUrls} from './web-ui-support.ts';

/** The section's title. */
const SECTION = 'Help and feedback';

/** Its rows, in the order the section holds them. */
export const PANEL_ROWS = [
  'Get Started',
  'Read Documentation',
  'Review Issues',
  'Report Issue',
] as const;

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
export function helpLinksOf(packageName: string): {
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

/** Waits for the section of the Remote Explorer of `name`, opening the explorer first. */
export async function sectionOf(name: string): Promise<void> {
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
export function isExpanded(name: string): Promise<boolean | undefined> {
  return paneExpanded(name, SECTION);
}

/** Expands the section of `name` when it is folded, with no wait for the rows: a row's settle belongs to the click. */
export async function sectionExpanded(name: string): Promise<void> {
  if ((await isExpanded(name)) === false) {
    await togglePane(name, SECTION);
  }
}

/** Waits for the section's rows of `name` drawn as `PANEL_ROWS`, in order. */
export async function panelRowsDrawn(name: string): Promise<void> {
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
 * Activates the row labelled `rowLabel` of the section of `name` and waits for its link to reach the recording browser,
 * answering core's link-protection prompt when it shows; the address the row opens, once.
 */
export async function rowOpened(
  name: string,
  rowLabel: string,
): Promise<string> {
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
export function sameUrl(first: string, second: string): boolean {
  const left = new URL(first);
  const right = new URL(second);
  return (
    left.origin === right.origin &&
    left.pathname === right.pathname &&
    decodeURIComponent(left.search) === decodeURIComponent(right.search)
  );
}
