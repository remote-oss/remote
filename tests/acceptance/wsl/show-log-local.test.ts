import {deepStrictEqual} from 'node:assert';
import {readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  inWindow,
  startInWindow,
  terminalNames,
  variable,
  waitFor,
  windowState,
  wslTerminalText,
  terminalBuffer,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  activeTerminalTab,
  allQuickPickRows,
  keybindingRows,
  notifications,
  panelShown,
  pressEscape,
  terminalFocused,
  panelTerminalsOf,
  typeInTerminal,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {paletteItems, runFromPalette} from '../windows/palette.ts';
import {indicatorMenu} from '../windows/authoring-support.ts';
import {runFolder} from './wsl-support.ts';

/** The command's palette entry and the name of the terminal it shows. */
const SHOW_LOG = 'WSL: Show Log';
const TERMINAL = 'WSL';

/** The slack for the clock's rounding between the window's opening and its first line's time, in milliseconds. */
const CLOCK_SLACK_MILLISECONDS = 2000;

/** The window the harness itself opens: local, with no folder. */
const EMPTY_WINDOW = 'local';

/** A line of the terminal's copy as the log paints it: the UTC time in brackets with green digits, then the text. */
const PAINTED_LINE =
  // eslint-disable-next-line no-control-regex -- the painter's own escapes are what the row reads
  /^\[\u001b\[32m(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\u001b\[0m\] /;

/** Runs WSL: Show Log in window `name`. */
function showLog(name: string): Promise<void> {
  return runFromPalette(name, SHOW_LOG);
}

/** What window `name` shows of the WSL terminal: the panel, the active tab, the tabs and whether the keyboard is in a terminal. */
async function wslFacts(name: string): Promise<{
  panel: boolean;
  active: string | undefined;
  tabs: string[];
  focused: boolean;
}> {
  const tabs = await panelTerminalsOf(name);
  return {
    panel: await panelShown(name),
    // A panel with one terminal hides the tab list and names the terminal in its title: that one is the active one.
    active:
      (await activeTerminalTab(name)) ??
      (tabs.length === 1 ? tabs[0] : undefined),
    tabs,
    focused: await terminalFocused(name),
  };
}

/** Waits until the active terminal of window `name` is the WSL one, with the panel shown and the keyboard in it; a timeout says what the window showed. */
async function waitForWslActive(name: string): Promise<void> {
  let facts = await wslFacts(name);
  const deadline = Date.now() + 30_000;
  while (!(
    facts.panel &&
    (facts.active ?? '').startsWith(TERMINAL) &&
    facts.focused
  )) {
    if (Date.now() > deadline) {
      throw new Error(
        `the WSL terminal did not become active with the focus in window ${name}: ${JSON.stringify(facts)}`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    facts = await wslFacts(name);
  }
}

/** The lines of the terminal's copy after its first `mark` characters. */
function linesSince(mark: number): string[] {
  return wslTerminalText()
    .slice(mark)
    .split('\r\n')
    .filter(line => line !== '');
}

/** The milliseconds of the time a painted line starts with. */
function timeOf(line: string): number {
  const stamp = PAINTED_LINE.exec(line)?.[1] ?? '';
  return Date.parse(`${stamp.replace(' ', 'T')}Z`);
}

/** The size and time of each file directly in the profile's `User` folder. */
function userFiles(): string[] {
  const folder = path.join(variable('HARNESS_USER_DATA'), 'User');
  return readdirSync(folder)
    .filter(entry => statSync(path.join(folder, entry)).isFile())
    .sort()
    .map(entry => {
      const stat = statSync(path.join(folder, entry));
      return `${entry} ${String(stat.size)} ${String(stat.mtimeMs)}`;
    });
}

describe('the WSL log in a local window (card #5631, F-6002)', function () {
  this.timeout(300_000);

  it('F-6002 AC-1 (c5631-palette-local-part): in a window with a folder and in one without, the palette lists WSL: Show Log, which has no key binding', async () => {
    const name = await openFolderWindow(runFolder('c5631-palette'));
    try {
      const rows = await keybindingRows(name, SHOW_LOG);
      await pressEscape(name).catch(() => undefined);
      deepStrictEqual(
        {
          withFolder: (await paletteItems(name, 'WSL: Show')).includes(
            SHOW_LOG,
          ),
          withoutFolder: (
            await paletteItems(EMPTY_WINDOW, 'WSL: Show')
          ).includes(SHOW_LOG),
          keybindings: rows
            .filter(each => each.command.includes('Show Log'))
            .map(each => each.keybinding),
        },
        {withFolder: true, withoutFolder: true, keybindings: ['']},
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-2 (c5631-no-local-menu): the remote indicator menu of a local window has no Show Log', async () => {
    const name = await openFolderWindow(runFolder('c5631-menu'));
    try {
      deepStrictEqual(
        (await indicatorMenu(name)).filter(item => item.includes('Show Log')),
        [],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-4 (c5631-first-show): with the panel hidden and no WSL terminal, WSL: Show Log opens the panel on the Terminal view with a WSL terminal that is active and has the keyboard focus, and shows no notification', async () => {
    const name = await openFolderWindow(runFolder('c5631-first'));
    try {
      await inWindow(name, 'workbench.action.closePanel');
      const before = {
        terminals: await terminalNames(name),
        toasts: await notifications(name),
      };
      await showLog(name);
      await waitForWslActive(name);
      deepStrictEqual(
        {
          before,
          names: await terminalNames(name),
          tabs: await panelTerminalsOf(name),
          toasts: await notifications(name),
        },
        {
          before: {terminals: [], toasts: before.toasts},
          names: [TERMINAL],
          tabs: [TERMINAL],
          toasts: before.toasts,
        },
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-5, AC-6 (c5631-replay): the first WSL: Show Log of a window that activated some time ago shows lines from before the command, each led by its UTC time in brackets with the digits green', async () => {
    const opened = Date.now();
    const name = await openFolderWindow(runFolder('c5631-replay'));
    try {
      await new Promise(resolve => setTimeout(resolve, 5000));
      const mark = wslTerminalText().length;
      const commanded = Date.now();
      await showLog(name);
      await waitFor(
        'the replayed lines',
        () => Promise.resolve(linesSince(mark).length > 0),
        30_000,
      );
      const lines = linesSince(mark);
      deepStrictEqual(
        {
          unpainted: lines.filter(line => !PAINTED_LINE.test(line)),
          firstWithinTheWindow:
            timeOf(lines[0] ?? '') >= opened - CLOCK_SLACK_MILLISECONDS &&
            timeOf(lines[0] ?? '') < commanded,
        },
        {unpainted: [], firstWithinTheWindow: true},
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-7 (c5631-read-only): text typed into the focused WSL terminal with Enter is not echoed and adds no line', async () => {
    const name = await openFolderWindow(runFolder('c5631-input'));
    try {
      await showLog(name);
      await waitForWslActive(name);
      const file = wslTerminalText();
      const before = await terminalBuffer(name);
      await typeInTerminal(name, 'hello\n');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const after = await terminalBuffer(name);
      deepStrictEqual(
        {
          fileUnchanged: wslTerminalText() === file,
          bufferUnchanged: after === before,
          echoed: after.includes('hello'),
        },
        {fileUnchanged: true, bufferUnchanged: true, echoed: false},
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-9 (c5631-reveal-same): WSL: Show Log with another terminal active, the Output view in front or the panel hidden makes the same WSL terminal active and focused, with its content unchanged and no second one', async () => {
    const name = await openFolderWindow(runFolder('c5631-same'));
    try {
      await showLog(name);
      await waitForWslActive(name);
      const content = wslTerminalText();
      const index = (await terminalNames(name)).indexOf(TERMINAL);
      const results: Array<{
        names: string[];
        index: number;
        active: boolean;
        unchanged: boolean;
      }> = [];
      const prepares = [
        () => inWindow(name, 'workbench.action.terminal.new'),
        () => inWindow(name, 'workbench.action.output.toggleOutput'),
        () => inWindow(name, 'workbench.action.closePanel'),
      ];
      for (const prepare of prepares) {
        await prepare();
        await showLog(name);
        await waitForWslActive(name);
        const names = (await terminalNames(name)).filter(
          each => each === TERMINAL,
        );
        results.push({
          names,
          index: (await terminalNames(name)).indexOf(TERMINAL),
          active: (await wslFacts(name)).focused,
          unchanged: wslTerminalText() === content,
        });
      }
      deepStrictEqual(
        results,
        prepares.map(() => ({
          names: [TERMINAL],
          index,
          active: true,
          unchanged: true,
        })),
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-10 (c5631-after-kill-part): after the WSL terminal is killed, WSL: Show Log adds a new WSL terminal at the end of the list, with the keyboard focus and nothing replayed into it', async () => {
    const name = await openFolderWindow(runFolder('c5631-kill'));
    try {
      await inWindow(name, 'workbench.action.terminal.new');
      await showLog(name);
      await waitForWslActive(name);
      await inWindow(name, 'workbench.action.terminal.kill');
      await waitFor(
        'the WSL terminal to be gone',
        async () => !(await terminalNames(name)).includes(TERMINAL),
        30_000,
      );
      const mark = wslTerminalText().length;
      await showLog(name);
      await waitForWslActive(name);
      const names = await terminalNames(name);
      deepStrictEqual(
        {
          last: names.at(-1),
          count: names.filter(each => each === TERMINAL).length,
          replayed: linesSince(mark),
        },
        {last: TERMINAL, count: 1, replayed: []},
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-23 (c5631-no-channel): the list of output channels names no WSL channel after the log was used', async () => {
    const name = await openFolderWindow(runFolder('c5631-channels'));
    try {
      await showLog(name);
      await waitForWslActive(name);
      await startInWindow(name, 'workbench.action.showOutputChannels');
      await waitForQuickPick(name, 30_000);
      const labels = (await allQuickPickRows(name)).map(each => each.label);
      await pressEscape(name);
      deepStrictEqual(
        labels.filter(label => label.includes('WSL')),
        [],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-6002 AC-24 (c5631-no-side-effects): running WSL: Show Log three times writes no file of the profile, runs no wsl program and leaves the window answering', async () => {
    const name = await openFolderWindow(runFolder('c5631-effects'));
    try {
      const before = userFiles();
      const mark = wslTerminalText().length;
      for (let run = 0; run < 3; run += 1) {
        await showLog(name);
        await waitForWslActive(name);
      }
      deepStrictEqual(
        {
          files: userFiles(),
          wslRuns: linesSince(mark).filter(line => line.includes('wsl.exe')),
          answers: (await windowState(name)).folders.length > 0,
        },
        {files: before, wslRuns: [], answers: true},
      );
    } finally {
      await closeWindow(name);
    }
  });
});
