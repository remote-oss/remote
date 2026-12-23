import {deepStrictEqual} from 'node:assert';
import {keptArchiveHashesOf} from '../../src/transfer/kept-archive-hashes.ts';

/** The key a family keeps its hashes under. */
const KEPT_ARCHIVE_HASHES_KEY =
  'remote-oss.remote-containers.keptArchiveHashes';

/** A memento that holds `initial` under the hashes' key, and notes what it is given. */
function memento(initial: unknown): {
  get: (key: string) => unknown;
  update: (key: string, value: unknown) => Promise<void>;
  held: () => unknown;
} {
  let held = initial;
  return {
    get: key => (key === KEPT_ARCHIVE_HASHES_KEY ? held : undefined),
    update: (key, value) => {
      if (key === KEPT_ARCHIVE_HASHES_KEY) {
        held = value;
      }
      return Promise.resolve();
    },
    held: () => held,
  };
}

describe('the hashes of the kept server archives (card #4140)', () => {
  it('#4140 (b9f3c08): a recorded hash is read back by the archive’s path, and another path has none', async () => {
    const state = memento(undefined);
    const hashes = keptArchiveHashesOf(state, KEPT_ARCHIVE_HASHES_KEY);
    await hashes.record('/cache/one', 'aaaa');
    await hashes.record('/cache/two', 'bbbb');
    await hashes.record('/cache/one', 'cccc');
    deepStrictEqual(
      [hashes.read('/cache/one'), hashes.read('/cache/two'), hashes.read('/x')],
      ['cccc', 'bbbb', undefined],
    );
  });

  it('#4140 (b9f3c08): a state of another shape holds no hash, and the next record replaces it', async () => {
    const state = memento('text');
    const hashes = keptArchiveHashesOf(state, KEPT_ARCHIVE_HASHES_KEY);
    const before = hashes.read('/cache/one');
    await hashes.record('/cache/one', 'aaaa');
    deepStrictEqual(
      [before, state.held()],
      [undefined, {'/cache/one': 'aaaa'}],
    );
  });

  it('#4140 (b9f3c08): a recorded value that is not a text is no hash', () => {
    const hashes = keptArchiveHashesOf(
      memento({'/cache/one': 5}),
      KEPT_ARCHIVE_HASHES_KEY,
    );
    deepStrictEqual(hashes.read('/cache/one'), undefined);
  });

  it('#4140 (b9f3c08): a null state holds no hash', () => {
    deepStrictEqual(
      keptArchiveHashesOf(memento(null), KEPT_ARCHIVE_HASHES_KEY).read('/x'),
      undefined,
    );
  });
});
