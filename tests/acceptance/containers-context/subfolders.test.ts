/**
 * @fileoverview F-0901 AC-59 and BR-2 (card #3894): the folder rows of a bind-mount dev container after sub-folders
 * were opened in it, read from the connected window, after a reload and from a local one.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isOpen,
  reloadWindow,
  reopenInContainer,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {rowsWhen, VIEW, viewed} from '../windows/dev-containers-view.ts';
import {
  expandedRow,
  type RowDetails,
  type RowPosition,
  rowContextMenu,
  rowInlineActions,
  rowMenuAction,
  rowTooltip,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** The name of the folder the container is for. */
const FOLDER = 'c3894-view';

/** The container row and the original folder's row share the folder's name, so a row is told by its place. */
const ROWS: ReadonlyArray<readonly [string, RowPosition | undefined]> = [
  [FOLDER, {index: 0, count: 2}],
  [FOLDER, {index: 1, count: 2}],
  ['sub2', undefined],
  ['sub', undefined],
];

const OPEN_ACTIONS = [
  'Open in Container in Current Window',
  'Open in Container in New Window',
];
const SUB_ACTIONS = [...OPEN_ACTIONS, 'Remove Recent Folder'];

/** The tooltip of a row, read again when the first hover drew none. */
async function tooltipOf(
  name: string,
  label: string,
  position: RowPosition | undefined,
): Promise<string> {
  let text = '';
  for (let attempt = 0; attempt < 3 && text === ''; attempt += 1) {
    text = await rowTooltip(name, VIEW, label, position);
  }
  return text;
}

/** What window `name` shows of the container's row and its folder rows: the rows, then the inline actions, menu and tooltip of each. */
async function readFrom(name: string): Promise<unknown[]> {
  const rows: RowDetails[] = await rowsWhen(name, shown =>
    ['sub', 'sub2'].every(label => shown.some(each => each.label === label)),
  );
  const details: unknown[] = [];
  for (const [label, position] of ROWS) {
    details.push([
      label,
      await rowInlineActions(name, VIEW, label, position),
      (await rowContextMenu(name, VIEW, label, position)).filter(
        item => item !== '',
      ),
      (await tooltipOf(name, label, position)).replace(/ \d+ \w+ ago$/, ''),
    ]);
  }
  return [
    rows
      .filter(each => [FOLDER, 'sub', 'sub2'].includes(each.label))
      .map(each => [each.label, each.description, each.icon]),
    details,
  ];
}

