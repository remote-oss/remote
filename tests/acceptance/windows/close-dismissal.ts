/**
 * @fileoverview What answers the dialog that stops a window from closing. A window with unsaved changes meets core's
 * save prompt when it is closed; Escape cancels the close, so a row that left such a window left it open, with its
 * prompt, for every row after. The prompt's "Don't Save" button ends the window.
 */

/** How a dialog that stops a window from closing is answered: with a button, or with Escape. */
export type Dismissal = {button: string} | 'escape';

/** The answer to the dialog with `buttons`: its "Don't Save" button, in either apostrophe, or Escape when it has none. */
export function dismissalOf(buttons: readonly string[]): Dismissal {
  const button = buttons.find(each => /^Don['’]t Save$/.test(each));
  return button === undefined ? 'escape' : {button};
}
