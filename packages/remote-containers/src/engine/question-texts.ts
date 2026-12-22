/**
 * @fileoverview The texts the questions of an SSH endpoint show beside the box: the prompt of a box whose question
 * has no text, and the notice that points at a box in a window that has not the system's focus.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';

/** The English templates of the questions. */
const QUESTION_TEMPLATES = {
  S165: 'Enter password',
  S187: 'Follow the prompts at the top of the window.',
} as const;

/** The prompt of a box whose question has no text. */
export function emptyPromptOf(translate: Translate): string {
  return translate(QUESTION_TEMPLATES.S165);
}

/** The title of the notice that points at the box. */
export function boxPointerOf(translate: Translate): string {
  return translate(QUESTION_TEMPLATES.S187);
}
