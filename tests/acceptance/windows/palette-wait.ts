/**
 * @fileoverview When the Command Palette of a window has listed what the row typed (card #3183): its rows are read
 * until they stop changing, and a command is run only once a row names it. A palette that has listed nothing yet, or
 * still lists what it listed before the typing, holds steady for as long as one that is done, so steadiness alone
 * says nothing about what Enter would run.
 */

/** How the rows of a palette are read until they settle. */
export interface ListingOptions {
  /** How many reads in a row must give the same rows for them to count as settled. */
  steadyReads: number;
  /** How many reads at most, settled or not. */
  maxReads: number;
  /** Whether the settled rows are the ones the caller waits for. */
  listed: (labels: readonly string[]) => boolean;
  /** The pause before each read. */
  pause: () => Promise<void>;
}

/** Whether a row of `labels` names the command `text`, as a palette's own filter does: ignoring case. */
export function commandListed(
  labels: readonly string[],
  text: string,
): boolean {
  const wanted = text.toLowerCase();
  return labels.some(label => label.toLowerCase().includes(wanted));
}

/**
 * Reads the palette's rows with `read` until the same rows come `steadyReads` times in a row and `listed` accepts them,
 * and gives them; after `maxReads` reads it gives the last rows and whether `listed` accepts them.
 */
export async function settledListing(
  read: () => Promise<string[]>,
  options: ListingOptions,
): Promise<{labels: string[]; listed: boolean}> {
  let labels: string[] = [];
  let steady = 0;
  for (let reads = 0; reads < options.maxReads; reads += 1) {
    await options.pause();
    const now = await read();
    steady = JSON.stringify(now) === JSON.stringify(labels) ? steady + 1 : 0;
    labels = now;
    if (steady >= options.steadyReads && options.listed(labels)) {
      return {labels, listed: true};
    }
  }
  return {labels, listed: options.listed(labels)};
}
