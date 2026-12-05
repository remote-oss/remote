/**
 * @fileoverview The F-2203 rows of card coverage-119 that the live windows play: the Help row's hand-over to the
 * documentation page (AC-15), the Connect picker's last row and the file pick it hands over to (AC-17), the failure
 * dialog's More Actions hand-over to the same file pick (AC-18), the file pick in a window connected to the run's
 * host (AC-20), a host added and saved in the file the command opens (AC-26), and the file pick's typed filter
 * (AC-29).
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  connectedTo,
  openAddress,
  HOME as HOST_HOME,
} from '../windows/explorer-folders.ts';
import {
  closePick,
  pickShown,
  sshFile,
  sshFolder,
  systemHosts,
  viewWindow,
} from '../windows/explorer-home.ts';
import {listing} from '../windows/explorer-rows.ts';
import {
  activeEditorOf,
  activeEditorTextOf,
  closeWindow,
  harnessBlock,
  inWindow,
  isOpen,
  nextEmptyWindow,
  onHost,
  readUserSettings,
  restoreUserSettings,
  startInWindow,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  allQuickPickRows,
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  editorTabs,
  notifications,
  pressEscape,
  pressEnter,
  quickPickFacts,
  rememberPage,
  settingsTabs,
  typeInInputBox,
  waitForDialog,
} from '../windows/renderer.ts';

/** The three questions the rows play in: the Connect picker's, the file pick's, and the More Actions pick's. */
const HOST_QUESTION = 'Select configured SSH host or enter user@host';
const PICKER_QUESTION = 'Select SSH configuration file to update';
const ACTIONS_QUESTION = 'Pick an action to help resolve the problem.';

/** The file pick's rows: the system file, and the two rows that stay listed whatever is typed. */
const SYSTEM_FILE = '/etc/ssh/ssh_config';
const SETTINGS_ITEM = 'Settings | specify a custom configuration file';
const HELP_ITEM = 'Help | about SSH configuration files';

/** The Connect picker's last row, and the marker its typed row carries in front of its text. */
const CONFIGURE_ROW = 'Configure SSH Hosts...';
const TYPED_MARKER = '➤';

/** What a row sets up: the settings it puts back, the user file's path, and the window it plays in. */
interface RowSetup {
  saved: string | undefined;
  userFile: string;
  window: string;
}

/** Clears the config file setting and the `.ssh` folder, and opens a window that shows the Remote Explorer. */
async function openRowWindow(name: string): Promise<RowSetup> {
  const saved = readUserSettings();
  const userFile = path.join(sshFolder(), 'config');
  rmSync(sshFolder(), {recursive: true, force: true});
  await userSettings({'remote.SSH.configFile': ''});
  const window = await viewWindow(name);
  return {saved, userFile, window};
}

/** Closes the row's window and puts the machine back as the row found it. */
async function closeRow(setup: RowSetup): Promise<void> {
  await closeWindow(setup.window);
  restoreUserSettings(setup.saved);
  rmSync(sshFolder(), {recursive: true, force: true});
}

/** Waits until the Connect picker of window `name` asks its question. */
async function waitForConnectPick(name: string): Promise<void> {
  await waitFor(
    `the Connect picker of window ${name}`,
    async () => (await quickPickFacts(name))?.placeholder === HOST_QUESTION,
    30_000,
  );
}

/** Waits until the file pick of window `name` asks its question. */
async function waitForFilePick(name: string): Promise<void> {
  await waitFor(
    `the file pick of window ${name}`,
    async () => (await quickPickFacts(name))?.placeholder === PICKER_QUESTION,
    30_000,
  );
}

/** Waits until window `name` shows the config file's tab. */
async function waitForConfigTab(name: string): Promise<void> {
  await waitFor(
    `window ${name} to open the config file`,
    async () => (await editorTabs(name)).some(each => each.label === 'config'),
    30_000,
  );
}

/** Waits `milliseconds` watching window `name` for a dialog to show, and fails naming the one that shows. */
async function noDialogWithin(
  name: string,
  milliseconds: number,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const shown = await dialogOf(name);
    if (shown !== undefined) {
      throw new Error(
        `window ${name} shows the dialog ${JSON.stringify(shown.message)} again`,
      );
    }
    if (Date.now() >= deadline) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
}

