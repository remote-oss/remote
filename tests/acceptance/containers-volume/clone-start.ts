/**
 * @fileoverview How the clone rows start a clone: the repository they clone, the command run in a new memory-folder
 * window, the warning answered when it shows, and the source typed into the pick.
 */

import {startInWindow, waitFor} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {
  acceptQuickPick,
  answerDialog,
  dialogOf,
  quickPickOf,
  typeInQuickPick,
} from '../windows/renderer.ts';

/** The repository the rows clone: public, with a `.devcontainer/devcontainer.json`. */
export const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';

/** The repository's own name: the folder under `/workspaces`, and the window's. */
export const FOLDER = 'vscode-remote-try-node';

/** The text of the clone warning, which shows once in the profile. */
export const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/**
 * Runs the command in a new memory-folder window with `source` typed into its pick, giving the warning its Got It when
 * it shows (the first time in the profile).
 */
export async function startClone(source: string): Promise<void> {
  const local = await openMemoryWindow();
  await startInWindow(local, 'remote-containers.openRepositoryInUniqueVolume');
  await waitFor(
    'the clone warning or the source pick',
    async () =>
      (await dialogOf(local)) !== undefined ||
      (await quickPickOf(local)) !== undefined,
    60_000,
  );
  if ((await dialogOf(local))?.message === CLONE_WARNING) {
    await answerDialog(local, 'Got It');
  }
  await typeInQuickPick(local, source);
  await acceptQuickPick(local);
}
