/**
 * @fileoverview Runs a command for a route on which the editor shows no failure of its own (the remote indicator's
 * row, a notification's button) and shows its failure in a modal error.
 */

import {modalArguments, type ModalOptions} from './modal-arguments.ts';

/** Shows an error message in the editor's dialog. */
export type ShowError = (
  message: string,
  options: ModalOptions,
) => PromiseLike<unknown>;

/** Runs `command`; a rejection shows its message in a modal error, and the route ends quietly. */
export async function withFailureShown(
  command: () => PromiseLike<unknown>,
  showError: ShowError,
): Promise<void> {
  try {
    await command();
  } catch (caught) {
    await showError(
      ...modalArguments(
        caught instanceof Error ? caught.message : String(caught),
        undefined,
      ),
    );
  }
}
