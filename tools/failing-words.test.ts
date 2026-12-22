import {deepStrictEqual} from 'node:assert';
import {failingWordIn} from '../tests/acceptance/windows/failing-words.ts';

describe('the failing words of a notification (card #3602)', () => {
  it('#3602: a failing word is found whatever its case, at the start of a sentence too', () => {
    deepStrictEqual(
      [
        failingWordIn('Failed to refresh the hosts'),
        failingWordIn('the refresh failed'),
        failingWordIn('Error: boom'),
        failingWordIn('A host was Not Found'),
      ],
      ['failed', 'failed', 'error', 'not found'],
    );
  });

  it('#3602: a text without a failing word has none', () => {
    deepStrictEqual(
      [failingWordIn(''), failingWordIn('Refreshed 3 hosts')],
      [undefined, undefined],
    );
  });
});
