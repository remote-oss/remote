import {deepStrictEqual} from 'node:assert';
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  openEmptyWindows,
  startInWindow,
  terminalBuffer,
  terminalNames,
  variable,
  waitFor,
  windowEvents,
  windowState,
  wslTerminalText,
  inWindow,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  chooseQuickPickItem,
  clickedToastLinkAt,
  keybindingRows,
  panelTerminalsOf,
  pageAddresses,
  pressEscape,
  rememberPage,
  rememberPageAt,
  quickPickOf,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {evaluateAt} from '../windows/page-protocol.ts';
import {paletteItems} from '../windows/palette.ts';
import {indicatorMenu} from '../windows/authoring-support.ts';
import {runFolder} from './wsl-support.ts';
import {
  CONNECT_MILLISECONDS,
  connectWatched,
  connectedTo,
  folderIn,
  serverFolderOf,
  titleOf,
} from './wsl-connect-support.ts';
import {
  closedQuietly,
  distros,
  inDistro,
  terminate,
} from './wsl-windows-support.ts';
import {
  EMPTY_WINDOW,
  linesSince,
  showLog,
  SHOW_LOG,
  TERMINAL,
  waitForWslActive,
  wslFacts,
} from './show-log-support.ts';

/** The three entries of the remote indicator's WSL group, in the order the criterion gives them. */
const INDICATOR_GROUP = [
  'Connect to WSL',
  'Connect to WSL using Distro...',
  'Show Log',
];

/** The text of a connect's phase that a window with a folder always logs. */
const CONNECT_PHASE = 'the shell environment:';

/** A window connected to a folder of the first Ubuntu distro, named `label`; the distro's registered name too. */
async function connectedWindow(
  label: string,
): Promise<{name: string; distro: string}> {
  const {ubuntu2} = distros();
  await connectWatched(ubuntu2, ubuntu2, folderIn(ubuntu2, label), label);
  return {name: label, distro: ubuntu2};
}

