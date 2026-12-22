import {deepStrictEqual} from 'node:assert';
import {
  indicatorAfterOpening,
  OPENING_INDICATOR,
} from '../tests/acceptance/windows/indicator.ts';

/** The reads of a window whose indicator gives `texts` one after the other and then the last again, on a clock the pauses advance. */
function reading(texts: ReadonlyArray<string | Error>) {
  let index = 0;
  let clock = 0;
  const reads = {
    read: () => {
      const text = texts[Math.min(index, texts.length - 1)] ?? '';
      index += 1;
      return text instanceof Error
        ? Promise.reject(text)
        : Promise.resolve(text);
    },
    pause: () => {
      clock += 50;
      return Promise.resolve();
    },
    now: () => clock,
  };
  return {reads, count: () => index};
}

describe('the remote indicator of a window the moment it connects (card #3473)', () => {
  it('#3473: a connected indicator is given at once, with one read', async () => {
    const window = reading(['SSH: harness']);
    deepStrictEqual(
      [await indicatorAfterOpening(window.reads), window.count()],
      ['SSH: harness', 1],
    );
  });

  it('#3473: Opening Remote... and an empty or failed read are waited out, and the first other text is given', async () => {
    const window = reading([
      new Error('no page yet'),
      OPENING_INDICATOR,
      '',
      OPENING_INDICATOR,
      'SSH: harness',
    ]);
    deepStrictEqual(
      [await indicatorAfterOpening(window.reads), window.count()],
      ['SSH: harness', 5],
    );
  });

  it('#3473: an indicator that stays at Opening Remote... fails after the bound and names what it read', async () => {
    const window = reading([OPENING_INDICATOR]);
    const failure = await indicatorAfterOpening(window.reads, 1000).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    deepStrictEqual(
      [failure instanceof Error ? failure.message : failure, window.count()],
      [
        'the remote indicator still reads "Opening Remote..." 1 s after the window connected; its readings: "Opening Remote..." from 0 ms (21 reads)',
        21,
      ],
    );
  });

  it('#3473: the failure lists each distinct reading with when it first came and how many reads gave it', async () => {
    const window = reading([
      OPENING_INDICATOR,
      OPENING_INDICATOR,
      '',
      new Error('no page'),
      OPENING_INDICATOR,
    ]);
    const failure = await indicatorAfterOpening(window.reads, 400).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    deepStrictEqual(
      failure instanceof Error ? failure.message : failure,
      'the remote indicator still reads "Opening Remote..." 0.4 s after the window connected; its readings: "Opening Remote..." from 0 ms (2 reads), "" from 100 ms (2 reads), "Opening Remote..." from 200 ms (5 reads)',
    );
  });

  it('#3473: a text other than Opening Remote... is given as it is, whatever it says', async () => {
    deepStrictEqual(
      await indicatorAfterOpening(
        reading(['Disconnected from SSH: harness']).reads,
      ),
      'Disconnected from SSH: harness',
    );
  });
});
