/**
 * @fileoverview The choice of a row of a quick pick that is made again while the pick still lists the row: an Enter
 * that reaches a pick which has not settled is lost, and the pick stays open with the row in it, so a row that waits
 * for the window its choice opens waits for ever (#4802).
 */

/** How often the choice is made, and how long each one is given to close the pick. */
export interface PickRetries {
  /** The most times the choice is made. */
  attempts: number;
  /** How long the pick may stay open after a choice before the choice is made again. */
  settleMilliseconds: number;
  /** How often the pick is read while a choice settles. */
  pollMilliseconds: number;
}

/** The retries of the attach rows: three choices, ten seconds each. */
const PICK_RETRIES: PickRetries = {
  attempts: 3,
  settleMilliseconds: 10_000,
  pollMilliseconds: 250,
};

/**
 * Makes the choice with `choose` and waits for the pick to stop listing the row (`listsRow` is false); a pick that still
 * lists it after `settleMilliseconds` gets the choice again, up to `attempts` times. A choice made again can find the
 * pick gone, and then the earlier one has taken effect. Gives the number of choices made.
 */
export async function chosenUntilClosed(
  choose: () => Promise<void>,
  listsRow: () => Promise<boolean>,
  retries: PickRetries = PICK_RETRIES,
): Promise<number> {
  for (let attempt = 1; attempt <= retries.attempts; attempt += 1) {
    try {
      await choose();
    } catch (caught) {
      if (attempt === 1 || (await listsRow())) {
        throw caught;
      }
      return attempt - 1;
    }
    const deadline = Date.now() + retries.settleMilliseconds;
    while (Date.now() < deadline) {
      if (!(await listsRow())) {
        return attempt;
      }
      await new Promise(resolve =>
        setTimeout(resolve, retries.pollMilliseconds),
      );
    }
  }
  throw new Error(
    `the quick pick still lists the row after ${String(retries.attempts)} choices of ${String(retries.settleMilliseconds)} ms each`,
  );
}

/**
 * Whether a choice of an attach row took effect: the renderer has a page that was not among `before`, the pages at the
 * choice. Only a new window adds a page; a window that reloads keeps its own, so another window's reconnect does not
 * count (#4884: the pick may go on listing the row once the new window has the focus).
 */
export function pageOpenedSince(
  before: readonly string[],
  now: readonly string[],
): boolean {
  return now.some(address => !before.includes(address));
}
