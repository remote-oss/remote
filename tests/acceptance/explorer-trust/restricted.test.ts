/**
 * @fileoverview The explorer in a folder in Restricted Mode (card coverage-25c, part b): the launch turns workspace trust
 * on, so a new folder window starts untrusted.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  nothingFails,
  rowsOf,
  rowsSettled,
  VIEW,
} from '../windows/explorer-rows.ts';
import {
  appearsAfter,
  connectedTo,
  folderRowsOf,
  foldersSettled,
  closeIfOpen,
  HOME,
  ownPathsOf,
  pathsOf,
  showRemoteView,
  viewWindow,
  visit,
} from '../windows/explorer-folders.ts';
import {
  closeWindow,
  hostAliases,
  inWindow,
  isTrusted,
  nextEmptyWindow,
  trustSettled,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {activations} from '../windows/folder-windows.ts';
import {
  clickButton,
  extensionsViewSections,
  extensionStatusShown,
  hoverRow,
  rememberPage,
  rowAction,
  rowContextMenu,
  rowMenuAction,
  shownRowActionTitles,
  titleAction,
} from '../windows/renderer.ts';

/** The inline actions of a folder row in a trusted local folder window, which every other window's must equal. */
const FOLDER_ACTIONS = [
  'Connect in Current Window...',
  'Connect in New Window...',
];

/** The context menu of a folder row in a trusted local folder window: the actions, then the removal. */
const FOLDER_MENU = [...FOLDER_ACTIONS, 'Remove from Recent List'];

/** The display name of the explorer in the Extensions view. */
const EXPLORER_NAME = 'Remote Explorer';