/** `line` of the terminal's copy without the escapes that paint it. */
function plain(line: string): string {
  // eslint-disable-next-line no-control-regex -- the painter's own escapes are what is dropped
  return line.replaceAll(/\u001b\[[0-9;]*m/gu, '');
}

/** Every file named `wsl-daemon-*.log` anywhere in the run's profile, by its path in the profile. */
function daemonFiles(): string[] {
  const root = variable('HARNESS_USER_DATA');
  return readdirSync(root, {recursive: true, encoding: 'utf8'})
    .filter(entry => /^wsl-daemon-.*\.log$/u.test(path.basename(entry)))
    .sort();
}

/** What window `name` shows of the Show Log command in the palette: whether it is listed, and the key bindings it has. */
async function paletteReading(
  name: string,
): Promise<{listed: boolean; keybindings: string[]}> {
  const rows = await keybindingRows(name, SHOW_LOG);
  await pressEscape(name).catch(() => undefined);
  return {
    listed: (await paletteItems(name, 'WSL: Show')).includes(SHOW_LOG),
    keybindings: rows
      .filter(each => each.command.includes('Show Log'))
      .map(each => each.keybinding),
  };
}

/**
 * Closes the folder of connected window `name`, which reloads it folder-less, still connected, under the next empty
 * name, and gives that name once its agent has activated and its page is remembered.
 */
async function folderless(name: string): Promise<string> {
  const emptiesBefore = new Set(openEmptyWindows());
  const pagesBefore = await pageAddresses();
  void inWindow(name, 'workbench.action.closeFolder').catch(() => undefined);
  let empty = '';
  await waitFor(
    'the folder-less window',
    () => {
      empty = openEmptyWindows().find(each => !emptiesBefore.has(each)) ?? '';
      return Promise.resolve(
        empty !== '' &&
          windowEvents(empty).some(each => each.event === 'activated'),
      );
    },
    CONNECT_MILLISECONDS,
  );
  const added = (await pageAddresses()).filter(
    address => !pagesBefore.includes(address),
  );
  const [page] = added;
  if (added.length === 1 && page !== undefined) {
    await rememberPageAt(empty, page);
  } else {
    await rememberPage(empty);
  }
  await waitFor(
    `window ${empty} to be a WSL window without a folder`,
    async () => {
      const state = await windowState(empty);
      return state.remoteName === 'wsl' && state.folders.length === 0;
    },
    CONNECT_MILLISECONDS,
  );
  return empty;
}

/** Opens the picker of Connect to WSL using Distro... in window `name` and closes it again: each opening reads the distro list and logs it. */
async function openedAndClosedPicker(name: string): Promise<void> {
  await startInWindow(name, 'remote-wsl.connectUsingDistro');
  await waitForQuickPick(name, 30_000);
  await pressEscape(name);
}

/**
 * Waits until the terminal's copy has more than `known` lines after its first `mark` characters, which the picker's
 * listing adds when it opens, and gives the lines since. A wait that gives up is not the red: the lines it saw are what
 * the row compares.
 */
async function pickerLinesSince(mark: number, known = 0): Promise<string[]> {
  await waitFor(
    'the picker’s lines in the WSL terminal',
    () => Promise.resolve(linesSince(mark).length > known),
    30_000,
  ).catch(() => undefined);
  return linesSince(mark).map(plain);
}

/**
 * Shows the log in window `name`, kills its terminal, shows it again and opens the picker: what the new terminal is,
 * what it replayed, and whether the picker's lines reached it.
 */
async function afterKill(name: string): Promise<{
  last: string | undefined;
  count: number;
  focused: boolean;
  replayed: string[];
  later: boolean;
}> {
  await inWindow(name, 'workbench.action.terminal.new');
  await showLog(name);
  // A wait that gives up is not the red: what the window shows is read as values below.
  await waitForWslActive(name).catch(() => undefined);
  await inWindow(name, 'workbench.action.terminal.kill');
  await waitFor(
    'the WSL terminal to be gone',
    async () => !(await terminalNames(name)).includes(TERMINAL),
    30_000,
  );
  const mark = wslTerminalText().length;
  await showLog(name);
  await waitForWslActive(name).catch(() => undefined);
  const names = await terminalNames(name);
  const focused = (await wslFacts(name)).focused;
  const replayed = linesSince(mark).map(plain);
  await openedAndClosedPicker(name);
  return {
    last: names.at(-1),
    count: names.filter(each => each === TERMINAL).length,
    focused,
    replayed,
    later:
      (await pickerLinesSince(mark, replayed.length)).length > replayed.length,
  };
}

describe('the WSL log in a connected WSL window (card #5655, F-6002)', function () {
  this.timeout(900_000);

  it('F-6002 AC-1 (c5655-palette-all): in a local window with a folder, in one without, and in a connected WSL window, the palette lists WSL: Show Log, which has no key binding', async () => {
    const local = await openFolderWindow(runFolder('c5655-palette'));
    let connected: string | undefined;
    try {
      connected = (await connectedWindow('c5655-palette-wsl')).name;
      deepStrictEqual(
        {
          withFolder: await paletteReading(local),
          withoutFolder: await paletteReading(EMPTY_WINDOW),
          connected: await paletteReading(connected),
        },
        {
          withFolder: {listed: true, keybindings: ['']},
          withoutFolder: {listed: true, keybindings: ['']},
          connected: {listed: true, keybindings: ['']},
        },
      );
    } finally {
      await closeWindow(local);
      await closedQuietly('c5655-palette-wsl');
    }
  });

  it('F-6002 AC-3 (c5655-indicator-group): the remote indicator menu of a connected WSL window without a folder lists Connect to WSL, Connect to WSL using Distro... and Show Log, next to each other and in this order', async () => {
    const {name} = await connectedWindow('c5655-group');
    let empty: string | undefined;
    try {
      // The criterion's window has no folder, so no Reopen Folder in Windows item stands between the three.
      empty = await folderless(name);
      const menu = (await indicatorMenu(empty)).map(label => label.trim());
      const first = menu.indexOf(INDICATOR_GROUP[0] ?? '');
      deepStrictEqual(
        first < 0 ? [] : menu.slice(first, first + INDICATOR_GROUP.length),
        INDICATOR_GROUP,
        JSON.stringify(menu),
      );
    } finally {
      await closedQuietly(empty ?? name);
    }
  });

  it('F-6002 AC-11 (c5655-own-lines): Show Log in the remote indicator menu of a connected WSL window opens the WSL terminal after the existing ones, focused, with that window’s connect phases and none of the lines of the local window it came from', async () => {
    const local = await openFolderWindow(runFolder('c5655-own'));
    let name: string | undefined;
    try {
      const mark = wslTerminalText().length;
      await showLog(local);
      await waitForWslActive(local);
      const fromLocal = linesSince(mark).map(plain);
      name = (await connectedWindow('c5655-own-wsl')).name;
      await inWindow(name, 'workbench.action.terminal.new');
      const before = await terminalNames(name);
      await startInWindow(name, 'workbench.action.remote.showMenu');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickItem(name, 'Show Log');
      // A wait that gives up is not the red: what it waited for is read below and compared with what the criterion says.
      await waitForWslActive(name).catch(() => undefined);
      const facts = await wslFacts(name);
      const names = await terminalNames(name);
      const buffer = await terminalBuffer(name);
      deepStrictEqual(
        {
          localLogged: fromLocal.length > 0,
          panel: facts.panel,
          active: (facts.active ?? '').startsWith(TERMINAL),
          focused: facts.focused,
          // A terminal's title changes from '' to the shell's name once the shell starts, so the existing ones are counted, not named.
          existing: names.length - 1,
          added: names.slice(before.length),
          connectPhases: buffer.includes(CONNECT_PHASE),
          localLines: fromLocal.filter(line => buffer.includes(line)),
        },
        {
          localLogged: true,
          panel: true,
          active: true,
          focused: true,
          existing: before.length,
          added: [TERMINAL],
          connectPhases: true,
          localLines: [],
        },
        buffer,
      );
    } finally {
      await closeWindow(local);
      await closedQuietly('c5655-own-wsl');
    }
  });

  it('F-6002 AC-12 (c5655-progress-link): clicking the distro in the title of the "Starting VS Code in WSL" notification, with the panel hidden, opens the panel on the WSL terminal with the keyboard in it, and the connect completes', async () => {
    const {ubuntu2} = distros();
    const label = 'c5655-link';
    const folder = folderIn(ubuntu2, label);
    const authority = `wsl+${ubuntu2}`;
    inDistro(ubuntu2, 'rm', '-rf', serverFolderOf());
    terminate(ubuntu2);
    const pagesBefore = await pageAddresses();
    try {
      await inWindow(
        EMPTY_WINDOW,
        'acceptance.agent.openWindow',
        `vscode-remote://${authority}${folder}`,
      );
      let hiddenBefore = false;
      let links: string[] = [];
      await waitFor(
        'the progress notification to show',
        async () => {
          const fresh = (await pageAddresses()).filter(
            address => !pagesBefore.includes(address),
          );
          const [page] = fresh;
          if (fresh.length !== 1 || page === undefined) {
            return false;
          }
          const shown = await evaluateAt<boolean>(
            page,
            `page ${page}`,
            `(() => { const panel = document.querySelector('.part.panel'); return panel !== null && panel.getBoundingClientRect().height > 0 && !panel.classList.contains('hidden'); })()`,
          );
          const offered = await clickedToastLinkAt(
            page,
            titleOf(ubuntu2),
            ubuntu2,
          ).catch(() => undefined);
          if (offered === undefined) {
            return false;
          }
          ({links} = offered);
          hiddenBefore = !shown;
          return true;
        },
        CONNECT_MILLISECONDS,
      );
      await waitFor(
        `window ${label} to activate its agent`,
        () => windowEvents(label).some(each => each.event === 'activated'),
        CONNECT_MILLISECONDS,
      );
      await connectedTo(label, authority);
      // A wait that gives up is not the red: what it waited for is read below and compared with what the criterion says.
      await waitForWslActive(label).catch(() => undefined);
      const facts = await wslFacts(label);
      deepStrictEqual(
        {
          links,
          hiddenBefore,
          panel: facts.panel,
          tabs: facts.tabs.includes(TERMINAL),
          active: (facts.active ?? '').startsWith(TERMINAL),
          focused: facts.focused,
        },
        {
          links: [ubuntu2],
          hiddenBefore: true,
          panel: true,
          tabs: true,
          active: true,
          focused: true,
        },
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6002 AC-13 (c5655-no-debug): with remote.WSL.debug off, a WSL window that connected has no WSL terminal and the profile has no wsl-daemon log file', async () => {
    const {name} = await connectedWindow('c5655-quiet');
    try {
      deepStrictEqual(
        {
          terminals: (await terminalNames(name)).filter(
            each => each === TERMINAL,
          ),
          tabs: (await panelTerminalsOf(name)).filter(
            each => each === TERMINAL,
          ),
          daemonFiles: daemonFiles(),
        },
        {terminals: [], tabs: [], daemonFiles: []},
      );
    } finally {
      await closedQuietly(name);
    }
  });

  it('F-6002 AC-10 (c5655-after-kill-all): in a local window and in a connected WSL window, after the WSL terminal is killed, WSL: Show Log adds a new empty WSL terminal at the end of the list, with the keyboard focus, and the picker’s line appears in it', async () => {
    const local = await openFolderWindow(runFolder('c5655-kill-local'));
    try {
      const fromLocal = await afterKill(local);
      const {name} = await connectedWindow('c5655-kill-wsl');
      const fromConnected = await afterKill(name);
      deepStrictEqual(
        [fromLocal, fromConnected],
        [
          {last: TERMINAL, count: 1, focused: true, replayed: [], later: true},
          {last: TERMINAL, count: 1, focused: true, replayed: [], later: true},
        ],
      );
    } finally {
      await closeWindow(local);
      await closedQuietly('c5655-kill-wsl');
    }
  });

  it('F-6002 AC-8 (c5655-picker-lines): with the WSL terminal open, opening the picker of Connect to WSL using Distro... adds the listing’s lines to it without Show Log running again, and Escape closes the picker', async () => {
    const name = await openFolderWindow(runFolder('c5655-picker'));
    try {
      await showLog(name);
      await waitForWslActive(name);
      const before = await terminalNames(name);
      const mark = wslTerminalText().length;
      await startInWindow(name, 'remote-wsl.connectUsingDistro');
      await waitForQuickPick(name, 30_000);
      const lines = await pickerLinesSince(mark);
      await pressEscape(name);
      deepStrictEqual(
        {
          added: lines.length > 0,
          terminals: await terminalNames(name),
          closed: (await quickPickOf(name)) === undefined,
        },
        {added: true, terminals: before, closed: true},
        lines.join('\n'),
      );
    } finally {
      await closeWindow(name);
    }
  });
});
