import {deepStrictEqual} from 'node:assert';
import {parentEnded, processRuns} from '../../src/cli/parent-watch.ts';

/** A signal that fails with `code`, as the system's does for a process that is gone or not the caller's. */
function failingWith(code: string): (processId: number, signal: 0) => never {
  return () => {
    throw Object.assign(new Error(code), {code});
  };
}

describe('whether the process that started the CLI has ended (card #3504)', () => {
  it('#3504: on POSIX the parent has ended when the CLI’s parent id changed, whatever runs', () => {
    deepStrictEqual(
      [
        parentEnded(true, 100, 100, () => false),
        parentEnded(true, 100, 1, () => true),
      ],
      [false, true],
    );
  });

  it('#3504: on Windows, which keeps the parent id, the parent has ended when that process no longer runs', () => {
    const asked: number[] = [];
    deepStrictEqual(
      [
        parentEnded(false, 100, 100, processId => {
          asked.push(processId);
          return true;
        }),
        parentEnded(false, 100, 100, () => false),
        asked,
      ],
      [false, true, [100]],
    );
  });

  it('#3504: a process runs when a signal 0 reaches it, or when the system refuses it as another user’s', () => {
    deepStrictEqual(
      [
        processRuns(100, () => true),
        processRuns(100, failingWith('EPERM')),
        processRuns(100, failingWith('ESRCH')),
        processRuns(process.pid),
      ],
      [true, true, false, true],
    );
  });
});
