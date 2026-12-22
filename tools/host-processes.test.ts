import {deepStrictEqual} from 'node:assert';
import {processIdsHolding} from '../tests/acceptance/windows/host-processes.ts';

describe('processIdsHolding (#2828)', () => {
  const listing = [
    '10\tdocker build --tag vsc-c67-close-local-abc C:\\Users\\r\\work',
    '11\tnode runner.ts',
    '12\tdocker build C:/Users/R/work --tag other',
    'not a row',
    '',
  ].join('\n');

  it('#2828: the ids whose command line holds the needle, in either slash form and case, except the given one', () => {
    deepStrictEqual(
      [
        processIdsHolding(listing, 'vsc-c67-close-local', 99),
        processIdsHolding(listing, 'c:\\users\\r\\WORK', 12),
        processIdsHolding(listing, 'c:/users/r/work', 10),
      ],
      [[10], [10], [12]],
    );
  });

  it('#2828: none when no command line holds it', () => {
    deepStrictEqual(processIdsHolding(listing, 'absent', 99), []);
  });
});