describe('The SSH configuration file pick and its hand-overs (card coverage-119, F-2203)', function () {
  this.timeout(300_000);

  it('F-2203 AC-15 (c119-help): picking Help opens the documentation page about SSH configuration files, and no Microsoft address', async () => {
    const setup = await openRowWindow('c119-help');
    try {
      await startInWindow(setup.window, 'opensshremotes.openConfigFile');
      await waitForFilePick(setup.window);
      await chooseQuickPickRow(setup.window, 'Help');
      const dialog = await waitForDialog(setup.window, 60_000);
      const toasts = await notifications(setup.window);
      await answerDialog(setup.window, 'Cancel');
      deepStrictEqual(
        [dialog.message, dialog.details, existsSync(setup.userFile), toasts],
        [
          'Do you want VSCodium - Insiders to open the external website?',
          'https://github.com/remote-oss/remote/blob/main/docs/remote-ssh/ssh-config.md',
          false,
          [],
        ],
      );
    } finally {
      await closeRow(setup);
    }
  });

  it('F-2203 AC-17 (c119-configure-row): the Connect picker ends with Configure SSH Hosts... without icon or description and it stays listed whatever is typed, and picking it opens the file pick without a Back button, whose Escape does not return to the Connect picker', async () => {
    const setup = await openRowWindow('c119-configure-row');
    try {
      await startInWindow(setup.window, 'opensshremotes.openEmptyWindow');
      await waitForConnectPick(setup.window);
      const last = (await allQuickPickRows(setup.window)).at(-1);
      await typeInInputBox(setup.window, 'zzz');
      await waitFor(
        `the typed row of window ${setup.window} beside the last row`,
        async () => {
          const rows = await allQuickPickRows(setup.window);
          return (
            rows.some(each => each.label === `${TYPED_MARKER} zzz`) &&
            rows.at(-1)?.label === CONFIGURE_ROW
          );
        },
        30_000,
      );
      await chooseQuickPickRow(setup.window, CONFIGURE_ROW);
      await waitForFilePick(setup.window);
      const shown = await pickShown(setup.window);
      const facts = await quickPickFacts(setup.window);
      deepStrictEqual(
        [
          last?.label,
          last?.icons,
          last?.description,
          shown.rows,
          facts?.titleButtons.filter(each => each.startsWith('Back')),
        ],
        [
          CONFIGURE_ROW,
          [],
          '',
          [setup.userFile, SYSTEM_FILE, SETTINGS_ITEM, HELP_ITEM],
          [],
        ],
      );
      await pressEscape(setup.window);
      await waitFor(
        'no picker in the window: Escape at the file pick does not return to the Connect picker',
        async () => (await quickPickFacts(setup.window)) === undefined,
        10_000,
      );
    } finally {
      await closeRow(setup);
    }
  });

  it('F-2203 AC-18 (c119-more-actions): the failure dialog of a typed host has More Actions... as its last button, its pick has Open SSH Configuration File as its fourth row, and the file it picks opens in the window without the failure dialog showing again', async () => {
    // The failing window is folder-less, as the local window is, and its title is the local window's while it
    // resolves: the local window's page is remembered first, so the new window's page is told apart from it.
    await rememberPage('local');
    const setup = await openRowWindow('c119-more-actions');
    let failing: string | undefined;
    try {
      await startInWindow(setup.window, 'opensshremotes.openEmptyWindow');
      await waitForConnectPick(setup.window);
      await typeInInputBox(setup.window, 'nowhere');
      await waitFor(
        `the typed row of window ${setup.window}`,
        async () =>
          (await allQuickPickRows(setup.window)).some(
            each => each.label === `${TYPED_MARKER} nowhere`,
          ),
        30_000,
      );
      failing = await nextEmptyWindow(() =>
        chooseQuickPickRow(setup.window, `${TYPED_MARKER} nowhere`),
      );
      const broken = failing;
      await waitForDialog(broken, 180_000);
      await answerDialog(broken, 'More Actions...');
      await waitFor(
        `the More Actions pick of window ${broken}`,
        async () =>
          (await quickPickFacts(broken))?.placeholder === ACTIONS_QUESTION,
        30_000,
      );
      const items = (await allQuickPickRows(broken)).map(each => each.label);
      await chooseQuickPickRow(broken, 'Open SSH Configuration File');
      await waitForFilePick(broken);
      const shown = await pickShown(broken);
      deepStrictEqual(
        [items, shown.rows],
        [
          [
            'Reload Window',
            'Open Recent...',
            'Open Documentation',
            'Open SSH Configuration File',
            'Open Settings',
          ],
          [setup.userFile, SYSTEM_FILE, SETTINGS_ITEM, HELP_ITEM],
        ],
      );
      await chooseQuickPickRow(broken, setup.userFile);
      await waitForConfigTab(broken);
      await noDialogWithin(broken, 20_000);
      await inWindow(broken, 'workbench.action.files.save');
    } finally {
      if (failing !== undefined && isOpen(failing)) {
        await closeWindow(failing);
      }
      await closeRow(setup);
    }
  });

  it("F-2203 AC-20 (c119-client-paths): in a window connected to the run's host the file pick lists the client's paths and the client file it picks opens in that window", async () => {
    const setup = await openRowWindow('c119-client-paths');
    const lines = ['Host existing', ...harnessBlock()];
    const userFile = sshFile('config', lines);
    const sshWindow = 'c119-client-paths-window';
    let opened = false;
    try {
      // The window connects through the run's config file, which defines the host: OpenSSH reads the machine's
      // home for its default config, not the run's. The setting clears again before the command, so the pick
      // lists the client's own files.
      await userSettings({
        'remote.SSH.configFile': variable('HARNESS_SSH_CONFIG'),
      });
      await onHost('mkdir', '-p', `${HOST_HOME}/c119-client-paths-window`);
      await openAddress(
        `vscode-remote://ssh-remote+harness${HOST_HOME}/c119-client-paths-window`,
        sshWindow,
      );
      await connectedTo(sshWindow, 'harness');
      opened = true;
      await userSettings({'remote.SSH.configFile': ''});
      await startInWindow(sshWindow, 'opensshremotes.openConfigFile');
      await waitForFilePick(sshWindow);
      const shown = await pickShown(sshWindow);
      await chooseQuickPickRow(sshWindow, userFile);
      await waitForConfigTab(sshWindow);
      deepStrictEqual(
        [
          shown.rows,
          await activeEditorOf(sshWindow),
          await activeEditorTextOf(sshWindow),
        ],
        [
          [userFile, SYSTEM_FILE, SETTINGS_ITEM, HELP_ITEM],
          userFile,
          `${lines.join('\n')}\n`,
        ],
      );
    } finally {
      if (opened && isOpen(sshWindow)) {
        await closeWindow(sshWindow);
      }
      await closeRow(setup);
    }
  });

  it('F-2203 AC-26 (c119-new-host): a host added and saved in the file the command opens shows in the Remotes view and in the Connect picker without a Refresh', async () => {
    const setup = await openRowWindow('c119-new-host');
    try {
      await startInWindow(setup.window, 'opensshremotes.openConfigFile');
      await waitForFilePick(setup.window);
      await chooseQuickPickRow(setup.window, setup.userFile);
      await waitForConfigTab(setup.window);
      await inWindow(setup.window, 'type', {text: 'c119new'});
      await inWindow(setup.window, 'workbench.action.files.save');
      const listed = await listing(setup.window, [
        'c119new',
        ...systemHosts(),
      ]).then(
        () => true,
        () => false,
      );
      await startInWindow(setup.window, 'opensshremotes.openEmptyWindow');
      await waitForConnectPick(setup.window);
      const rows = await allQuickPickRows(setup.window);
      deepStrictEqual(
        [listed, rows.some(each => each.label === 'c119new')],
        [true, true],
        `the Connect picker lists ${rows.map(each => each.label).join(', ')}`,
      );
      await closePick(setup.window);
    } finally {
      await closeRow(setup);
    }
  });

  it('F-2203 AC-29 (c119-type-filter): typed text filters only the file rows, Settings and Help stay listed, and Enter on the focused Settings row opens the Settings editor and creates no file or folder', async () => {
    const setup = await openRowWindow('c119-type-filter');
    try {
      await startInWindow(setup.window, 'opensshremotes.openConfigFile');
      await waitForFilePick(setup.window);
      const before = (await pickShown(setup.window)).rows;
      await typeInInputBox(setup.window, 'ssh_config');
      await waitFor(
        `the system file and the two rows that stay in window ${setup.window}`,
        async () =>
          JSON.stringify(
            (await allQuickPickRows(setup.window)).map(each => each.label),
          ) === JSON.stringify([SYSTEM_FILE, 'Settings', 'Help']),
        30_000,
      );
      await typeInInputBox(setup.window, 'zzz');
      await waitFor(
        `only the two rows that stay in window ${setup.window}, the first focused`,
        async () => {
          const rows = await allQuickPickRows(setup.window);
          return (
            rows.length === 2 &&
            rows[0]?.label === 'Settings' &&
            rows[1]?.label === 'Help' &&
            rows.findIndex(each => each.focused) === 0
          );
        },
        30_000,
      );
      await pressEnter(setup.window);
      await waitFor(
        `the Settings editor of window ${setup.window}`,
        async () =>
          (await settingsTabs(setup.window)).some(
            each => each.label === 'User',
          ),
        30_000,
      );
      await waitFor(
        `the pick of window ${setup.window} to close`,
        async () => (await quickPickFacts(setup.window)) === undefined,
        30_000,
      );
      const facts = await quickPickFacts(setup.window);
      deepStrictEqual(
        [
          before,
          facts === undefined,
          existsSync(setup.userFile),
          existsSync(path.dirname(setup.userFile)),
        ],
        [
          [setup.userFile, SYSTEM_FILE, SETTINGS_ITEM, HELP_ITEM],
          true,
          false,
          false,
        ],
      );
    } finally {
      await closeRow(setup);
    }
  });
});
