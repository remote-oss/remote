/**
 * @fileoverview Mocha root hooks of the Dev Containers launches (card #3534): a row that fails before its own
 * `closeWindow` leaves its window open, and in these launches that window cascades (its lease keeps the shutdown helper
 * running, its dialogs and container stay, and the rows after it wait for a window that is listed as open). When a row
 * fails, these close the windows it opened. A row that passes is never touched, and neither is a window that was open
 * before the row or the launch's own `local`.
 */

import {closeWindow, openWindowNames} from './harness.ts';
import {windowsLeftBy} from './row-windows.ts';

/** How long closing the windows of a failed row may take, in milliseconds. */
const CLOSE_MILLISECONDS = 300_000;

/** The windows that were open when the row now running began. */
const before: {open: string[]} = {open: []};

/** The root hooks, in the form mocha's root-hook plugins take. */
export const mochaHooks = {
  beforeEach(): void {
    before.open = openWindowNames();
  },
  async afterEach(this: Mocha.Context): Promise<void> {
    if (this.currentTest?.state !== 'failed') {
      return;
    }
    this.timeout(CLOSE_MILLISECONDS);
    const left = windowsLeftBy(before.open, openWindowNames());
    for (const name of left) {
      await closeWindow(name).catch(() => undefined);
    }
    if (left.length > 0) {
      console.log(
        `acceptance: closed the windows a failed row left: ${left.join(', ')}`,
      );
    }
  },
};
