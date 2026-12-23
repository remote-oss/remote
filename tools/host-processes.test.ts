import {deepStrictEqual} from 'node:assert';
import {
  idsHoldingInOrder,
  processIdsHolding,
} from '../tests/acceptance/windows/host-processes.ts';
import type {HostProcess} from '../tests/acceptance/windows/process-table.ts';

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

describe("the processes whose command line holds a path and what follows it, pgrep's place on Windows (athena's ruling on #5197, Q5)", () => {
  /** A process of the table, with the command line `commandLine`. */
  function running(processId: string, commandLine: string): HostProcess {
    return {processId, parentId: '1', commandLine, created: ''};
  }
  const table = [
    running(
      '20',
      '"C:\\Run\\VSCodium.exe" C:\\Run\\extensions\\remote-oss.remote-ssh\\out\\connection-helper.js',
    ),
    running('21', 'node /run/extensions/x/connection-helper.js'),
    running('22', 'connection-helper.js C:\\Run\\extensions\\'),
    running('23', 'ssh -F C:\\Run\\c2601.config harness'),
  ];

  it('finds the fragments in order, in either slash form and case, and leaves out the given process', () => {
    deepStrictEqual(
      [
        idsHoldingInOrder(
          table,
          ['c:/run/extensions/', 'connection-helper'],
          0,
        ),
        idsHoldingInOrder(table, ['/run/extensions/', 'connection-helper'], 20),
        idsHoldingInOrder(table, ['C:\\Run\\c2601.config'], 0),
        idsHoldingInOrder(table, ['absent'], 0),
      ],
      [[20], [21], [23], []],
    );
  });
});
