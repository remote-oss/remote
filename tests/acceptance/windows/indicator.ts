/**
 * @fileoverview The remote indicator of a window the moment it connects (card #3473): core paints it after the window's
 * remote file system works, which is all that `connectedWithin` proves, so a row that reads it once right after can find
 * `Opening Remote...` where the connected window's `SSH: <alias>` belongs. The wait is bounded: an indicator that stays
 * `Opening Remote...` after the window is connected fails the row and names what it read, which is the product's.
 */

/** The text of the indicator while the window has not taken its remote yet. */
export const OPENING_INDICATOR = 'Opening Remote...';

/** How long a connected window gets to leave {@link OPENING_INDICATOR}. */
const INDICATOR_MILLISECONDS = 10_000;

/** What {@link indicatorAfterOpening} takes from the world: the read, the pause between reads and the clock. */
export interface IndicatorReads {
  read: () => Promise<string>;
  pause: () => Promise<void>;
  now: () => number;
}

/**
 * Reads the indicator until it is neither empty nor `Opening Remote...`, for up to `milliseconds`, and gives that text. A
 * read that fails counts as not yet, and one that times out throws with the last text read.
 */
export async function indicatorAfterOpening(
  reads: IndicatorReads,
  milliseconds: number = INDICATOR_MILLISECONDS,
): Promise<string> {
  const deadline = reads.now() + milliseconds;
  let text = await reads.read().catch(() => '');
  while (text === '' || text === OPENING_INDICATOR) {
    if (reads.now() >= deadline) {
      throw new Error(
        `the remote indicator still reads ${JSON.stringify(text)} ${String(milliseconds / 1000)} s after the window connected`,
      );
    }
    await reads.pause();
    text = await reads.read().catch(() => '');
  }
  return text;
}
