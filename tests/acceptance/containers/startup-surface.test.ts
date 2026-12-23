/**
 * @fileoverview What the extension shows at start (F-0101 AC-1, AC-2, card #5783): its commands are in the palette of
 * a window with no folder, and a plain folder shows nothing of the extension's.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {docker} from '../windows/attach-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  activityBarLabels,
  allQuickPickRows,
  dialogOf,
  notifications,
  pressEscape,
  quickPickRows,
  rememberPage,
  typeInQuickPick,
} from '../windows/renderer.ts';

/** The commands the palette lists for the text "Dev Containers", named by the criterion. */
const NAMED_COMMANDS = [
  'Dev Containers: Get Started with Dev Containers',
  'Dev Containers: Help',
  'Dev Containers: Settings',
  'Remote Explorer: Focus on Dev Containers View',
];

/** The activity bar of a window the editor opens on a plain folder: the editor's own items and the Remote Explorer, none of the extension's. */
const ACTIVITY_BAR = [
  'Explorer (Ctrl+Shift+E)',
  'Search (Ctrl+Shift+F)',
  'Source Control (Ctrl+Shift+G)',
  'Run and Debug (Ctrl+Shift+D)',
  'Remote Explorer',
  'Extensions (Ctrl+Shift+X)',
  'Accounts',
  'Manage',
];

/** How many rows the palette lists for "Dev Containers" at start. */
const PALETTE_ROWS = 27;

/** How long a window that has started is watched for anything the extension adds. */
const SETTLE_MILLISECONDS = 10_000;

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

describe('what the extension shows at start (card #5783, F-0101)', function () {
  this.timeout(300_000);

  before(() => rememberPage('local'));

  it('F-0101 AC-1 (c-5783-palette-ready): the window with no folder has the 27 Dev Containers rows in its palette and no dialog or notification of the extension', async () => {
    const rows = await allPaletteRows('local');
    deepStrictEqual(
      [
        await dialogOf('local'),
        (await notifications('local')).filter(each =>
          each.includes('Container'),
        ),
        rows.length,
        NAMED_COMMANDS.filter(each => !rows.includes(each)),
      ],
      [undefined, [], PALETTE_ROWS, []],
    );
  });

  it('F-0101 AC-2 (c-5783-plain-folder): a plain folder shows no dialog, no notification about containers, an activity bar of the editor’s own items only, no container, and every Dev Containers row of the window with no folder still in the palette', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c-5783-plain-folder',
    );
    mkdirSync(folder, {recursive: true});
    writeFileSync(path.join(folder, 'README.md'), '# A plain folder\n');
    const localRows = await allPaletteRows('local');
    const window = await openFolderWindow(folder);
    try {
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const folderRows = await allPaletteRows(window);
      deepStrictEqual(
        [
          await dialogOf(window),
          (await notifications(window)).filter(each =>
            each.includes('Container'),
          ),
          await activityBarLabels(window),
          await docker(
            'ps',
            '--all',
            '--quiet',
            '--filter',
            `label=devcontainer.local_folder=${folder}`,
          ),
          localRows.filter(each => !folderRows.includes(each)),
        ],
        [undefined, [], ACTIVITY_BAR, '', []],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
