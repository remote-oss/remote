/**
 * @fileoverview The Windows login wrapper on a Windows machine (card #3820): the arguments ssh is run with reach a probe
 * program byte for byte through Windows PowerShell, whatever quotes, backslashes, blanks, percent signs, equals signs or
 * non-ASCII text they hold, and the wrapper leaves the program's status and exits 0.
 */

import {deepStrictEqual} from 'node:assert';
import {runWrapper, WRAPPER_SHAPES} from 'lib-ssh/testing/wrapper-probe';

describe('the Windows login wrapper under Windows PowerShell (card #3820)', function () {
  this.timeout(120_000);

  before(function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
  });

  /** The wrapper's runs over every shape, with their results beside what they should be. */
  function roundTrips(constrained: boolean) {
    return {
      results: WRAPPER_SHAPES.map(([label, shape]) => [
        label,
        runWrapper('powershell.exe', shape, 7, constrained),
      ]),
      wanted: WRAPPER_SHAPES.map(([label, shape]) => [
        label,
        {received: shape, status: '7', error: null, exit: 0},
      ]),
    };
  }

  it('F-2308 AC-25 (c82-wrapper-argv): every shape of the arguments of ssh reaches the program as it was, and the status 7 is written before the wrapper exits 0', () => {
    const {results, wanted} = roundTrips(false);
    deepStrictEqual(results, wanted);
  });

  it('F-2308 AC-25 (c82-wrapper-constrained): the same in Constrained Language mode, which a locked-down client sets: no .NET call of the script is refused', () => {
    const {results, wanted} = roundTrips(true);
    deepStrictEqual(results, wanted);
  });
});
