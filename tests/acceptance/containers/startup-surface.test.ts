/**
 * @fileoverview What the extension shows at start (F-0101 AC-1, AC-2, card #5783): its commands are in the palette of
 * a window with no folder and nothing of it shows, and a plain folder shows nothing of the extension's, read against
 * the extension's own manifest.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  commandsOf,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {docker} from '../windows/attach-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  DEFERRED_COMMANDS,
  packageFile,
  packageText,
  UNREGISTERED_COMMANDS,
} from '../windows/package-commands.ts';
import {
  activityBarLabels,
  allQuickPickRows,
  dialogOf,
  noticesOnceSettled,
  pressEscape,
  quickPickRows,
  rememberPage,
  remoteExplorerSections,
  statusBarText,
  toastDetails,
  typeInQuickPick,
} from '../windows/renderer.ts';

/** The commands the palette lists for the text "Dev Containers", named by the criterion. */
const NAMED_COMMANDS = [
  'Dev Containers: Get Started with Dev Containers',
  'Dev Containers: Help',
  'Dev Containers: Settings',
  'Remote Explorer: Focus on Dev Containers View',
];

/** How many rows the palette lists for "Dev Containers" at start. */
const PALETTE_ROWS = 27;

/** How long a window that has started is watched for anything the extension adds. */
const SETTLE_MILLISECONDS = 10_000;

/** The part of the manifest the rows read. */
interface Contributions {
  commands?: Array<{command: string}>;
  viewsContainers?: Record<string, Array<{title: string}>>;
  views?: Record<string, Array<{name: string}>>;
}

/** The extension's `contributes`, with each `%key%` title and name in it as the strings file gives it. */
function contributions(): Contributions {
  const strings = packageFile('package.nls.json') as Record<string, string>;
  const text = packageText('package.json').replace(
    /"%([^%"]+)%"/gu,
    (whole, key: string) => JSON.stringify(strings[key] ?? key),
  );
  return (JSON.parse(text) as {contributes: Contributions}).contributes;
}

/** The title of every view container the extension contributes, wherever it is placed. */
function containerTitles(): string[] {
  return Object.values(contributions().viewsContainers ?? {}).flatMap(each =>
    each.map(container => container.title),
  );
}

/** The name of every view the extension contributes, in whichever container. */
function viewNames(): string[] {
  return Object.values(contributions().views ?? {}).flatMap(each =>
    each.map(view => view.name),
  );
}

/** The id of every command the extension's manifest contributes and registers at activation. */
function commandIds(): string[] {
  return (contributions().commands ?? [])
    .map(each => each.command)
    .filter(
      each =>
        !DEFERRED_COMMANDS.includes(each) &&
        !UNREGISTERED_COMMANDS.includes(each),
    );
}

/**
 * Every row the Command Palette of window `name` lists for "Dev Containers": the list shows only the rows in view, so the
 * rows are read as `allQuickPickRows` walks them once the filter has applied.
 */
async function allPaletteRows(name: string): Promise<string[]> {
  await startInWindow(name, 'workbench.action.showCommands');
  await typeInQuickPick(name, '>Dev Containers');
  await waitFor(
    `the palette of window ${name} filtered by Dev Containers`,
    async () =>
      (await quickPickRows(name))[0]?.label.includes('Dev Containers') === true,
    30_000,
  );
  await new Promise(resolve => setTimeout(resolve, 1000));
  const rows = (await allQuickPickRows(name)).map(each => each.label);
  await pressEscape(name);
  return rows;
}

/** What window `name` shows of progress: the status bar's progress item and the progress bar of each toast. */
async function progressShown(name: string): Promise<[string, string[]]> {
  return [
    await statusBarText(name, 'status.progress'),
    (await toastDetails(name))
      .map(each => each.progress)
      .filter(each => each !== 'none'),
  ];
}

describe('what the extension shows at start (card #5783, F-0101)', function () {
  this.timeout(300_000);

  before(() => rememberPage('local'));

  it('F-0101 AC-1 (c-5783-palette-ready): the window with no folder has the 27 Dev Containers rows in its palette, and shows no dialog, no notification and no progress', async () => {
    const notices = await noticesOnceSettled('local');
    const rows = await allPaletteRows('local');
    deepStrictEqual(
      [
        await dialogOf('local'),
        notices,
        await progressShown('local'),
        rows.length,
        NAMED_COMMANDS.filter(each => !rows.includes(each)),
      ],
      [undefined, [], ['', []], PALETTE_ROWS, []],
    );
  });

  it('F-0101 AC-2 (c-5783-plain-folder): a plain folder shows no dialog, no notification, no progress, no view container or view of the extension’s, no container, and every command of its manifest registered at activation', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c-5783-plain-folder',
    );
    mkdirSync(folder, {recursive: true});
    writeFileSync(path.join(folder, 'README.md'), '# A plain folder\n');
    const window = await openFolderWindow(folder);
    try {
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const notices = await noticesOnceSettled(window);
      const titles = containerTitles();
      const names = viewNames();
      const registered = await commandsOf(window, 'remote-containers.');
      deepStrictEqual(
        [
          await dialogOf(window),
          notices,
          await progressShown(window),
          (await activityBarLabels(window)).filter(label =>
            titles.some(each => label.includes(each)),
          ),
          (await remoteExplorerSections(window)).filter(each =>
            names.includes(each),
          ),
          await docker(
            'ps',
            '--all',
            '--quiet',
            '--filter',
            `label=devcontainer.local_folder=${folder}`,
          ),
          commandIds().filter(each => !registered.includes(each)),
        ],
        [undefined, [], ['', []], [], [], '', []],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
