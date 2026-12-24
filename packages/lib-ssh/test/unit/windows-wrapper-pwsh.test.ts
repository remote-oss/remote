import {deepStrictEqual} from 'node:assert';
import {
  runWrapper,
  runWrapperOver,
  WRAPPER_SHAPES,
} from '../../src/testing/wrapper-probe.ts';

describe('the Windows login wrapper script, run under pwsh (card #3820)', function () {
  this.timeout(60_000);

  for (const [label, shape] of WRAPPER_SHAPES) {
    it(`gives the program ${label} as they were, byte for byte, and writes its status 7 before exiting 0`, () => {
      deepStrictEqual(runWrapper('pwsh', shape, 7), {
        received: shape,
        status: '7',
        error: null,
        exit: 0,
      });
    });
  }

  it('does the same in Constrained Language mode: the status is written and the arguments reach the program', () => {
    const shape = WRAPPER_SHAPES[0]?.[1] ?? [];
    deepStrictEqual(runWrapper('pwsh', shape, 7, true), {
      received: shape,
      status: '7',
      error: null,
      exit: 0,
    });
  });

  it('writes the status 0 of a program that ends well, and runs it with no arguments', () => {
    deepStrictEqual(runWrapper('pwsh', [], 0), {
      received: [],
      status: '0',
      error: null,
      exit: 0,
    });
  });

  for (const [label, damaged] of [
    [
      'cut short, with no NUL after its last argument',
      (text: string) => text.slice(0, -1),
    ],
    ['empty', () => ''],
  ] as const) {
    it(`starts no program and writes 127 with the error and exits 0 when the argument file is ${label} (c5971-file-damaged)`, () => {
      deepStrictEqual(runWrapper('pwsh', ['x'], 0, false, damaged), {
        received: null,
        status: '127',
        error: 'the argument file is empty or cut short',
        exit: 0,
      });
    });
  }

  it('writes 127 and exits 0 when the program cannot be started', () => {
    const {status, exit} = runWrapperOver('pwsh', [
      'no-such-program-here',
      '-T',
    ]);
    deepStrictEqual([status, exit], ['127', 0]);
  });
});
