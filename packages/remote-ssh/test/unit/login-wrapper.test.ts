import {deepStrictEqual} from 'node:assert';
import {
  type LoginWrapperWorld,
  runLoginWrapper,
} from '../../src/login-wrapper.ts';

/** A world whose program ends as `ending` tells, or cannot be started, and that records what the wrapper did. */
function worldOf(
  ending: {code: number | null; signal: string | null} | 'fails',
) {
  const seen: string[] = [];
  const world: LoginWrapperWorld = {
    ignoreInterrupt: () => {
      seen.push('ignore interrupt');
    },
    start: (program, programArguments, ended, failed) => {
      seen.push(`run ${[program, ...programArguments].join(' ')}`);
      if (ending === 'fails') {
        failed();
      } else {
        ended(ending.code, ending.signal);
      }
    },
    writeStatus: (file, status) => {
      seen.push(`status ${file} ${String(status)}`);
    },
    exit: code => {
      seen.push(`exit ${String(code)}`);
    },
  };
  return {world, seen};
}

describe('the login terminal’s wrapper on Windows (card #3820)', () => {
  it('ignores the interrupt, runs the program with its arguments, writes its status and exits 0', () => {
    const {world, seen} = worldOf({code: 255, signal: null});
    runLoginWrapper(['/t/status', 'ssh', '-T', 'host'], world);
    deepStrictEqual(seen, [
      'ignore interrupt',
      'run ssh -T host',
      'status /t/status 255',
      'exit 0',
    ]);
  });

  it('tells the status 0 of a program that ends well', () => {
    const {world, seen} = worldOf({code: 0, signal: null});
    runLoginWrapper(['/t/status', 'ssh'], world);
    deepStrictEqual(seen.slice(-2), ['status /t/status 0', 'exit 0']);
  });

  it('tells 128 and the number of the signal that ended the program', () => {
    const {world, seen} = worldOf({code: null, signal: 'SIGINT'});
    runLoginWrapper(['/t/status', 'ssh'], world);
    deepStrictEqual(seen.slice(-2), ['status /t/status 130', 'exit 0']);
  });

  it('tells 255 of a program that ends with neither a code nor a known signal', () => {
    const {world, seen} = worldOf({code: null, signal: 'SIGNONE'});
    runLoginWrapper(['/t/status', 'ssh'], world);
    deepStrictEqual(seen.slice(-2), ['status /t/status 255', 'exit 0']);
  });

  it('tells 127 of a program that cannot be started, and exits 0', () => {
    const {world, seen} = worldOf('fails');
    runLoginWrapper(['/t/status', 'nosuch'], world);
    deepStrictEqual(seen.slice(-2), ['status /t/status 127', 'exit 0']);
  });

  it('exits 2 and runs nothing when it is given no file or no program', () => {
    const lacking = worldOf({code: 0, signal: null});
    runLoginWrapper(['/t/status'], lacking.world);
    const empty = worldOf({code: 0, signal: null});
    runLoginWrapper([], empty.world);
    deepStrictEqual([lacking.seen, empty.seen], [['exit 2'], ['exit 2']]);
  });
});
