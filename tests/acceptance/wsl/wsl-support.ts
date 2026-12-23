/**
 * @fileoverview What the WSL rows share on a Linux machine: folders to open, the palette's WSL entries, and what a
 * command that should do nothing changed in the window.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  callCommand,
  inWindow,
  readUserSettings,
  variable,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  dialogOf,
  notifications,
  pressControlAlt,
  quickPickOf,
  titleActions,
} from '../windows/renderer.ts';

/** A folder of the run named `label` holding `files`. */
export function runFolder(
  label: string,
  files: Readonly<Record<string, string>> = {},
): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'wsl', label);
  mkdirSync(folder, {recursive: true});
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(folder, name), text);
  }
  return folder;
}

/** The entries of the extension that the palette of window `name` lists for "WSL". */
export async function wslPaletteEntries(name: string): Promise<string[]> {
  return (await paletteItems(name, 'WSL')).filter(item =>
    item.startsWith('WSL: '),
  );
}

/** The view whose title carries the Add a Distro button on Windows. */
const TARGETS_VIEW = 'WSL Targets';

/**
 * What the Remote Explorer of window `name` offers for "Add a Distro", read three seconds after it opens: the buttons
 * of the title of the WSL Targets view and the palette's items for the command.
 */
export async function addDistroSurfaces(
  name: string,
): Promise<{buttons: string[]; palette: string[]}> {
  await inWindow(name, 'workbench.view.remote');
  await new Promise(resolve => setTimeout(resolve, 3000));
  return {
    buttons: await titleActions(name, TARGETS_VIEW),
    palette: (await paletteItems(name, 'Add a Distro')).filter(item =>
      item.includes('Add a Distro'),
    ),
  };
}

/** Everything in window `name` that a command doing nothing must leave as it was. */
export interface WindowEffects {
  windows: string;
  settings: string | undefined;
  picker: boolean;
  dialog: boolean;
  toasts: readonly string[];
}

/** What window `name` shows and what the run holds, before or after an action. */
export async function effectsOf(name: string): Promise<WindowEffects> {
  return {
    windows: windowNames().join(','),
    settings: readUserSettings(),
    picker: (await quickPickOf(name)) !== undefined,
    dialog: (await dialogOf(name)) !== undefined,
    toasts: await notifications(name),
  };
}

/** Writes `bindings`, each Ctrl+Alt and its letter on a command, as the profile's key bindings; the function it returns puts the file back. */
export function bindKeys(
  bindings: ReadonlyArray<readonly [string, string]>,
): () => void {
  const file = path.join(
    variable('HARNESS_USER_DATA'),
    'User/keybindings.json',
  );
  const before = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  writeFileSync(
    file,
    JSON.stringify(
      bindings.map(([letter, command]) => ({
        key: `ctrl+alt+${letter}`,
        command,
      })),
    ),
  );
  return () => {
    if (before === undefined) {
      rmSync(file, {force: true});
    } else {
      writeFileSync(file, before);
    }
  };
}

/** The four connect commands and both new-window ids, each on the letter a row binds it to. */
export const PICKER_KEYS = [
  ['j', 'remote-wsl.connect'],
  ['k', 'remote-wsl.connectUsingDistro'],
  ['l', 'remote-wsl.connectInNewWindow'],
  ['m', 'remote-wsl.connectUsingDistroInNewWindow'],
  ['o', 'remote-wsl.newWindow'],
  ['p', 'remote-wsl.newWindowForDistro'],
] as const;

/**
 * What window `name` changed when each of {@link PICKER_KEYS} ran by its key binding and then by `executeCommand`: the
 * effects before and after, and whether the window still holds its one folder.
 */
export async function pickerKeysRun(
  name: string,
): Promise<{before: WindowEffects; after: WindowEffects; usable: boolean}> {
  const before = await effectsOf(name);
  for (const [letter, command] of PICKER_KEYS) {
    await pressControlAlt(name, letter);
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await callCommand(name, command);
    await new Promise(resolve => setTimeout(resolve, 1_500));
  }
  return {
    before,
    after: await effectsOf(name),
    usable: (await windowState(name)).folders.length === 1,
  };
}

/**
 * Runs every cleanup step, even after one fails. After a body that failed a step's failure is only logged, so the
 * body's own error is the one the row reports; otherwise the first step that failed fails the row.
 */
export async function cleanedUp(
  bodyFailed: boolean,
  steps: ReadonlyArray<() => Promise<unknown>>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (caught) {
      failures.push(caught);
    }
  }
  if (!bodyFailed && failures.length > 0) {
    throw failures[0];
  }
  for (const failure of failures) {
    console.log(`the cleanup after the failure failed too: ${String(failure)}`);
  }
}
