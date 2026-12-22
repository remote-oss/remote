/**
 * @fileoverview acceptance-settings-nudge tests: the touch of the settings file while a read-back is pending, with a
 * clock, a file system and a log of its own (the editor limitation #5203).
 */

import {deepStrictEqual} from 'node:assert';
import {
  pollingWithNudge,
  settingsNudgeOf,
  touchedFile,
} from './acceptance-settings-nudge.ts';

const START = 1_000_000;

/** A nudge on `platform` over a clock that `at` moves, and what it touched and reported. */
function nudgeOn(platform: NodeJS.Platform) {
  let clock = START;
  const touches: number[] = [];
  const lines: string[] = [];
  const nudge = settingsNudgeOf(
    {
      platform,
      now: () => clock,
      touch: () => touches.push(clock),
      report: line => lines.push(line),
    },
    'remote.SSH.preconnect',
  );
  return {
    pollAfter(elapsed: number): void {
      clock = START + elapsed;
      nudge();
    },
    touches,
    lines,
  };
}

describe('the touch of the settings file during a read-back (#5203)', () => {
  it('#5203: on Windows nothing is touched before 5 s have passed', () => {
    const run = nudgeOn('win32');
    run.pollAfter(4999);
    deepStrictEqual(run.touches, []);
  });

  it('#5203: on Windows the file is touched once 5 s have passed, with one line naming the key and the limitation', () => {
    const run = nudgeOn('win32');
    run.pollAfter(5000);
    deepStrictEqual(
      [run.touches, run.lines],
      [
        [START + 5000],
        [
          'acceptance: the window has not read remote.SSH.preconnect yet; the settings file is touched (editor limitation #5203)\n',
        ],
      ],
    );
  });

  it('#5203: on Windows the touches are 5 s apart however often the poll runs', () => {
    const run = nudgeOn('win32');
    for (const elapsed of [5000, 7000, 9999, 10_000, 12_000]) {
      run.pollAfter(elapsed);
    }
    deepStrictEqual(run.touches, [START + 5000, START + 10_000]);
  });

  it('#5203: on Linux and macOS nothing is touched however long the read-back takes', () => {
    const runs = (['linux', 'darwin'] as const).map(platform => {
      const run = nudgeOn(platform);
      run.pollAfter(20_000);
      return [run.touches, run.lines];
    });
    deepStrictEqual(runs, [
      [[], []],
      [[], []],
    ]);
  });

  it('#5203: a poll that has read the value is not followed by a touch, and one that has not is', async () => {
    const touched: string[] = [];
    const answers = [false, true];
    const poll = pollingWithNudge(
      () => Promise.resolve(answers.shift() ?? true),
      () => touched.push('touch'),
    );
    deepStrictEqual(
      [await poll(), await poll(), touched],
      [false, true, ['touch']],
    );
  });

  it('#5203: a touch sets the modification time of an existing file to now and writes nothing', () => {
    const calls: unknown[] = [];
    const now = new Date(5);
    touchedFile('/settings.json', {
      exists: () => true,
      setTimes: (file, accessed, modified) =>
        calls.push([file, accessed, modified]),
      now: () => now,
    });
    deepStrictEqual(calls, [['/settings.json', now, now]]);
  });

  it('#5203: a file that does not exist is not touched', () => {
    const calls: unknown[] = [];
    touchedFile('/settings.json', {
      exists: () => false,
      setTimes: (file, accessed, modified) =>
        calls.push([file, accessed, modified]),
      now: () => new Date(5),
    });
    deepStrictEqual(calls, []);
  });
});
