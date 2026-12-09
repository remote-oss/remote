/** @fileoverview What Open Workspace in Container's file dialog shows in a window whose folder lives only in a volume (F-0404 AC-32). */

import {readdirSync} from 'node:fs';
import os from 'node:os';
import {inWindow, waitFor, windowState} from '../windows/harness.ts';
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
    },
  };
}

/** Runs Open Workspace in Container in window `name`, reads its file dialog, and closes it with Escape. */
export async function volumeStartIn(name: string): Promise<VolumeStart> {
  const running = inWindow(name, 'remote-containers.openWorkspace');
  running.catch(() => undefined);
  await waitFor('the file dialog', () => folderDialogOpen(name), 60_000);
  const facts = await folderDialogFacts(name);
  const entries = new Set(readdirSync(os.homedir()));
  const listed = facts.rows.filter(entry => entry !== '..');
  await pressEscape(name);
  await running.catch(() => undefined);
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
    },
  };
}
