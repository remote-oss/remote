import {deepStrictEqual} from 'node:assert';
import {
  commandListed,
  filteredBy,
  type Listing,
  type ListingOptions,
  settledListing,
} from '../tests/acceptance/windows/palette-wait.ts';

const KILL = 'Terminal: Kill the Active Terminal';
const RECENT = ['Terminal: Create New Terminal', KILL, 'View: Toggle Panel'];

/** A listing of `labels` whose row `focused` is focused. */
function listing(
  labels: readonly string[],
  focused?: string,
  inputHeld = true,
): Listing {
  return {labels, focused, inputHeld};
}

/** The listing of a palette that has not filtered yet: the recent commands, the first of them focused, the kill one second. */
const STALE = listing(RECENT, RECENT[0]);

/** The listing of the filtered palette: the kill command alone, focused. */
const FILTERED = listing([KILL], KILL);

/** The options of a row, with a pause that waits for nothing and the rule that the focused row names the kill command. */
function optionsOf(overrides: Partial<ListingOptions> = {}): ListingOptions {
  return {
    steadyReads: 3,
    maxReads: 20,
    listed: each => commandListed(each, KILL),
    pause: () => Promise.resolve(),
    ...overrides,
  };
}

/** A read that gives each of `reads` in turn and then the last one again, and counts its calls. */
function readsOf(reads: readonly Listing[]): {
  read: () => Promise<Listing>;
  calls: () => number;
} {
  let calls = 0;
  return {
    read: () => {
      const each = reads[Math.min(calls, reads.length - 1)] ?? listing([]);
      calls += 1;
      return Promise.resolve(each);
    },
    calls: () => calls,
  };
}

describe('when the Command Palette has listed the command (card #3183)', () => {
  it('#3183: the focused row names the command when its label holds the typed text, whatever the case', () => {
    deepStrictEqual(
      [
        commandListed(FILTERED, KILL),
        commandListed(
          listing(
            ['Remote Explorer: Open Web UI'],
            'Remote Explorer: Open Web UI',
          ),
          'open web ui',
        ),
        commandListed(listing([KILL]), KILL),
        commandListed(listing([]), KILL),
      ],
      [true, true, false, false],
    );
  });

  it('#3183: a command listed below another focused row is not named: Enter would run the focused one', () => {
    deepStrictEqual(commandListed(STALE, KILL), false);
  });

  it('#3183: a palette that lists the command at once settles after three equal reads', async () => {
    const reads = readsOf([FILTERED]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 4],
    );
  });

  it('#3183: a palette that lists nothing for a while and then the command is waited for, not taken for settled when empty', async () => {
    const reads = readsOf([
      listing([]),
      listing([]),
      listing([]),
      listing([]),
      listing([]),
      listing([]),
      FILTERED,
    ]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 10],
    );
  });

  it('#3183: a stale listing that holds the command below another focused row is waited past until the filtered listing focuses it', async () => {
    const reads = readsOf([STALE, STALE, STALE, STALE, STALE, FILTERED]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 9],
    );
  });

  it('#3183: the same rows with the focus moved onto the command are not settled until the focus holds', async () => {
    const reads = readsOf([
      listing(RECENT, RECENT[0]),
      listing(RECENT, KILL),
      listing(RECENT, KILL),
      listing(RECENT, KILL),
    ]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: RECENT, listed: true}, 5],
    );
  });

  it('#3183: a palette that never focuses the command gives its last rows and says it did not, after the reads it was given', async () => {
    const reads = readsOf([STALE]);
    deepStrictEqual(
      [
        await settledListing(reads.read, optionsOf({maxReads: 7})),
        reads.calls(),
      ],
      [{labels: RECENT, listed: false}, 7],
    );
  });

  it('#3183: a caller that wants no particular row gets an empty palette that stays empty after exactly three reads', async () => {
    const reads = readsOf([listing([])]);
    deepStrictEqual(
      [
        await settledListing(reads.read, optionsOf({listed: () => true})),
        reads.calls(),
      ],
      [{labels: [], listed: true}, 3],
    );
  });

  it('#3183: a caller that wants no particular row gets the rows once they settle, as before', async () => {
    const reads = readsOf([listing([]), STALE]);
    deepStrictEqual(
      await settledListing(reads.read, optionsOf({listed: () => true})),
      {labels: RECENT, listed: true},
    );
  });
});

describe('when the Command Palette has filtered, for an absence read (card #3751)', () => {
  const NO_MATCH = listing(['No matching commands'], 'No matching commands');
  const NOT_YET = listing([]);
  const BASELINE = listing(RECENT, RECENT[0]);
  const FUZZY = listing(['Terminal: Create New Terminal'], 'x');

  it('#3751: rows that are no longer the baseline mean a filtered palette, the row that says nothing matches, fuzzy matches and no row at all among them; the baseline itself, rows read before the input held the text and an empty baseline do not', () => {
    deepStrictEqual(
      [
        filteredBy(FILTERED, BASELINE),
        filteredBy(NO_MATCH, BASELINE),
        filteredBy(FUZZY, BASELINE),
        filteredBy(listing([]), BASELINE),
        filteredBy(BASELINE, BASELINE),
        filteredBy(listing(RECENT), BASELINE),
        filteredBy(listing([], undefined, false), BASELINE),
        filteredBy(listing(['x'], 'x', false), BASELINE),
        filteredBy(BASELINE, NOT_YET),
        filteredBy(NO_MATCH, NOT_YET),
      ],
      [true, true, true, true, false, false, false, false, false, false],
    );
  });

  it('#3751: the baseline is read once the palette lists rows: an undrawn palette that reads empty three times is waited past', async () => {
    const reads = readsOf([NOT_YET, NOT_YET, NOT_YET, BASELINE]);
    deepStrictEqual(
      [
        await settledListing(
          reads.read,
          optionsOf({listed: each => each.labels.length > 0}),
        ),
        reads.calls(),
      ],
      [{labels: RECENT, listed: true}, 7],
    );
  });

  it('#3751: an absence is not read from what the palette listed before the typing: it is waited for until the rows change', async () => {
    const reads = readsOf([
      BASELINE,
      BASELINE,
      BASELINE,
      BASELINE,
      BASELINE,
      NO_MATCH,
    ]);
    deepStrictEqual(
      [
        await settledListing(
          reads.read,
          optionsOf({
            listed: each => filteredBy(each, BASELINE),
          }),
        ),
        reads.calls(),
      ],
      [{labels: ['No matching commands'], listed: true}, 9],
    );
  });

  it('#3751: a palette that stays on the baseline is given up on, not taken for one without the command', async () => {
    const reads = readsOf([BASELINE]);
    deepStrictEqual(
      (
        await settledListing(
          reads.read,
          optionsOf({
            maxReads: 6,
            listed: each => filteredBy(each, BASELINE),
          }),
        )
      ).listed,
      false,
    );
  });
});