describe('the sub-folders of a bind-mount dev container in the view (card #3894)', function () {
  this.timeout(900_000);

  it('F-0901 AC-59 (c3894-view): after sub and sub2 are opened in the container, its row has the original folder, sub2 and sub as children, in the connected window and from a local one', async () => {
    const folder = devContainerFolder(FOLDER, {name: 'Sub'});
    for (const folderName of ['sub', 'sub2']) {
      mkdirSync(path.join(folder, folderName), {recursive: true});
    }
    const window = await openFolderWindow(folder);
    let current = window;
    try {
      await reopenInContainer(window);
      const [containerId = ''] = await devContainersOf(folder);
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '-f',
        '{{.Name}}',
        containerId,
      ]);
      const container = stdout.trim().replace(/^\//, '');
      // The window is named for its folder, so each folder opened here is a new name for the same window.
      for (const nested of ['sub', 'sub2']) {
        await inWindow(
          current,
          'acceptance.agent.openHere',
          `/workspaces/${FOLDER}/${nested}`,
        );
        await waitFor(
          `window ${nested} to open`,
          () => Promise.resolve(isOpen(nested)),
          120_000,
        );
        await connectedToContainer(nested);
        current = nested;
      }
      await inWindow(current, 'workbench.view.remote');
      const connected = await readFrom(current);
      await reloadWindow(current);
      await connectedToContainer(current);
      await inWindow(current, 'workbench.view.remote');
      const reloaded = await readFrom(current);
      await closeWindow(current);
      await viewed(FOLDER);
      await rowsWhen('local', shown =>
        shown.some(
          each => each.description === container && each.icon === 'vm',
        ),
      );
      await expandedRow('local', VIEW, FOLDER);
      const local = await readFrom('local');
      const connectedRows = [
        [
          [FOLDER, container, 'vm-active.svg'],
          [FOLDER, `/workspaces/${FOLDER}`, 'folder.svg'],
          ['sub2', `/workspaces/${FOLDER}/sub2`, 'folder-active.svg'],
          ['sub', `/workspaces/${FOLDER}/sub`, 'folder.svg'],
        ],
        [
          [
            FOLDER,
            [],
            [
              'Show Details',
              'Inspect',
              'Show Container Log',
              'Reopen Folder Locally',
              'Rebuild Container',
            ],
            `${FOLDER} (${container}) Connected`,
          ],
          [FOLDER, OPEN_ACTIONS, OPEN_ACTIONS, FOLDER],
          ['sub2', [], ['Close Workspace'], 'Active Folder sub2'],
          ['sub', SUB_ACTIONS, SUB_ACTIONS, 'sub'],
        ],
      ];
      deepStrictEqual(
        [connected, reloaded, local],
        [
          connectedRows,
          connectedRows,
          [
            [
              [FOLDER, container, 'vm'],
              [FOLDER, `/workspaces/${FOLDER}`, 'folder.svg'],
              ['sub2', `/workspaces/${FOLDER}/sub2`, 'folder.svg'],
              ['sub', `/workspaces/${FOLDER}/sub`, 'folder.svg'],
            ],
            [
              [
                FOLDER,
                ['Remove Container'],
                [
                  'Start Container',
                  'Show Details',
                  'Inspect',
                  'Show Container Log',
                  'Remove Container',
                ],
                `${FOLDER} (${container}) Exited`,
              ],
              [FOLDER, OPEN_ACTIONS, OPEN_ACTIONS, FOLDER],
              ['sub2', SUB_ACTIONS, SUB_ACTIONS, 'sub2'],
              ['sub', SUB_ACTIONS, SUB_ACTIONS, 'sub'],
            ],
          ],
        ],
      );
    } finally {
      await closeWindow(current).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-17 (c3894-open): Open in Container in New Window on the sub-folder row of a local window opens that folder in the same container', async () => {
    const folder = devContainerFolder('c3894-open', {name: 'Open'});
    mkdirSync(path.join(folder, 'inner'), {recursive: true});
    const window = await openFolderWindow(folder);
    let current = window;
    try {
      await reopenInContainer(window);
      const [containerId = ''] = await devContainersOf(folder);
      await inWindow(
        current,
        'acceptance.agent.openHere',
        '/workspaces/c3894-open/inner',
      );
      await waitFor(
        'window inner to open',
        () => Promise.resolve(isOpen('inner')),
        120_000,
      );
      await connectedToContainer('inner');
      current = 'inner';
      await closeWindow(current);
      await viewed('c3894-open');
      await expandedRow('local', VIEW, 'c3894-open');
      await rowsWhen('local', shown =>
        shown.some(each => each.label === 'inner'),
      );
      await rowMenuAction(
        'local',
        VIEW,
        'inner',
        'Open in Container in New Window',
      );
      await waitFor(
        'window inner to open again',
        () => Promise.resolve(isOpen('inner')),
        120_000,
      );
      await connectedToContainer('inner');
      current = 'inner';
      deepStrictEqual(
        [
          (await devContainersOf(folder)).join(),
          // A folder of a remote window is its whole address; the container's path ends it.
          (await windowState('inner')).folders.map(address =>
            address.slice(address.indexOf('/workspaces')),
          ),
        ],
        [containerId, ['/workspaces/c3894-open/inner']],
      );
    } finally {
      await closeWindow(current).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0902 AC-23 (c3848-own-single): the row of the container a window of one folder is connected to offers no Stop Container and no Remove Container in the own menu of that window', async () => {
    const folder = devContainerFolder('c3848-own', {name: 'Own'});
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      await inWindow(window, 'workbench.view.remote');
      await rowsWhen(window, shown =>
        shown.some(each => each.label === 'c3848-own'),
      );
      const own = await rowContextMenu(window, VIEW, 'c3848-own');
      deepStrictEqual(
        [own.includes('Stop Container'), own.includes('Remove Container')],
        [false, false],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
