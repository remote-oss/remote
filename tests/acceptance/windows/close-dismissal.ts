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

/** How long a dismissed dialog is waited on for the save prompt that the close it held goes on to raise. */
export const SAVE_PROMPT_MILLISECONDS = 6_000;

/** How often the window is asked for that save prompt. */
export const SAVE_PROMPT_POLL_MILLISECONDS = 500;

/** What `dismissedWith` needs of a window: its dialog's buttons, an answer by button, Escape, a wait and the time. */
export interface DismissalWindow {
  buttonsOf: () => Promise<readonly string[]>;
  answer: (button: string) => Promise<void>;
  escape: () => Promise<void>;
  wait: (milliseconds: number) => Promise<void>;
  now: () => number;
}

/**
 * Answers what stops a window from closing: the save prompt with its "Don't Save" button; any other dialog with Escape,
 * and then, for up to {@link SAVE_PROMPT_MILLISECONDS}, the save prompt that the close it held goes on to raise, as a
 * window of an untitled workspace whose connection was lost raises it once its "Cannot reconnect" dialog is dismissed
 * (#5711). A window with no dialog gets one Escape and no wait.
 */
export async function dismissedWith(window: DismissalWindow): Promise<void> {
  const buttons = await window.buttonsOf();
  const dismissal = dismissalOf(buttons);
  if (dismissal !== 'escape') {
    await window.answer(dismissal.button);
    return;
  }
  await window.escape();
  if (buttons.length === 0) {
    return;
  }
  const deadline = window.now() + SAVE_PROMPT_MILLISECONDS;
  while (window.now() < deadline) {
    await window.wait(SAVE_PROMPT_POLL_MILLISECONDS);
    const shown = await window.buttonsOf().catch(() => undefined);
    if (shown === undefined) {
      return;
    }
    const following = dismissalOf(shown);
    if (following !== 'escape') {
      await window.answer(following.button);
      return;
    }
  }
}