describe('the explorer in Restricted Mode (card coverage-25c, part b)', function () {
  this.timeout(180_000);

  it('F-5901 AC-10 (restricted): in an untrusted folder the view shows the SSH group and its hosts as in a trusted one, and Refresh works', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'restricted-view');
    mkdirSync(folder, {recursive: true});
    const name = await openFolderWindow(folder);
    try {
      const trusted = await isTrusted(name);
      await inWindow(name, 'workbench.view.remote');
      await rowsSettled(name, rowsOf(hostAliases(), undefined));
      await titleAction(name, VIEW, 'Refresh');
      await rowsSettled(name, rowsOf(hostAliases(), undefined));
      await nothingFails(name);
      deepStrictEqual(trusted, false);
    } finally {
      await closeWindow(name);
    }
  });
  it('F-5001 AC-9 (workspace-unsupported): in an untrusted folder core’s @workspaceUnsupported list does not hold the explorer, and its Extensions-view entry carries no Restricted-Mode marker', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'restricted-list');
    mkdirSync(folder, {recursive: true});
    const name = await openFolderWindow(folder);
    try {
      const trusted = await isTrusted(name);
      await inWindow(name, 'workbench.view.extensions');
      await inWindow(
        name,
        'workbench.extensions.action.clearExtensionsSearchResults',
      );
      await waitFor(
        'the Extensions view to list the explorer',
        async () =>
          (await extensionsViewSections(name)).some(section =>
            section.entries.includes(EXPLORER_NAME),
          ),
        30_000,
      );
      const marker = await extensionStatusShown(name, EXPLORER_NAME);
      // The command the Workspace Trust editor's extensions link runs.
      await inWindow(
        name,
        'workbench.extensions.action.listWorkspaceUnsupportedExtensions',
      );
      await waitFor(
        'the @workspaceUnsupported list',
        async () =>
          (await extensionsViewSections(name)).some(
            section =>
              section.title === 'Disabled in Restricted Mode' &&
              section.entries.length > 0,
          ),
        30_000,
      );
      const listed = (await extensionsViewSections(name)).flatMap(
        section => section.entries,
      );
      deepStrictEqual(
        [trusted, marker, listed.includes(EXPLORER_NAME), listed.length > 0],
        [false, false, false, true],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-2503 AC-24 (restricted): in a window in Restricted Mode the recent folders are opened, listed, removed and connected to as in a trusted one', async function () {
    this.timeout(900_000);
    const first = `${HOME}/c102-rm1`;
    const second = `${HOME}/c102-rm2`;
    let window = '';
    try {
      await visit('harness', 'c102-rm1');
      await visit('harness', 'c102-rm2');
      window = await viewWindow('c102-restricted');
      const trusted = await isTrusted(window);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c102-rm`,
      );
      await rowMenuAction(window, VIEW, 'c102-rm2', 'Remove from Recent List');
      await foldersSettled(window, 'harness', [first], `${HOME}/c102-rm`);
      const before = activations('c102-rm1');
      await rowAction(window, VIEW, 'c102-rm1', 'Connect in New Window...');
      await appearsAfter('c102-rm1', before);
      await connectedTo('c102-rm1', 'harness');
      await waitFor(
        'the entry to be first',
        async () => (await pathsOf('harness'))[0] === first,
        30_000,
      );
      await closeIfOpen('c102-rm1');
      deepStrictEqual(
        [trusted, await ownPathsOf('harness', `${HOME}/c102-rm`)],
        [false, [first]],
      );
    } finally {
      await closeIfOpen('c102-rm1');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-31 (c122-kinds): an empty local window, an empty SSH window, a folder trusted from core’s trust editor and a folder in Restricted Mode show the same folder rows and actions as a trusted local folder window', async function () {
    this.timeout(900_000);
    const scope = `${HOME}/c122-kinds-`;
    const older = `${scope}a`;
    const newer = `${scope}b`;
    const opened: string[] = [];
    /** The folder rows of the host and the inline actions and menu of the newer folder's row in window `name`. */
    async function rowsAndActions(
      name: string,
    ): Promise<[string[], string[], string[]]> {
      await showRemoteView(name);
      await titleAction(name, VIEW, 'Refresh');
      await foldersSettled(name, 'harness', [newer, older], scope);
      const rows = (await folderRowsOf(name, 'harness'))
        .map(entry => entry.description)
        .filter(description => description.startsWith(scope));
      await hoverRow(name, VIEW, 'c122-kinds-b');
      return [
        rows,
        await shownRowActionTitles(name, VIEW, 'c122-kinds-b'),
        await rowContextMenu(name, VIEW, 'c122-kinds-b'),
      ];
    }
    try {
      await visit('harness', 'c122-kinds-a');
      await visit('harness', 'c122-kinds-b');
      const restricted = await viewWindow('c122-kinds-restricted');
      opened.push(restricted);
      const restrictedTrust = await isTrusted(restricted);
      const restrictedRead = await rowsAndActions(restricted);
      const trusted = await viewWindow('c122-kinds-trusted');
      opened.push(trusted);
      await inWindow(trusted, 'workbench.trust.manage');
      await waitFor(
        'the trust editor’s Trust button',
        () =>
          clickButton(trusted, 'Trust').then(
            () => true,
            () => false,
          ),
        30_000,
      );
      const trustedTrust = await trustSettled(trusted, true);
      // The trust editor is the window's active editor until it is closed, and with it open the view's row shows no
      // inline actions to a hover.
      await inWindow(trusted, 'workbench.action.closeAllEditors');
      const trustedRead = await rowsAndActions(trusted);
      // Each new window is folder-less, so its page is titled like the launch's own whenever that is folder-less too;
      // remembering the launch's page leaves each new window's page the one left among the titles it matches.
      await rememberPage('local');
      const emptyLocal = await nextEmptyWindow(() =>
        inWindow('local', 'acceptance.agent.openWindow', 'vscode-remote://'),
      );
      opened.push(emptyLocal);
      const localRead = await rowsAndActions(emptyLocal);
      const emptySsh = await nextEmptyWindow(() =>
        inWindow(
          'local',
          'acceptance.agent.openWindow',
          'vscode-remote://ssh-remote+harness',
        ),
      );
      opened.push(emptySsh);
      await waitFor(
        `window ${emptySsh} to resolve harness`,
        async () =>
          (await windowState(emptySsh)).remoteAuthority ===
          'ssh-remote+harness',
        120_000,
      );
      const sshRead = await rowsAndActions(emptySsh);
      deepStrictEqual(
        {
          trust: [restrictedTrust, trustedTrust],
          rows: [restrictedRead[0], trustedRead[0], localRead[0], sshRead[0]],
          authorities: [
            (await windowState(emptyLocal)).remoteAuthority,
            (await windowState(emptySsh)).remoteAuthority,
          ],
          actions: [
            restrictedRead[1],
            trustedRead[1],
            localRead[1],
            sshRead[1],
          ],
          menus: [restrictedRead[2], trustedRead[2], localRead[2], sshRead[2]],
        },
        {
          trust: [false, true],
          rows: [
            [newer, older],
            [newer, older],
            [newer, older],
            [newer, older],
          ],
          authorities: [null, 'ssh-remote+harness'],
          actions: [
            FOLDER_ACTIONS,
            FOLDER_ACTIONS,
            FOLDER_ACTIONS,
            FOLDER_ACTIONS,
          ],
          menus: [FOLDER_MENU, FOLDER_MENU, FOLDER_MENU, FOLDER_MENU],
        },
      );
    } finally {
      for (const name of opened) {
        await closeIfOpen(name);
      }
    }
  });
});
