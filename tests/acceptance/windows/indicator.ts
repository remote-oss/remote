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
 * read that fails counts as not yet, and one that times out throws with every distinct reading, each with when it was
 * first read and how many reads gave it, so that the failure shows what the indicator did while it waited.
 */
export async function indicatorAfterOpening(
  reads: IndicatorReads,
  milliseconds: number = INDICATOR_MILLISECONDS,
): Promise<string> {
  const began = reads.now();
  const deadline = began + milliseconds;
  const readings: Array<{text: string; since: number; count: number}> = [];
  async function readNow(): Promise<string> {
    const text = await reads.read().catch(() => '');
    const last = readings.at(-1);
    if (last?.text === text) {
      last.count += 1;
    } else {
      readings.push({text, since: reads.now() - began, count: 1});
    }
    return text;
  }
  let text = await readNow();
  while (text === '' || text === OPENING_INDICATOR) {
    if (reads.now() >= deadline) {
      throw new Error(
        `the remote indicator still reads ${JSON.stringify(text)} ${String(milliseconds / 1000)} s after the window connected; its readings: ${readings
          .map(
            reading =>
              `${JSON.stringify(reading.text)} from ${String(reading.since)} ms (${String(reading.count)} reads)`,
          )
          .join(', ')}`,
      );
    }
    await reads.pause();
    text = await readNow();
  }
  return text;
}
