import {deepStrictEqual} from 'node:assert';
import {
  containerCanonicalOf,
  dropTrusted,
  recordTrusted,
  trustedContainerOf,
} from '../../src/connect/container-trust.ts';
import type {IntentMemento} from '../../src/state/timed-store.ts';

/** A store holding `stored` under the record's key, and the writes made to it. */
function storeOf(stored: unknown): {
  memento: IntentMemento;
  writes: unknown[];
} {
  const writes: unknown[] = [];
  let value = stored;
  return {
    memento: {
      get: key => (key === 'trustedContainers' ? value : undefined),
      update: (key, next) => {
        writes.push({[key]: next});
        value = next;
        return Promise.resolve();
      },
    },
    writes,
  };
}

describe('the trusted container record (card #4421)', () => {
  it('F-0411 AC-10: a container trusted for a payload replaces the one recorded for it before, and keeps the others', async () => {
    const {memento, writes} = storeOf({earlier: 'p1', other: 'p2'});
    await recordTrusted(memento, 'latest', 'p1');
    deepStrictEqual(
      [writes, trustedContainerOf(memento, 'p1')],
      [[{trustedContainers: {other: 'p2', latest: 'p1'}}], 'latest'],
    );
  });

  it('F-0411 AC-10: dropping a payload removes its containers only, and a store with none for it is not written', async () => {
    const {memento, writes} = storeOf({first: 'p1', other: 'p2'});
    await dropTrusted(memento, 'p1');
    await dropTrusted(memento, 'p1');
    deepStrictEqual(
      [writes, trustedContainerOf(memento, 'p1')],
      [[{trustedContainers: {other: 'p2'}}], undefined],
    );
  });

  it('F-0411 AC-10: a store that holds no record, a list, or entries that are not payloads trusts nothing', () => {
    deepStrictEqual(
      [undefined, null, ['p1'], {first: 1}].map(stored =>
        trustedContainerOf(storeOf(stored).memento, 'p1'),
      ),
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-0411 AC-10: the canonical URI names the container by its id and holds the container path only', () => {
    deepStrictEqual(containerCanonicalOf('c0ffee', '/tmp'), {
      scheme: 'dev-container-trust',
      authority: 'c0ffee',
      path: '/tmp',
    });
  });
});
