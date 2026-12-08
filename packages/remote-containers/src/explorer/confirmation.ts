/**
 * @fileoverview The dialog the actions of the views ask the user to confirm.
 */

import {
  modalArguments,
  type ModalOptions,
} from '../surfaces/modal-arguments.ts';

/** The two dialogs of the editor that a confirmation and a notice are shown with. */
export interface ModalWindow {
  showInformationMessage(
    message: string,
    options: ModalOptions,
    ...items: string[]
  ): PromiseLike<string | undefined>;
  showWarningMessage(
    message: string,
    options: ModalOptions,
    ...items: string[]
  ): PromiseLike<string | undefined>;
}

/** A modal dialog that is confirmed by one button. */
export interface Confirmation {
  /** The first line; empty for a dialog that has only a detail. */
  message: string;
  detail: string;
  /** The text of the button that confirms. */
  accept: string;
  /** `info` for the information icon; none for the warning icon. */
  severity?: 'info';
}

/**
 * Shows `confirmation` as a modal dialog with the button that confirms, with the warning icon unless the confirmation
 * is of the information kind, and whether that button was chosen; a dialog with no message shows its detail as the
 * message.
 */
export async function confirmedIn(
  window: ModalWindow,
  {message, detail, accept, severity}: Confirmation,
): Promise<boolean> {
  const shown =
    severity === 'info'
      ? await window.showInformationMessage(
          ...modalArguments(message, detail),
          accept,
        )
      : await window.showWarningMessage(
          ...modalArguments(message, detail),
          accept,
        );
  return shown === accept;
}
