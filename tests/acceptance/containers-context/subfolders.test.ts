/**
 * @fileoverview F-0901 AC-59 and BR-2 (card #3894): the folder rows of a bind-mount dev container after sub-folders
 * were opened in it, read from the connected window and from a local one.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  reloadWindow,
  inWindow,
  isOpen,
  waitFor,
  connectedToContainer,
  reopenInContainer,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {rowsWhen, VIEW, viewed} from '../windows/dev-containers-view.ts';
import {
  type RowPosition,
  rowContextMenu,
  rowInlineActions,
  rowTooltip,
} from '../windows/renderer.ts';

/** The name of the folder the container is for. */
const FOLDER = 'c3894-view';

/** The container row and the original folder's row share the folder's name, so a row is told by its place. */
const ROWS: ReadonlyArray<readonly [string, RowPosition | undefined]> = [
  [FOLDER, {index: 0, count: 2}],
  [FOLDER, {index: 1, count: 2}],
  ['sub2', undefined],
  ['sub', undefined],
];

/** What window `name` shows of the container's row and its folder rows: the inline actions, menu and tooltip of each. */
async function readFrom(name: string): Promise<unknown[]> {
  const shown: unknown[] = [];
  for (const [label, position] of ROWS) {
    shown.push([
      label,
      await rowInlineActions(name, VIEW, label, position),
      (await rowContextMenu(name, VIEW, label, position)).filter(
        item => item !== '',
      ),
      await rowTooltip(name, VIEW, label, position),
    ]);
  }
  return shown;
}

describe('the sub-folders of a bind-mount dev container in the view (card #3894)', function () {
  this.timeout(900_000);

  it('F-0901 AC-59 (c3894-view): after sub and sub2 are opened in the container, its row has the original folder, sub2 and sub as children, in the connected window and from a local one', async () => {
    const folder = devContainerFolder(FOLDER, {name: 'Sub'});
    for (const sub of ['sub', 'sub2']) {
      mkdirSync(path.join(folder, sub), {recursive: true});
    }
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      // The window is named for its folder, so each folder opened here is a new name for the same window.
      let current = window;
      for (const sub of ['sub', 'sub2']) {
        await inWindow(
          current,
          'acceptance.agent.openHere',
          `/workspaces/${FOLDER}/${sub}`,
        );
        await waitFor(
          `window ${sub} to open`,
          () => Promise.resolve(isOpen(sub)),
          120_000,
        );
        await connectedToContainer(sub);
        current = sub;
      }
      await inWindow(current, 'workbench.view.remote');
      async function readWhen(name: string): Promise<unknown[]> {
        const rows = await rowsWhen(name, shown =>
          ['sub', 'sub2'].every(label =>
            shown.some(each => each.label === label),
          ),
        );
        return [
          rows.map(each => [each.label, each.description, each.icon]),
          await readFrom(name),
        ];
      }
      const connected = await readWhen(current);
      await reloadWindow(current);
      await connectedToContainer(current);
      await inWindow(current, 'workbench.view.remote');
      const reloaded = await readWhen(current);
      await closeWindow(current);
      await viewed(FOLDER);
      const local = await readWhen('local');
      deepStrictEqual([connected, reloaded, local], []);
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
