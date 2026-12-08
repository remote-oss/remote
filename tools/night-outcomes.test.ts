/**
 * @fileoverview Tests of night-outcomes: the records of a night's parts, and their reds.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {LaunchOutcome} from './known-reds.ts';
import {type LaunchRecord, readRecords, redsOf} from './night-outcomes.ts';

/** An outcome that ended, with the given failed and passed rows. */
function ended(
  failures: LaunchOutcome['failures'],
  passes: LaunchOutcome['passes'] = [],
): LaunchOutcome {
  return {ended: true, failures, passes};
}

/** A failed test row of `file`. */
function failedRow(title: string, file = 'suite/a.test.ts') {
  return {kind: 'test' as const, file, title, message: `${title} failed`};
}

/** A folder of its own for a test, removed by the caller. */
function freshFolder(): string {
  return mkdtempSync(path.join(tmpdir(), 'night-outcomes-test-'));
}

describe('night-outcomes: the reds of a night (#4706)', () => {
  it('#4706: the records of every artifact folder are read, and a file that is not a record is skipped', () => {
    const folder = freshFolder();
    try {
      mkdirSync(path.join(folder, 'outcomes-a-0'));
      mkdirSync(path.join(folder, 'outcomes-b-1'));
      writeFileSync(
        path.join(folder, 'outcomes-a-0', 'one.json'),
        JSON.stringify({label: 'one', exitCode: 0}),
      );
      writeFileSync(
        path.join(folder, 'outcomes-b-1', 'two.json'),
        JSON.stringify({label: 'two', kind: 'plain', exitCode: 1}),
      );
      writeFileSync(path.join(folder, 'outcomes-b-1', 'broken.json'), '{');
      writeFileSync(path.join(folder, 'outcomes-b-1', 'null.json'), 'null');
      writeFileSync(
        path.join(folder, 'outcomes-b-1', 'other.json'),
        '{"label":3}',
      );
      writeFileSync(path.join(folder, 'outcomes-b-1', 'notes.txt'), 'x');
      deepStrictEqual(
        readRecords(folder).sort((left, right) =>
          left.label.localeCompare(right.label),
        ),
        [
          {label: 'one', exitCode: 0},
          {label: 'two', kind: 'plain', exitCode: 1},
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('#4706: a failed row is a red; a launch with no outcome, an unfinished run, a failed hook or no failed row is one red of the launch; a green launch is none', () => {
    const records: LaunchRecord[] = [
      {label: 'green', exitCode: 0, outcome: ended([failedRow('ignored')])},
      {
        label: 'rows',
        exitCode: 2,
        outcome: ended([failedRow('c1-one'), failedRow('two')]),
      },
      {label: 'none', exitCode: 3},
      {
        label: 'cut',
        exitCode: 1,
        outcome: {ended: false, failures: [], passes: []},
      },
      {
        label: 'hooked',
        exitCode: 1,
        outcome: ended([
          {
            kind: 'hook',
            file: 'suite/h.test.ts',
            title: 'before all',
            message: 'boom',
          },
        ]),
      },
      {label: 'quiet', exitCode: 4, outcome: ended([])},
    ];
    deepStrictEqual(redsOf(records), [
      {
        launch: 'rows',
        file: 'suite/a.test.ts',
        title: 'c1-one',
        message: 'c1-one failed',
      },
      {
        launch: 'rows',
        file: 'suite/a.test.ts',
        title: 'two',
        message: 'two failed',
      },
      {
        launch: 'none',
        message: 'the launch failed (exit code 3) and left no outcome',
      },
      {launch: 'cut', message: 'the launch failed before its run ended'},
      {launch: 'hooked', message: 'a hook failed: before all: boom'},
      {
        launch: 'quiet',
        message: 'the launch failed (exit code 4) with no failed row',
      },
    ]);
  });
});
