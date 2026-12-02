import {deepStrictEqual} from 'node:assert';
import {
  commandListed,
  type ListingOptions,
  settledListing,
} from '../tests/acceptance/windows/palette-wait.ts';

const KILL = 'Terminal: Kill the Active Terminal';
const RECENT = ['Terminal: Create New Terminal', 'View: Toggle Panel'];

/** The options of a row, with a pause that waits for nothing and the rule that a row names the kill command. */
function optionsOf(overrides: Partial<ListingOptions> = {}): ListingOptions {
  return {
    steadyReads: 3,
    maxReads: 20,
    listed: labels => commandListed(labels, KILL),
    pause: () => Promise.resolve(),
    ...overrides,
  };
}

/** A read that gives each of `reads` in turn and then the last one again, and counts its calls. */
function readsOf(reads: readonly string[][]): {
  read: () => Promise<string[]>;
  calls: () => number;
} {
  let calls = 0;
  return {
    read: () => {
      const labels = reads[Math.min(calls, reads.length - 1)] ?? [];
      calls += 1;
      return Promise.resolve(labels);
    },
    calls: () => calls,
  };
}

describe('when the Command Palette has listed the command (card #3183)', () => {
  it('#3183: a row names the command when its label holds the typed text, whatever the case', () => {
    deepStrictEqual(
      [
        commandListed([KILL], KILL),
        commandListed(['Remote Explorer: Open Web UI'], 'open web ui'),
        commandListed(RECENT, KILL),
        commandListed([], KILL),
      ],
      [true, true, false, false],
    );
  });

  it('#3183: a palette that lists the command at once settles after three equal reads', async () => {
    const reads = readsOf([[KILL]]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 4],
    );
  });

  it('#3183: a palette that lists nothing for a second and then the command is waited for, not taken for settled when empty', async () => {
    const reads = readsOf([[], [], [], [], [], [], [KILL]]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 10],
    );
  });

  it('#3183: a palette that still lists what it listed before the typing is waited for until the command comes', async () => {
    const reads = readsOf([RECENT, RECENT, RECENT, RECENT, RECENT, [KILL]]);
    deepStrictEqual(
      [await settledListing(reads.read, optionsOf()), reads.calls()],
      [{labels: [KILL], listed: true}, 9],
    );
  });

  it('#3183: a palette that never lists the command gives its last rows and says it did not, after the reads it was given', async () => {
    const reads = readsOf([RECENT]);
    deepStrictEqual(
      [
        await settledListing(reads.read, optionsOf({maxReads: 7})),
        reads.calls(),
      ],
      [{labels: RECENT, listed: false}, 7],
    );
  });

  it('#3183: a caller that wants no particular row gets the rows once they settle, as before', async () => {
    const reads = readsOf([[], RECENT]);
    deepStrictEqual(
      await settledListing(reads.read, optionsOf({listed: () => true})),
      {labels: RECENT, listed: true},
    );
  });
});
