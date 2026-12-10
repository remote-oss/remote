/** @fileoverview What Open Workspace in Container's file dialog shows in a window whose folder lives only in a volume (F-0404 AC-32). */

import {readdirSync} from 'node:fs';
import os from 'node:os';
import {inWindow, waitFor, windowState} from '../windows/harness.ts';
import {openWindowNames} from './leftover-windows.ts';
import {
  dialogOf,
  folderDialogFacts,
  folderDialogOpen,
  pressEscape,
} from '../windows/renderer.ts';

/** What the row compares: the dialog's start, whether every listed entry is a home entry, and the window after Escape. */
export interface VolumeStart {
  start: string;
  homeRows: boolean;
  containerPath: boolean;
  afterEscape: {
    dialogOpen: boolean;
    dialog: undefined | string;
    remoteName: string | null;
    foldersChanged: boolean;
    windowsChanged: boolean;
  };
}

/** The expected `VolumeStart`: the local home with a trailing slash, its entries, and the window unchanged. */
export function expectedVolumeStart(): VolumeStart {
  return {
    start: `${os.homedir()}/`,
    homeRows: true,
    containerPath: false,
    afterEscape: {
      dialogOpen: false,
      dialog: undefined,
      remoteName: 'dev-container',
      foldersChanged: false,
      windowsChanged: false,
    },
  };
}

/** Runs Open Workspace in Container in window `name`, reads its file dialog once it lists its folder (it shows `/home/` and no entries for a moment first), and closes it with Escape. */
export async function volumeStartIn(name: string): Promise<VolumeStart> {
  const foldersBefore = (await windowState(name)).folders;
  const windowsBefore = openWindowNames();
  const running = inWindow(name, 'remote-containers.openWorkspace');
  running.catch(() => undefined);
  await waitFor('the file dialog', () => folderDialogOpen(name), 60_000);
  await waitFor(
    'the dialog to list its folder',
    async () => (await folderDialogFacts(name)).rows.length > 0,
    30_000,
  );
  const facts = await folderDialogFacts(name);
  const entries = new Set(readdirSync(os.homedir()));
  const listed = facts.rows.filter(entry => entry !== '..');
  await pressEscape(name);
  await running;
  await new Promise(resolve => setTimeout(resolve, 2_000));
  return {
    start: facts.value,
    homeRows:
      listed.length > 0 &&
      listed.every(entry => entries.has(entry.replace(/\/$/, ''))),
    containerPath: [facts.value, ...facts.rows].some(text =>
      text.includes('/workspaces'),
    ),
    afterEscape: {
      dialogOpen: await folderDialogOpen(name),
      dialog: (await dialogOf(name))?.message,
      remoteName: (await windowState(name)).remoteName,
      foldersChanged:
        (await windowState(name)).folders.join('\n') !==
        foldersBefore.join('\n'),
      windowsChanged: openWindowNames().join('\n') !== windowsBefore.join('\n'),
    },
  };
}
