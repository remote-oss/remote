/**
 * @fileoverview A window's router of SSH questions whose boxes a test closes by hand: what it opened, and what pointed
 * at a box.
 */

import {
  createQuestionRouter,
  type QuestionRouter,
} from '../../src/engine/ssh-questions.ts';

/** One box the router opened: what it showed, and the way to close it. */
export interface OpenedBox {
  prompt: string;
  masked: boolean;
  close(text: string | undefined): void;
}

/** A router over a window whose boxes the test closes, with what it opened and showed. */
export function routerSceneOf(focused = true): {
  router: QuestionRouter;
  boxes: OpenedBox[];
  pointers: Array<Promise<void>>;
} {
  const boxes: OpenedBox[] = [];
  const pointers: Array<Promise<void>> = [];
  const router = createQuestionRouter({
    openBox: (prompt, masked) =>
      new Promise<string | undefined>(resolve => {
        boxes.push({prompt, masked, close: resolve});
      }),
    windowFocused: () => focused,
    pointAtBox: closed => {
      pointers.push(closed);
    },
    emptyPrompt: 'Enter password',
  });
  return {router, boxes, pointers};
}
