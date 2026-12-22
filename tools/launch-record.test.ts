import {deepStrictEqual} from 'node:assert';
import {
  linesOfRecord,
  recordedUntil,
  type RecordTime,
} from '../tests/acceptance/containers-cli/launch-record.ts';

/** A clock that each pause moves on by 100 ms, and what it was asked. */
function clock() {
  let now = 0;
  const pauses: number[] = [];
  const time: RecordTime = {
    now: () => now,
    pause: () => {
      now += 100;
      pauses.push(now);
      return Promise.resolve();
    },
  };
  return {time, pauses};
}

describe('what the editor’s stand-in recorded of the launcher’s starts (card #3592)', () => {
  it('#3592: the record’s lines are its non-empty lines, and none for no record', () => {
    deepStrictEqual(
      [
        linesOfRecord(undefined),
        linesOfRecord(''),
        linesOfRecord('--folder-uri\nvscode-remote://x\n'),
        linesOfRecord('a\n\nb\n'),
      ],
      [[], [], ['--folder-uri', 'vscode-remote://x'], ['a', 'b']],
    );
  });

  it('#3592: a record that holds lines is returned even when none were waited for, at no time at all: a "nothing launched" check cannot pass by never reading', async () => {
    const {time, pauses} = clock();
    deepStrictEqual(
      [
        await recordedUntil(
          () => '--folder-uri\nvscode-remote://x\n',
          0,
          0,
          time,
        ),
        pauses,
      ],
      [['--folder-uri', 'vscode-remote://x'], []],
    );
  });

  it('#3592: an empty or missing record answers none when none were waited for', async () => {
    const {time} = clock();
    deepStrictEqual(
      [
        await recordedUntil(() => undefined, 0, 0, time),
        await recordedUntil(() => '', 0, 0, time),
      ],
      [[], []],
    );
  });

  it('#3592: the record is read again after each pause until it holds the lines asked for', async () => {
    const {time, pauses} = clock();
    const texts = [undefined, 'a\n', 'a\nb\n'];
    let reads = 0;
    const lines = await recordedUntil(
      () => texts[Math.min(reads++, texts.length - 1)],
      2,
      10_000,
      time,
    );
    deepStrictEqual([lines, reads, pauses], [['a', 'b'], 3, [100, 200]]);
  });

  it('#3592: a record that never holds enough lines is given back as it is once the time is up', async () => {
    const {time, pauses} = clock();
    deepStrictEqual(
      [await recordedUntil(() => 'a\n', 3, 250, time), pauses],
      [['a'], [100, 200, 300]],
    );
  });

  it('#3592: a line the record gains during the last pause before the deadline is in the answer: the record is read after the pause, not before it', async () => {
    const {time, pauses} = clock();
    let reads = 0;
    const lines = await recordedUntil(
      () => {
        reads += 1;
        return pauses.length === 0 ? undefined : 'a\n';
      },
      2,
      100,
      time,
    );
    deepStrictEqual([lines, reads, pauses], [['a'], 2, [100]]);
  });
});
