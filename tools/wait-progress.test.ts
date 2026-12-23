import {deepStrictEqual} from 'node:assert/strict';
import {describe, it} from 'mocha';
import {
  PROGRESS_MILLISECONDS,
  progressStepOf,
  type WaitProgress,
} from '../tests/acceptance/windows/wait-progress.ts';

describe('the progress line of a wait for a window to connect to its container (card #5400)', () => {
  const GROWN_LOG = ['Pulling the image', '75256935197e: Pull complete'];
  const BEGAN: WaitProgress = {length: 1, reportedAt: 1000, startedAt: 1000};

  it('a log that has grown, and the interval passed since the last report, gives one line with the seconds since the wait began and the log’s last line', () => {
    deepStrictEqual(
      progressStepOf('c-branch', GROWN_LOG, BEGAN, 1000 + PROGRESS_MILLISECONDS)
        .line,
      'acceptance: waiting for c-branch to connect (300 s): 75256935197e: Pull complete\n',
    );
  });

  it('a log that has not grown gives no line, however long the wait', () => {
    deepStrictEqual(
      progressStepOf(
        'c-branch',
        GROWN_LOG,
        {...BEGAN, length: 2},
        1000 + 3 * PROGRESS_MILLISECONDS,
      ).line,
      undefined,
    );
  });

  it('a log that has grown, with the interval not yet passed since the last report, gives no line', () => {
    deepStrictEqual(
      progressStepOf(
        'c-branch',
        GROWN_LOG,
        BEGAN,
        1000 + PROGRESS_MILLISECONDS - 1,
      ).line,
      undefined,
    );
  });

  it('an empty log gives no line', () => {
    deepStrictEqual(
      progressStepOf('c-branch', [], BEGAN, 1000 + PROGRESS_MILLISECONDS).line,
      undefined,
    );
  });

  it('a line moves the report to the log’s length and the time, and keeps the start of the wait', () => {
    deepStrictEqual(
      progressStepOf('c-branch', GROWN_LOG, BEGAN, 1000 + PROGRESS_MILLISECONDS)
        .progress,
      {length: 2, reportedAt: 301000, startedAt: 1000},
    );
  });

  it('the seconds count from the start of the wait, not from the last report', () => {
    deepStrictEqual(
      progressStepOf(
        'c-branch',
        ['a', 'b', 'c'],
        {length: 2, reportedAt: 301000, startedAt: 1000},
        601000,
      ).line,
      'acceptance: waiting for c-branch to connect (600 s): c\n',
    );
  });
});
