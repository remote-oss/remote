/**
 * @fileoverview The arguments a modal dialog is shown with: a dialog with no message of its own shows its detail as the
 * message with no detail, so the editor draws one text and no empty message line. Pure.
 */

/** The options of a modal dialog. */
export interface ModalOptions {
  modal: true;
  detail?: string;
}

/**
 * The message and options a modal dialog is shown with: a dialog with no message of its own shows its detail as the
 * message with no detail, so that the editor draws one text and no empty message line.
 */
export function modalArguments(
  message: string,
  detail: string | undefined,
): [string, ModalOptions] {
  if (message === '' && detail !== undefined && detail !== '') {
    return [detail, {modal: true}];
  }
  return [
    message,
    detail === undefined ? {modal: true} : {modal: true, detail},
  ];
}
