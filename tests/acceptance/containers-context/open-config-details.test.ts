/**
 * @fileoverview "Open Container Configuration File" in a window connected to a dev container (F-0812, card #4295 part 3):
 * from the Command Palette, the remote indicator, the Details (Containers) view's title bar and its Configuration row,
 * each opens the connection's configuration as a preview tab, and the view's toolbar and the row's menu offer it.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  reopenInContainer,
  startInWindow,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  chooseQuickPickRow,
  detailedQuickPickRows,
  editorTabNames,
  rowContextMenu,
  rowMenuAction,
  titleAction,
  titleActions,
  viewRows,
  waitForQuickPick,
} from '../windows/renderer.ts';
import path from 'node:path';

const COMMAND = 'remote-containers.openDevContainerFile';
const TITLE = 'Open Container Configuration File';
const SHOW_REMOTE_EXPLORER = 'workbench.view.remote';

describe('Open Container Configuration File in a dev-container window (card #4295 part 3, F-0812)', function () {
  this.timeout(900_000);

  it('F-0812 AC-6, AC-23, AC-24, F-0903 AC-2, AC-31, AC-32 (c4295-dev-container): in a window connected to a dev container the Palette, the remote indicator, the Details view’s toolbar and its Configuration row each open the same devcontainer.json as a preview tab; the toolbar is Attach in New Window, Open Container Configuration File, Rebuild Container, Refresh, and the Configuration row’s menu holds that command alone', async () => {
    const folder = devContainerFolder('c4295-dev-container', {name: 'Four'});
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      await inWindow(window, SHOW_REMOTE_EXPLORER);
      const section = path.basename(folder);
      await waitFor(
        `the Details section ${section} to show its rows`,
        async () => ((await viewRows(window, section)) ?? []).length > 0,
        60_000,
      );
      async function opened(): Promise<string[]> {
        await waitFor(
          'the configuration to open as a preview tab',
          async () =>
            (await editorTabNames(window))
              .flat()
              .some(label => label === 'devcontainer.json, preview'),
          60_000,
        );
        const tabs = (await editorTabNames(window))
          .flat()
          .filter(label => label !== '');
        await inWindow(window, 'workbench.action.closeAllEditors');
        return tabs;
      }
      const toolbar = await titleActions(window, section);
      const rowMenu = await rowContextMenu(window, section, 'Configuration');
      await startInWindow(window, COMMAND);
      const fromPalette = await opened();
      await titleAction(window, section, TITLE);
      const fromToolbar = await opened();
      await rowMenuAction(window, section, 'Configuration', TITLE);
      const fromRow = await opened();
      void inWindow(window, 'workbench.action.remote.showMenu').catch(
        () => undefined,
      );
      await waitForQuickPick(window, 30_000);
      const menu = await detailedQuickPickRows(window);
      const first = menu.findIndex(entry => entry.label === TITLE);
      await chooseQuickPickRow(window, TITLE);
      const fromIndicator = await opened();
      deepStrictEqual(
        {
          toolbar,
          rowMenu,
          tabs: [fromPalette, fromToolbar, fromRow, fromIndicator],
          indicator: [first, menu[first]?.focused],
        },
        {
          toolbar: [
            'Attach in New Window',
            TITLE,
            'Rebuild Container',
            'Refresh',
          ],
          rowMenu: [TITLE],
          tabs: Array.from({length: 4}, () => ['devcontainer.json, preview']),
          indicator: [0, true],
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
