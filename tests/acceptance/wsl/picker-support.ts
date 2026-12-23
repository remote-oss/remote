/**
 * @fileoverview What the rows of the distro picker share: its rows once it lists them, a command that opens it, a pick
 * that opens or turns a window into one of a distro, and a read that samples a window while an action runs.
 */

import {setTimeout as delay} from 'node:timers/promises';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {nextEmptyWindow, startInWindow, waitFor} from '../windows/harness.ts';
import {
  allQuickPickRows,
  chooseQuickPickRow,
  type DetailedQuickPickRow,
  quickPickFacts,
  quickPickOf,
} from '../windows/renderer.ts';
import {runFolder} from './wsl-support.ts';
import {connectedEmpty} from './wsl-windows-support.ts';

/** How long a connect may take: a fresh one installs the server in the distro. */
export const CONNECT_MILLISECONDS = 300_000;

/** The picker's last row, after its plus icon. */
export const INSTALL_NEW = 'Install New...';

/** The four connect commands of the palette, by title. */
export const PALETTE_TITLES = [
  'WSL: Connect to WSL',
  'WSL: Connect to WSL in New Window',
  'WSL: Connect to WSL using Distro...',
  'WSL: Connect to WSL using Distro in New Window...',
];

/** The rows of the picker window `name` shows once it lists its last row. */
export async function pickerRows(
  name: string,
): Promise<DetailedQuickPickRow[]> {
  let rows: DetailedQuickPickRow[] = [];
  await waitFor(
    `the distro picker in window ${name}`,
    async () => {
      rows = await allQuickPickRows(name).catch(() => []);
      return rows.at(-1)?.label.trim() === INSTALL_NEW;
    },
    60_000,
  );
  return rows;
}

/** Starts `command` in window `name` and gives the picker's rows and frame once it shows. */
export async function openedPicker(
  name: string,
  command: string,
): Promise<{
  rows: DetailedQuickPickRow[];
  title: string | undefined;
  placeholder: string | undefined;
}> {
  await startInWindow(name, command);
  const rows = await pickerRows(name);
  const facts = await quickPickFacts(name);
  return {rows, title: facts?.title, placeholder: facts?.placeholder};
}

/** Whether `probe` holds at any read until `action` ends, read every 100 ms; a read that fails counts as not holding. */
export async function seenDuring(
  probe: () => Promise<boolean>,
  action: () => Promise<unknown>,
): Promise<boolean> {
  const seen = {shown: false, done: false};
  const sampler = (async () => {
    while (!seen.done) {
      if (await probe().catch(() => false)) {
        seen.shown = true;
      }
      await delay(100);
    }
  })();
  try {
    await action();
  } finally {
    seen.done = true;
    await sampler;
  }
  return seen.shown;
}

/** Whether a quick pick shows in window `name` at any read until `action` ends. */
export function pickerSeenDuring(
  name: string,
  action: () => Promise<unknown>,
): Promise<boolean> {
  return seenDuring(
    async () => (await quickPickOf(name)) !== undefined,
    action,
  );
}

/** Opens a local window on a fresh folder of the run named `label`. */
export function folderWindow(label: string): Promise<string> {
  return openFolderWindow(runFolder(label));
}

/**
 * In window `from`, starts `command`, picks `distro` in its picker, and gives the empty window that opens or that
 * `from` becomes, once it is connected to `distro`.
 */
export async function pickedInto(
  from: string,
  command: string,
  distro: string,
): Promise<string> {
  const opened = await nextEmptyWindow(async () => {
    await startInWindow(from, command);
    await pickerRows(from);
    await chooseQuickPickRow(from, distro);
  });
  await connectedEmpty(opened, distro, CONNECT_MILLISECONDS);
  return opened;
}
