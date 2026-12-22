import {deepStrictEqual} from 'node:assert';
import {
  markStale,
  staleFailure,
} from '../tests/acceptance/windows/stale-windows.ts';

describe('the leftover windows of failed rows (card #5196)', () => {
  it('#5196: a marked name that is still open gives the failure, naming the window and the row', () => {
    markStale('base', 'c153-fork');
    deepStrictEqual(
      staleFailure('base', () => true),
      'window base is a leftover of the failed row "c153-fork", which could not be closed; this row\'s window has another name (base-2, …)',
    );
  });

  it('#5196: once the window is closed the name gives nothing and is forgotten', () => {
    markStale('gone', 'c153-fork');
    deepStrictEqual(
      [staleFailure('gone', () => false), staleFailure('gone', () => true)],
      [undefined, undefined],
    );
  });

  it('#5196: a name that was never marked gives nothing', () => {
    deepStrictEqual(
      staleFailure('never-marked', () => true),
      undefined,
    );
  });
});
