/**
 * @fileoverview All the rows of a Command Palette list that draws only the rows that fit its window (card #5297): the
 * rows it draws at its head, the rows it draws at its end after an ArrowUp from the first row, and the rows between them
 * reached by moving the focus down a window's worth at a time, each read overlapping the one before by a row.
 */

/** What a palette's list can be asked: the rows it draws now, and where its focus goes. */
export interface RowReader {
  /** The rows the list draws now, once they have settled. */
  read(): Promise<string[]>;
  /** Moves the focus down by `count` rows. */
  down(count: number): Promise<void>;
  /** Moves the focus up by one row, which from the first row is the last. */
  moveUp(): Promise<void>;
}

/** How many pages at most are read, so that a list that does not scroll as asked ends in an error. */
const MAX_PAGES = 200;

/** `first` followed by the rows of `second` after their longest overlap with its end, or none when they share no row. */
export function joinedAtOverlap(
  first: readonly string[],
  second: readonly string[],
): string[] | undefined {
  for (
    let shared = Math.min(first.length, second.length);
    shared >= 1;
    shared -= 1
  ) {
    if (
      first.slice(first.length - shared).join('\n') ===
      second.slice(0, shared).join('\n')
    ) {
      return [...first, ...second.slice(shared)];
    }
  }
  return undefined;
}

/** The rows of the list `reader` reads, the list that is drawn from its first row on and has its focus on it. */
export async function allRows(reader: RowReader): Promise<string[]> {
  const head = await reader.read();
  if (head.length === 0) {
    return head;
  }
  await reader.moveUp();
  const bottom = await reader.read();
  if (head.join('\n') === bottom.join('\n')) {
    // Every row fits the window: the end of the list is the head.
    return head;
  }
  let rows = head;
  let finished = joinedAtOverlap(rows, bottom);
  if (finished !== undefined) {
    return finished;
  }
  // From the last row one more down is the first, where the pages start.
  await reader.down(1);
  const back = await reader.read();
  if (back.join('\n') !== head.join('\n')) {
    throw new Error(
      `the palette's list did not return to its first row: it read ${JSON.stringify(back)} where it first read ${JSON.stringify(head)}`,
    );
  }
  for (let page = 0; page < MAX_PAGES; page += 1) {
    await reader.down(head.length - 1);
    const next = joinedAtOverlap(rows, await reader.read());
    if (next === undefined) {
      throw new Error(
        `a page of the palette's list shares no row with the rows read so far: ${JSON.stringify(rows)}`,
      );
    }
    if (page > 0 && next.length === rows.length) {
      throw new Error(
        `the palette's list did not scroll: the page read at ${String(page)} gave no new row after ${JSON.stringify(rows)}`,
      );
    }
    rows = next;
    finished = joinedAtOverlap(rows, bottom);
    if (finished !== undefined) {
      return finished;
    }
  }
  throw new Error(
    `the palette's list did not end within ${String(MAX_PAGES)} pages: ${JSON.stringify(rows)}`,
  );
}
