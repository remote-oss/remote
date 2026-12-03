/**
 * @fileoverview When the Command Palette of a window has listed what the row typed (card #3183): its rows are read
 * and the row the list has focused are read until they stop changing, and a command is run only once the focused row
 * names it, the row Enter runs. A palette that has listed nothing yet, or still lists what it listed before the typing
 * (the command may be there, below another focused row), holds steady for as long as one that is done, so steadiness
 * alone says nothing about what Enter would run.
 */

/** What a read of the palette gives: the labels of its rows in order, and the label of the focused one when there is one. */
export interface Listing {
  labels: readonly string[];
  focused: string | undefined;
}

/** How the rows of a palette are read until they settle. */
export interface ListingOptions {
  /** How many reads in a row must give the same rows and focus for them to count as settled. */
  steadyReads: number;
  /** How many reads at most, settled or not. */
  maxReads: number;
  /** Whether the settled listing is the one the caller waits for. */
  listed: (listing: Listing) => boolean;
  /** The pause before each read. */
  pause: () => Promise<void>;
}

/** Whether the focused row of `listing` names the command `text`, as a palette's own filter does: ignoring case. */
export function commandListed(listing: Listing, text: string): boolean {
  return listing.focused?.toLowerCase().includes(text.toLowerCase()) === true;
}

/**
 * Whether the palette has filtered by the typed `text`, `baseline` being what it listed before the typing, which is
 * never empty: its rows are now other rows than those and not none, or a row names the text. A palette that still lists
 * what it listed before the typing (the recent commands) is neither, so an absence read of it proves nothing; one that
 * lists only fuzzy matches, none naming the text, or only the row that says nothing matches, differs from the baseline
 * all the same. Without a baseline nothing is known of it, so nothing counts as filtered.
 */
export function filteredBy(
  listing: Listing,
  text: string,
  baseline: Listing,
): boolean {
  if (baseline.labels.length === 0 || listing.labels.length === 0) {
    return false;
  }
  const wanted = text.toLowerCase();
  return (
    JSON.stringify(listing.labels) !== JSON.stringify(baseline.labels) ||
    listing.labels.some(label => label.toLowerCase().includes(wanted))
  );
}

/**
 * Reads the palette with `read` until the same rows and focus come `steadyReads` times in a row and `listed` accepts
 * them, and gives the rows; after `maxReads` reads it gives the last rows and whether `listed` accepts them.
 */
export async function settledListing(
  read: () => Promise<Listing>,
  options: ListingOptions,
): Promise<{labels: readonly string[]; listed: boolean}> {
  let last: Listing = {labels: [], focused: undefined};
  let steady = 0;
  for (let reads = 0; reads < options.maxReads; reads += 1) {
    await options.pause();
    const now = await read();
    steady = JSON.stringify(now) === JSON.stringify(last) ? steady + 1 : 0;
    last = now;
    if (steady >= options.steadyReads && options.listed(last)) {
      return {labels: last.labels, listed: true};
    }
  }
  return {labels: last.labels, listed: options.listed(last)};
}
