import {deepStrictEqual} from 'node:assert';
import {readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  inWindow,
  readUserSettings,
  startInWindow,
  variable,
  waitFor,
  wslInstallText,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {extensionStateOf} from '../windows/global-state.ts';
import {
  activeTerminalTab,
  allQuickPickRows,
  chooseQuickPickItem,
  panelShown,
  panelTerminalsOf,
  pressEscape,
  quickPickFacts,
  quickPickValue,
  terminalFocused,
  notifications,
  titleActions,
  typeInQuickPick,
  unwatchView,
  viewFrames,
  waitForQuickPick,
  watchView,
} from '../windows/renderer.ts';
import {paletteItems} from '../windows/palette.ts';
import {pressTitleUntilPick} from '../windows/title-pick.ts';
import {cleanedUp, runFolder} from './wsl-support.ts';

/** The view whose title carries the button, the button's title and the Store entry's text. */
const TARGETS_VIEW = 'WSL Targets';
const BUTTON = 'Add a Distro';
const STORE = 'Browse Store...';
const TERMINAL = 'WSL';
const ADD_DISTRO_COMMAND = 'remote-wsl.explorer.addDistro';

/** A distribution WSL offers online, by its internal name and its friendly name. */
interface OnlineDistro {
  name: string;
  friendly: string;
}

/**
 * The distributions `wsl.exe --list --online` prints now: its table has a header row of NAME and FRIENDLY NAME, and a
 * row of the two columns, separated by two spaces or more, for each distribution.
 */
function onlineList(): OnlineDistro[] {
  const result = runCommand('wsl.exe', ['--list', '--online']);
  const lines = wslText(`${result.stdout}${result.stderr}`).split('\n');
  const header = lines.findIndex(line =>
    /^NAME\s+FRIENDLY NAME\s*$/.test(line.trim()),
  );
  return lines
    .slice(header + 1)
    .map(line => line.trim())
    .filter(line => line !== '')
    .map(line => {
      const [name = '', friendly = ''] = line.split(/\s{2,}/);
      return {name, friendly};
    });
}

/** The friendly names of `list` in the order of their lower-case forms, compared by code unit. */
function sortedFriendly(list: readonly OnlineDistro[]): string[] {
  return list
    .map(each => each.friendly)
    .sort((left, right) => {
      const first = left.toLowerCase();
      const second = right.toLowerCase();
      if (first < second) {
        return -1;
      }
      return first > second ? 1 : 0;
    });
}

/** Opens the Remote Explorer in window `name` and presses the Add a Distro button; resolves once the picker lists "Browse Store...". */
async function pressAddDistro(name: string): Promise<void> {
  await inWindow(name, 'workbench.view.remote');
  await pressTitleUntilPick(name, TARGETS_VIEW, BUTTON);
  await waitFor(
    'the install picker to list Browse Store...',
    async () =>
      (await allQuickPickRows(name)).some(
        entry => entry.label.trim() === STORE,
      ),
    60_000,
  );
}

/** What the install picker of window `name` shows. */
async function pickerFacts(name: string): Promise<{
  placeholder: string | undefined;
  multiSelect: boolean | undefined;
  filter: string;
  labels: string[];
  firstFocused: boolean | undefined;
  lastIcons: string[] | undefined;
}> {
  const rows = await allQuickPickRows(name);
  const frame = await quickPickFacts(name);
  return {
    placeholder: frame?.placeholder,
    multiSelect: frame?.multiSelect,
    filter: await quickPickValue(name),
    labels: rows.map(entry => entry.label.trim()),
    firstFocused: rows[0]?.focused,
    lastIcons: rows.at(-1)?.icons,
  };
}

/** Leaves window `name`: closes a pick a failed row left open, then the window, and keeps the row's own error. */
async function leave(name: string, bodyFailed: boolean): Promise<void> {
  await cleanedUp(bodyFailed, [
    () => pressEscape(name),
    () => closeWindow(name),
  ]);
}

/**
 * The first online distribution whose friendly name no other friendly name starts with, so that typing it into the
 * picker's filter leaves it first.
 */
function distinctChoice(): OnlineDistro {
  const list = onlineList();
  const found = list.find(
    each =>
      !list.some(
        other => other !== each && other.friendly.startsWith(each.friendly),
      ),
  );
  if (found === undefined) {
    throw new Error('WSL lists no distribution online');
  }
  return found;
}

/** A frame of the watched view as text, without the time it was taken. */
function withoutClock(frame: unknown): string {
  return JSON.stringify(frame, (key, value: unknown) =>
    key === 'at' ? undefined : value,
  );
}

/** The lines of the install record since its first `mark` characters. */
function recordedSince(mark: number): string[] {
  return wslInstallText()
    .slice(mark)
    .split('\n')
    .filter(line => line !== '');
}

/** The WSL terminals window `name` lists, and whether the active one is a WSL terminal with the keyboard in it. */
async function installTerminals(
  name: string,
): Promise<{count: number; active: boolean}> {
  const tabs = await panelTerminalsOf(name);
  const wslTabs = tabs.filter(each => each.startsWith(TERMINAL));
  // A panel with one terminal hides the tab list, so that terminal is the active one.
  const activeTab = tabs.length === 1 ? tabs[0] : await activeTerminalTab(name);
  return {
    count: wslTabs.length,
    active:
      (await panelShown(name)) &&
      (activeTab ?? '').startsWith(TERMINAL) &&
      (await terminalFocused(name)),
  };
}

/**
 * The reading {@link installTerminals} gives once it shows `count` WSL terminals with the last one active, or the last
 * reading after 15 s: the tab and the focus follow the extension's record of the terminal by a moment.
 */
async function settledTerminals(
  name: string,
  count: number,
): Promise<{count: number; active: boolean}> {
  const deadline = Date.now() + 15_000;
  let reading = await installTerminals(name);
  while (
    (reading.count !== count || !reading.active) &&
    Date.now() < deadline
  ) {
    await new Promise(resolve => setTimeout(resolve, 500));
    reading = await installTerminals(name);
  }
  return reading;
}

/** The names and sizes of the files under the extension's global-storage folder. */
function storageListing(): string[] {
  const folder = path.join(
    variable('HARNESS_USER_DATA'),
    'User/globalStorage/remote-oss.remote-wsl',
  );
  try {
    return readdirSync(folder, {recursive: true, encoding: 'utf8'})
      .map(
        entry => `${entry} ${String(statSync(path.join(folder, entry)).size)}`,
      )
      .sort();
  } catch {
    return [];
  }
}

describe('Add a Distro in a Windows window with WSL (card #5666, F-6102)', function () {
  this.timeout(600_000);

  it('F-6102 AC-1 (c5666-title-button): the WSL Targets view title has the Add a Distro button before Refresh, and the palette never lists the command', async () => {
    const name = await openFolderWindow(runFolder('c5666-button'));
    let bodyFailed = false;
    try {
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        'the WSL Targets view title buttons',
        async () => (await titleActions(name, TARGETS_VIEW)).length > 0,
        60_000,
      );
      deepStrictEqual(
        {
          buttons: await titleActions(name, TARGETS_VIEW),
          palette: (await paletteItems(name, 'Add a Distro')).filter(item =>
            item.includes(BUTTON),
          ),
        },
        {buttons: [BUTTON, 'Refresh'], palette: []},
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-2, AC-3, AC-21, AC-24 (c5666-picker): with a distro installed, the button opens a single-select picker with the placeholder, one item per online distribution sorted by friendly name and Browse Store with the globe icon last, the first item focused; a second opening has an empty filter and the same first item focused', async () => {
    const name = await openFolderWindow(runFolder('c5666-picker'));
    let bodyFailed = false;
    try {
      const mark = wslInstallText().length;
      await pressAddDistro(name);
      const first = await pickerFacts(name);
      await typeInQuickPick(name, 'ubu');
      await pressEscape(name);
      await pressAddDistro(name);
      const second = await pickerFacts(name);
      await pressEscape(name);
      const expected = {
        placeholder: 'Select the WSL distro to install',
        multiSelect: false,
        filter: '',
        labels: [...sortedFriendly(onlineList()), STORE],
        firstFocused: true,
        lastIcons: ['codicon-globe', 'codicon-colored'],
      };
      deepStrictEqual(
        {first, second, recorded: recordedSince(mark)},
        {first: expected, second: expected, recorded: []},
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-4, AC-5 (c5666-install-terminal): picking a distribution makes a terminal named WSL with the keyboard in it and types the install line with the internal name; a second pick makes a second terminal', async () => {
    const name = await openFolderWindow(runFolder('c5666-install'));
    let bodyFailed = false;
    try {
      const chosen = distinctChoice();
      const mark = wslInstallText().length;
      const results: Array<{
        recorded: string[];
        terminals: {count: number; active: boolean};
      }> = [];
      for (let round = 0; round < 2; round += 1) {
        await pressAddDistro(name);
        await chooseQuickPickItem(name, chosen.friendly);
        await waitFor(
          'the install line to be typed',
          () => recordedSince(mark).length >= 3 * (round + 1),
          30_000,
        );
        results.push({
          recorded: recordedSince(mark),
          terminals: await settledTerminals(name, round + 1),
        });
      }
      const created = [
        `create ${TERMINAL}`,
        'show',
        `send wsl.exe --install -d ${chosen.name}`,
      ];
      deepStrictEqual(results, [
        {recorded: created, terminals: {count: 1, active: true}},
        {
          recorded: [...created, ...created],
          terminals: {count: 2, active: true},
        },
      ]);
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-8 (c5666-escape): Escape in the install picker opens no terminal and installs nothing', async () => {
    const name = await openFolderWindow(runFolder('c5666-escape'));
    let bodyFailed = false;
    try {
      const mark = wslInstallText().length;
      const before = (await panelTerminalsOf(name)).length;
      await pressAddDistro(name);
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        {
          recorded: recordedSince(mark),
          terminals: (await panelTerminalsOf(name)).length,
        },
        {recorded: [], terminals: before},
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-9 (c5666-store): picking Browse Store opens the Store search for Linux once and makes no terminal', async () => {
    const name = await openFolderWindow(runFolder('c5666-store'));
    let bodyFailed = false;
    try {
      const mark = wslInstallText().length;
      const before = (await panelTerminalsOf(name)).length;
      await pressAddDistro(name);
      await chooseQuickPickItem(name, STORE);
      await waitFor(
        'the Store link to be opened',
        () => recordedSince(mark).length >= 1,
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        {
          recorded: recordedSince(mark),
          terminals: (await panelTerminalsOf(name)).length,
        },
        {
          recorded: ['open ms-windows-store://search/?query=Linux'],
          terminals: before,
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-7 (c5666-install-finished-part): when the install the pick started finishes, the extension shows no notification and the view is unchanged, and the distribution is registered under its internal name', async () => {
    const name = await openFolderWindow(runFolder('c5666-finished'));
    const chosen = distinctChoice();
    let imported = false;
    let bodyFailed = false;
    try {
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        'the WSL Targets view title buttons',
        async () => (await titleActions(name, TARGETS_VIEW)).length > 0,
        60_000,
      );
      await watchView(name, TARGETS_VIEW);
      const notified = (await notifications(name)).length;
      await pressAddDistro(name);
      await chooseQuickPickItem(name, chosen.friendly);
      await waitFor(
        'the install line to be recorded',
        () => recordedSince(0).some(line => line.startsWith('send ')),
        30_000,
      );
      // What the typed line would have done: WSL registers the distribution under its internal name.
      const imports = runCommand('wsl.exe', [
        '--import',
        chosen.name,
        path.join(variable('HARNESS_RUN_FOLDER'), 'wsl', chosen.name),
        path.join(
          variable('HARNESS_RUN_FOLDER'),
          'wsl',
          'alpine-minirootfs.tar.gz',
        ),
        '--version',
        '2',
      ]);
      imported = imports.status === 0;
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const frames = await viewFrames(name);
      const [first] = frames;
      deepStrictEqual(
        {
          imported,
          registered: wslText(runCommand('wsl.exe', ['-l', '-q']).stdout)
            .split('\n')
            .map(line => line.trim())
            .includes(chosen.name),
          notified: (await notifications(name)).length - notified,
          viewChanged: frames.some(
            frame => withoutClock(frame) !== withoutClock(first),
          ),
        },
        {imported: true, registered: true, notified: 0, viewChanged: false},
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await cleanedUp(bodyFailed, [
        async () => {
          if (imported) {
            runCommand('wsl.exe', ['--unregister', chosen.name]);
          }
          await unwatchView(name);
        },
        () => closeWindow(name),
      ]);
    }
  });

  it('F-6102 AC-17 (c5666-execute-command): invoked with executeCommand, the command opens the install picker and nothing is installed or written until a pick, and the window stays usable', async () => {
    const name = await openFolderWindow(runFolder('c5666-command'));
    let bodyFailed = false;
    try {
      const mark = wslInstallText().length;
      const settings = readUserSettings();
      // The command ends with its pick, so the row starts it and does not wait for its end.
      await startInWindow(name, ADD_DISTRO_COMMAND);
      await waitForQuickPick(name, 60_000);
      await waitFor(
        'the install picker to list Browse Store...',
        async () =>
          (await allQuickPickRows(name)).some(
            entry => entry.label.trim() === STORE,
          ),
        60_000,
      );
      const opened = (await quickPickFacts(name))?.placeholder;
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        {
          opened,
          recorded: recordedSince(mark),
          settings: readUserSettings() === settings,
          answering: (await panelTerminalsOf(name)).length >= 0,
        },
        {
          opened: 'Select the WSL distro to install',
          recorded: [],
          settings: true,
          answering: true,
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });

  it('F-6102 AC-23 (c5666-no-writes): after the picker, Escape, an install pick and the Store, the settings, the extension’s global-storage files and its global state are as they were', async () => {
    const name = await openFolderWindow(runFolder('c5666-writes'));
    let bodyFailed = false;
    try {
      const chosen = distinctChoice();
      async function reading() {
        return {
          settings: readUserSettings(),
          storage: storageListing(),
          state: await extensionStateOf('remote-oss.remote-wsl'),
        };
      }
      const before = await reading();
      await pressAddDistro(name);
      await pressEscape(name);
      await pressAddDistro(name);
      await chooseQuickPickItem(name, chosen.friendly);
      await pressAddDistro(name);
      await chooseQuickPickItem(name, STORE);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(await reading(), before);
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await leave(name, bodyFailed);
    }
  });
});
