/**
 * @fileoverview The windows a failed row left open that the root hook could not close (card #5196): a later wait on
 * one of their names fails at once, naming the row that left it, instead of reading the leftover as its own window.
 */

/** Windows a failed row left open that the hook could not close, with the title of the row that left each. */
const stale = new Map<string, string>();

/** Records that window `name` is a leftover of the failed row `rowTitle`. */
export function markStale(name: string, rowTitle: string): void {
  stale.set(name, rowTitle);
}

/**
 * The failure a wait on window `name` gives while it is a failed row's leftover: undefined once the window closed,
 * which forgets it, and for any other name.
 */
export function staleFailure(
  name: string,
  isOpen: (name: string) => boolean,
): string | undefined {
  const rowTitle = stale.get(name);
  if (rowTitle === undefined) {
    return undefined;
  }
  if (!isOpen(name)) {
    stale.delete(name);
    return undefined;
  }
  return `window ${name} is a leftover of the failed row "${rowTitle}", which could not be closed; this row's window has another name (${name}-2, …)`;
}
