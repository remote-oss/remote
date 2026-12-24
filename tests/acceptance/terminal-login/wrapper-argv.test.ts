/**
 * @fileoverview The Windows login terminal's script on a Windows machine (card #3820, card #5971): the arguments ssh is
 * run with reach a probe program byte for byte through the operating system's own quoting, whatever quotes, backslashes,
 * blanks, percent signs, equals signs or non-ASCII text they hold, the program's environment lacks the editor's
 * run-as-Node variable, and the script leaves the program's status and exits 0.
 */

import {deepStrictEqual} from 'node:assert';
import {
  runWrapper,
  runWrapperOver,
  WRAPPER_SHAPES,
} from 'lib-ssh/testing/wrapper-probe';

describe('the Windows login terminal’s script under the editor’s Node (card #3820)', function () {
  this.timeout(120_000);

  before(function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
  });

  it('F-2308 AC-25 (c82-wrapper-argv): every shape of the arguments of ssh reaches the program as it was, with no run-as-Node variable in its environment, and the status 7 is written before the script exits 0', () => {
    deepStrictEqual(
      WRAPPER_SHAPES.map(([label, shape]) => [label, runWrapper(shape, 7)]),
      WRAPPER_SHAPES.map(([label, shape]) => [
        label,
        {received: shape, variables: [], status: '7', error: null, exit: 0},
      ]),
    );
  });

  it('F-2308 AC-25 (c5971-wrapper-statuses): the status 0, 7 or 255 of a program that exits at once (cmd.exe), and of a slower one, is written and the script exits 0', () => {
    const results: Array<
      [string, string | null, string | null, number | null]
    > = [];
    const wanted: Array<[string, string | null, string | null, number | null]> =
      [];
    for (const code of [0, 7, 255]) {
      const early = runWrapperOver([
        process.env.ComSpec ?? 'cmd.exe',
        '/d',
        '/c',
        `exit ${String(code)}`,
      ]);
      const probe = runWrapper(['x'], code);
      for (const [label, result] of [
        ['early exit', early],
        ['node probe', probe],
      ] as const) {
        results.push([
          `${label} ${String(code)}`,
          result.status,
          result.error,
          result.exit,
        ]);
        wanted.push([`${label} ${String(code)}`, String(code), null, 0]);
      }
    }
    deepStrictEqual(results, wanted);
  });

  it('F-2308 AC-25 (c5971-wrapper-cut-short): an argument file cut short or empty starts no program, and the script writes 127 with the error and exits 0', () => {
    const results = [(text: string) => text.slice(0, -1), () => ''].map(
      damaged => runWrapper(['x'], 0, damaged),
    );
    deepStrictEqual(
      results,
      results.map(() => ({
        received: null,
        variables: null,
        status: '127',
        error: 'the argument file is empty or cut short',
        exit: 0,
      })),
    );
  });
});
