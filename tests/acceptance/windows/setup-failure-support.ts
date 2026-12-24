/**
 * @fileoverview What the rows on the F-0410 dialog of a failed Reopen in Container share: the window left on the
 * dialog, what it says, the window's title and remote indicator, and the pick More Actions... and Escape open.
 */

import {inWindow, containersLog} from './harness.ts';
import {openFolderWindow} from './folder-windows.ts';
import {
  statusItem,
  type ShownDialog,
  waitForDialog,
  windowTitle,
} from './renderer.ts';

/** The five-item pick F-0410 shows for More Actions... and Escape, Reload Window focused. */
export const RECOVERY_PICK = [
  {label: 'Reload Window', focused: true},
  {label: 'Rebuild Container', focused: false},
  {label: 'Edit devcontainer.json Locally', focused: false},
  {label: 'Open Recent...', focused: false},
  {label: 'Open Documentation', focused: false},
].map(entry => ({...entry, description: '', buttons: []}));

/** The placeholder of the pick More Actions... and Escape open. */
export const RECOVERY_PLACEHOLDER =
  'Pick an action to help resolve the problem.';

/**
 * Runs Reopen in Container in the already open `window` and waits on its dialog. `mark` is the length of the
 * containers log before the attempt.
 */
export async function reopenedToDialog(window: string): Promise<{
  window: string;
  running: Promise<unknown>;
  dialog: ShownDialog;
  mark: number;
}> {
  const mark = containersLog().length;
  const running = inWindow(window, 'remote-containers.reopenInContainer');
  return {
    window,
    running,
    dialog: await waitForDialog(window, 180_000),
    mark,
  };
}

/** Opens `folder`'s window, adds it to `opened` for the row's cleanup, and runs Reopen in Container, which waits on its dialog. */
export async function reopenToDialog(
  folder: string,
  opened: string[],
): ReturnType<typeof reopenedToDialog> {
  const window = await openFolderWindow(folder);
  opened.push(window);
  return reopenedToDialog(window);
}

/** The dialog's detail and buttons. */
export function sayingOf(dialog: ShownDialog): {
  details: string;
  buttons: string[];
} {
  return {details: dialog.details, buttons: [...dialog.buttons]};
}

/** The window's title and the remote indicator's text. */
export async function nameOf(window: string): Promise<[string, string]> {
  return [
    await windowTitle(window),
    (await statusItem(window, 'status.host')).text,
  ];
}
