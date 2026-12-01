import {deepStrictEqual} from 'node:assert';
import {
  configuringOnlyAtTheEnd,
  dialogComesAtOnce,
  toastBrief,
} from '../tests/acceptance/windows/sample-bounds.ts';

/** The flags a string of 0s and 1s says: a 1 is a sample that showed Configuring. */
function runOf(text: string): boolean[] {
  return Array.from(text, each => each === '1');
}

describe('the bounds of rows that the engine speed moves (card #3517)', () => {
  it('#3517: S087 of a reuse is brief under 1.5 s where the row was written, and on macOS when it outstays the connect by under 0.8 s', () => {
    deepStrictEqual(
      [
        toastBrief(789, 692, 'linux'),
        toastBrief(1499, 692, 'linux'),
        toastBrief(1500, 692, 'linux'),
        toastBrief(1500, 692, 'win32'),
        toastBrief(5189, 5753, 'darwin'),
        toastBrief(10837, 11412, 'darwin'),
        toastBrief(6552, 5753, 'darwin'),
        toastBrief(6553, 5753, 'darwin'),
        toastBrief(5200, 5753, 'linux'),
        toastBrief(1000, 100, 'darwin'),
      ],
      [true, true, false, false, true, true, true, false, false, false],
    );
  });

  it('#3517: the dialog of a failing configuration comes at once within 1.5 s where the row was written, and on macOS before half of the shortest case that retries', () => {
    deepStrictEqual(
      [
        dialogComesAtOnce(205, [6061, 6066], 'linux'),
        dialogComesAtOnce(1500, [6061], 'linux'),
        dialogComesAtOnce(1501, [6061], 'linux'),
        dialogComesAtOnce(4251, [36213, 36889], 'darwin'),
        dialogComesAtOnce(4649, [37112, 37142], 'darwin'),
        dialogComesAtOnce(18106, [36213], 'darwin'),
        dialogComesAtOnce(18107, [36213], 'darwin'),
        dialogComesAtOnce(36000, [36213, 36889], 'darwin'),
        dialogComesAtOnce(4251, [], 'darwin'),
        dialogComesAtOnce(4251, [36213], 'linux'),
      ],
      [true, true, false, true, true, true, false, false, false, false],
    );
  });

  it('#3517: Configuring shows only at the end of Opening Remote..., and on macOS one trailing sample without it is allowed', () => {
    deepStrictEqual(
      [
        configuringOnlyAtTheEnd(runOf('00000'), 'linux'),
        configuringOnlyAtTheEnd(runOf('0000011'), 'linux'),
        configuringOnlyAtTheEnd(runOf('0101'), 'linux'),
        configuringOnlyAtTheEnd(runOf('11'), 'linux'),
        configuringOnlyAtTheEnd([], 'linux'),
        configuringOnlyAtTheEnd(runOf('0000000000001110'), 'linux'),
        configuringOnlyAtTheEnd(runOf('0000000000001110'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('0000000000011'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('0010'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('01001'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('011010'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('1110'), 'darwin'),
        configuringOnlyAtTheEnd(runOf('00100'), 'win32'),
      ],
      [
        true,
        true,
        false,
        false,
        false,
        false,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
      ],
    );
  });
});
