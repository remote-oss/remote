import {deepStrictEqual} from 'node:assert';
import {rawHoldOf, type RawEvent} from '../../src/cli/cli-raw-lines.ts';

const SECRETS = [{value: 's3cr3t-token', reference: '${localEnv:T}'}];

function chunk(text: string, channel?: string, timestamp?: number): RawEvent {
  return {
    kind: 'log',
    level: 3,
    text,
    channel,
    type: 'raw',
    timestamp,
    startTimestamp: undefined,
  };
}

describe('the raw output of the CLI held by line (card containers-04)', () => {
  it('R-26: a chunk with complete lines gives them as one event and holds the rest', () => {
    const hold = rawHoldOf();
    deepStrictEqual(
      [hold.push(chunk('one\ntwo\nthr', 'build')), hold.releaseAll()],
      [[chunk('one\ntwo\n', 'build')], [chunk('thr', 'build')]],
    );
  });

  it('R-26: a value split across two chunks goes out in one event at its newline', () => {
    const hold = rawHoldOf();
    deepStrictEqual(
      [hold.push(chunk('echo s3cr3t-')), hold.push(chunk('token\n'))],
      [[], [chunk('echo s3cr3t-token\n')]],
    );
  });

  it("F-0415 5.1: a joined event keeps the first chunk's timestamp", () => {
    const hold = rawHoldOf();
    deepStrictEqual(
      [
        hold.push(chunk('ab', 'build', 100)),
        hold.push(chunk('cd', 'build', 200)),
        hold.push(chunk('ef\ngh', 'build', 300)),
        hold.push(chunk('ij\n', 'build', 400)),
      ],
      [
        [],
        [],
        [chunk('abcdef\n', 'build', 100)],
        [chunk('ghij\n', 'build', 300)],
      ],
    );
  });

  it('R-26: a chunk that ends at a newline holds nothing', () => {
    const hold = rawHoldOf();
    hold.push(chunk('a\n'));
    deepStrictEqual(hold.releaseAll(), []);
  });

  it('R-26: releasing a channel gives its tail once, and the other channels keep theirs', () => {
    const hold = rawHoldOf();
    hold.push(chunk('abc', 'build'));
    hold.push(chunk('def', 'postStart'));
    deepStrictEqual(
      [hold.release('build'), hold.release('build'), hold.releaseAll()],
      [[chunk('abc', 'build')], [], [chunk('def', 'postStart')]],
    );
  });

  it('R-26: events with no channel share one hold', () => {
    const hold = rawHoldOf();
    hold.push(chunk('ab'));
    deepStrictEqual(hold.release(undefined), [chunk('ab')]);
  });

  it('ADR-0011 amendment 3: a lifecycle chunk goes out whole at once when no secret could begin at its end', () => {
    const hold = rawHoldOf(SECRETS);
    deepStrictEqual(
      [hold.push(chunk('Continue? [y/N] ', 'postCreate')), hold.releaseAll()],
      [[chunk('Continue? [y/N] ', 'postCreate')], []],
    );
  });

  it('ADR-0011 amendment 3: a lifecycle chunk holds only the end that could begin a secret, scrubs the secret once complete, and keeps the first timestamp', () => {
    const hold = rawHoldOf(SECRETS);
    deepStrictEqual(
      [
        hold.push(chunk('key s3cr', 'postCreate', 100)),
        hold.push(chunk('3t', 'postCreate', 200)),
        hold.push(chunk('-token ok s3', 'postCreate', 300)),
        hold.releaseAll(),
      ],
      [
        [chunk('key ', 'postCreate', 100)],
        [],
        [chunk('${localEnv:T} ok ', 'postCreate', 100)],
        [chunk('s3', 'postCreate', 300)],
      ],
    );
  });

  it('ADR-0011 amendment 3: a lifecycle chunk that is only the start of a secret goes out with nothing', () => {
    const hold = rawHoldOf(SECRETS);
    deepStrictEqual(
      [hold.push(chunk('s3c', 'postCreate')), hold.release('postCreate')],
      [[], [chunk('s3c', 'postCreate')]],
    );
  });
});
