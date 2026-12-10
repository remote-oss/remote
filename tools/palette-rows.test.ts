import {deepStrictEqual} from 'node:assert';
import {
  allRows,
  joinedAtOverlap,
  type RowReader,
} from '../tests/acceptance/windows/palette-rows.ts';

/** The labels `row 1` to `row <count>`. */
function labelsOf(count: number): string[] {
  return Array.from(
    {length: count},
    (item, index) => `row ${String(index + 1)}`,
  );
}

/**
 * A list of `labels` that draws `window` rows, with a focus that scrolls the drawn rows as the editor's does: they stay
 * while the focus is among them, and move by the fewest rows that show it; the focus wraps at both ends.
 */
function listOf(
  labels: readonly string[],
  window: number,
): {reader: RowReader; moves: string[]} {
  const moves: string[] = [];
  let focus = 0;
  let first = 0;
  function focusAt(target: number): void {
    focus = (target + labels.length) % labels.length;
    if (focus < first) {
      first = focus;
    } else if (focus >= first + window) {
      first = focus - window + 1;
    }
  }
  const reader: RowReader = {
    read: () => Promise.resolve(labels.slice(first, first + window)),
    down: count => {
      moves.push(`down ${String(count)}`);
      for (let step = 0; step < count; step += 1) {
        focusAt(focus + 1);
      }
      return Promise.resolve();
    },
    moveUp: () => {
      moves.push('moveUp');
      focusAt(focus - 1);
      return Promise.resolve();
    },
  };
  return {reader, moves};
}

describe('all the rows of a palette list that draws only the rows that fit (card #5297)', () => {
  it('a list that fits the window is its top read, after one ArrowUp', async () => {
    const {reader, moves} = listOf(labelsOf(7), 13);
    deepStrictEqual([await allRows(reader), moves], [labelsOf(7), ['moveUp']]);
  });

  it('an empty list is empty and moves nothing', async () => {
    const {reader, moves} = listOf([], 13);
    deepStrictEqual([await allRows(reader), moves], [[], []]);
  });

  it('a list whose top and end reads overlap is joined at once, with no paging', async () => {
    const {reader, moves} = listOf(labelsOf(20), 13);
    deepStrictEqual([await allRows(reader), moves], [labelsOf(20), ['moveUp']]);
  });

  it('a list of 27 rows in a window of 13, whose top and end reads share no row, is read whole by paging down', async () => {
    const {reader} = listOf(labelsOf(27), 13);
    deepStrictEqual(await allRows(reader), labelsOf(27));
  });

  it('lists of every length from 1 to 80 in windows of 3 to 14 are read whole', async () => {
    const wrong: string[] = [];
    for (let window = 3; window <= 14; window += 1) {
      for (let count = 1; count <= 80; count += 1) {
        const {reader} = listOf(labelsOf(count), window);
        const rows = await allRows(reader);
        if (rows.join('\n') !== labelsOf(count).join('\n')) {
          wrong.push(`${String(count)} in ${String(window)}`);
        }
      }
    }
    deepStrictEqual(wrong, []);
  });

  /** The message of the error `allRows` ends in over a reader whose reads are `reads` in turn (the last repeating), or `no error`. */
  async function failureOver(reads: string[][]): Promise<string> {
    let call = 0;
    const reader: RowReader = {
      read: () =>
        Promise.resolve(reads[Math.min(call++, reads.length - 1)] ?? []),
      down: () => Promise.resolve(),
      moveUp: () => Promise.resolve(),
    };
    try {
      await allRows(reader);
      return 'no error';
    } catch (caught) {
      return caught instanceof Error ? caught.message : String(caught);
    }
  }

  it('a list that does not return to its first row, one that shares no row with a page, and one that does not scroll end in an error that names what was read', async () => {
    const labels = labelsOf(40);
    const head = labels.slice(0, 13);
    const end = labels.slice(27);
    deepStrictEqual(
      [
        await failureOver([head, end, end]),
        await failureOver([head, end, head, labels.slice(20, 33)]),
        await failureOver([head, end, head, head, head]),
      ].map(message => message.split(':')[0]),
      [
        "the palette's list did not return to its first row",
        "a page of the palette's list shares no row with the rows read so far",
        "the palette's list did not scroll",
      ],
    );
  });

  it('two reads join at their longest overlap, and share nothing when they share no row', () => {
    deepStrictEqual(
      [
        joinedAtOverlap(['a', 'b', 'c'], ['b', 'c', 'd']),
        joinedAtOverlap(['a', 'b'], ['b']),
        joinedAtOverlap(['a', 'b'], ['c', 'd']),
      ],
      [['a', 'b', 'c', 'd'], ['a', 'b'], undefined],
    );
  });
});
