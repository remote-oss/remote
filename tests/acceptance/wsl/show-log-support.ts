import {wslTerminalText} from '../windows/harness.ts';
import {
  activeTerminalTab,
  panelShown,
  panelTerminalsOf,
  terminalFocused,
} from '../windows/renderer.ts';
import {runFromPalette} from '../windows/palette.ts';

/** The command's palette entry. */
export const SHOW_LOG = 'WSL: Show Log';

/** The name of the terminal it shows. */
export const TERMINAL = 'WSL';

/** The window the harness itself opens: local, with no folder. */
export const EMPTY_WINDOW = 'local';

/** Runs WSL: Show Log in window `name`. */
export function showLog(name: string): Promise<void> {
  return runFromPalette(name, SHOW_LOG);
}

/** What window `name` shows of the WSL terminal: the panel, the active tab, the tabs and whether the keyboard is in a terminal. */
export async function wslFacts(name: string): Promise<{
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
export async function waitForWslActive(name: string): Promise<void> {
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
export function linesSince(mark: number): string[] {
  return wslTerminalText()
    .slice(mark)
    .split('\r\n')
    .filter(line => line !== '');
}
