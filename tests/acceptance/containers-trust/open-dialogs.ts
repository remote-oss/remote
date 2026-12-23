/**
 * @fileoverview The dialogs the open windows show, for the rows that follow a command across a window being replaced.
 */

import {openWindowNames} from '../windows/harness.ts';
import {dialogOf} from '../windows/renderer.ts';

/** A dialog some window shows: the window's name and the dialog's message. */
export interface OpenDialog {
  name: string;
  message: string;
  buttons: string[];
}

/** The dialogs the open windows show now, one at most for each window. */
export async function openDialogs(): Promise<OpenDialog[]> {
  const shown: OpenDialog[] = [];
  for (const name of openWindowNames()) {
    const dialog = await dialogOf(name).catch(() => undefined);
    if (dialog !== undefined) {
      shown.push({name, message: dialog.message, buttons: [...dialog.buttons]});
    }
  }
  return shown;
}

/** Whether `dialog` is one of `earlier`, in the same window with the same message. */
export function isAmong(
  dialog: OpenDialog,
  earlier: readonly OpenDialog[],
): boolean {
  return earlier.some(
    each => each.name === dialog.name && each.message === dialog.message,
  );
}
