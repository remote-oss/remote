/**
 * @fileoverview What the WSL rows share on a Linux machine: folders to open, the palette's WSL entries, and what a
 * command that should do nothing changed in the window.
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  inWindow,
  readUserSettings,
  variable,
  windowNames,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  dialogOf,
  notifications,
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
