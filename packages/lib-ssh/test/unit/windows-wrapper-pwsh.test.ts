import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {deepStrictEqual} from 'node:assert';
import {runWrapper, WRAPPER_SHAPES} from '../../src/testing/wrapper-probe.ts';
import {windowsWrapperCommand} from '../../src/terminal/windows-wrapper.ts';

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

  it('writes 127 and exits 0 when the program cannot be started', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'wrapper-'));
    try {
      const argvFile = path.join(folder, 'argv.json');
      const statusFile = path.join(folder, 'status');
      writeFileSync(argvFile, JSON.stringify(['no-such-program-here', '-T']));
      const finished = spawnSync(
        'pwsh',
        windowsWrapperCommand(argvFile, statusFile).shellArgs,
        {encoding: 'utf8'},
      );
      deepStrictEqual(
        [readFileSync(statusFile, 'utf8'), finished.status],
        ['127', 0],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
