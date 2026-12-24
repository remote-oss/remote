/**
 * @fileoverview The Windows login wrapper on a Windows machine (card #3820): the arguments ssh is run with reach a probe
 * program byte for byte through Windows PowerShell, whatever quotes, backslashes, blanks, percent signs, equals signs or
 * non-ASCII text they hold, and the wrapper leaves the program's status and exits 0.
 */

import {deepStrictEqual} from 'node:assert';
import {
  runWrapper,
  runWrapperOver,
  WRAPPER_SHAPES,
} from 'lib-ssh/testing/wrapper-probe';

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

  /** The wrapper's status for each of 0, 7 and 255, over a program that exits at once (cmd.exe, gone before the wait starts) and over a node probe, in each mode. */
  function statuses() {
    const results: Array<
      [string, string | null, string | null, number | null]
    > = [];
    const wanted: Array<[string, string | null, string | null, number | null]> =
      [];
    for (const constrained of [false, true]) {
      for (const code of [0, 7, 255]) {
        const early = runWrapperOver(
          'powershell.exe',
          [
            process.env.ComSpec ?? 'cmd.exe',
            '/d',
            '/c',
            `exit ${String(code)}`,
          ],
          constrained,
        );
        const probe = runWrapper('powershell.exe', ['x'], code, constrained);
        for (const [label, result] of [
          ['early exit', early],
          ['node probe', probe],
        ] as const) {
          results.push([
            `${label} ${String(code)}${constrained ? ' constrained' : ''}`,
            result.status,
            result.error,
            result.exit,
          ]);
          wanted.push([
            `${label} ${String(code)}${constrained ? ' constrained' : ''}`,
            String(code),
            null,
            0,
          ]);
        }
      }
    }
    return {results, wanted};
  }

  it('F-2308 AC-25 (c5971-wrapper-statuses): the status 0, 7 or 255 of a program that exits before the wrapper waits, and of a slower one, is written and the wrapper exits 0, in both modes', () => {
    const {results, wanted} = statuses();
    deepStrictEqual(results, wanted);
  });

  it('F-2308 AC-25 (c5971-wrapper-cut-short): an argument file cut short or empty starts no program, and the wrapper writes 127 with the error and exits 0, in both modes', () => {
    const results = [false, true].flatMap(constrained =>
      [(text: string) => text.slice(0, -1), () => ''].map(damaged =>
        runWrapper('powershell.exe', ['x'], 0, constrained, damaged),
      ),
    );
    deepStrictEqual(
      results,
      results.map(() => ({
        received: null,
        status: '127',
        error: 'the argument file is empty or cut short',
        exit: 0,
      })),
    );
  });
});
