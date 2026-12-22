import {deepStrictEqual, strictEqual} from 'node:assert';
import {
  acceptanceChannelPortFor,
  acceptanceLogFileOf,
} from '../../src/index.ts';
import {
  AppendedText,
  NotingChannels,
} from '../../src/testing/noting-channels.ts';

const LOG_FILE = '/run/log.txt';
const VARIABLE = 'REMOTE_OSS_ACCEPTANCE_LOG';
const SWITCHED_ON = {REMOTE_OSS_ACCEPTANCE: '1', [VARIABLE]: LOG_FILE};

describe('acceptanceChannelPortFor (card containers-37)', () => {
  it('D-85: with the switch off it is the real port itself', () => {
    const real = new NotingChannels();
    strictEqual(
      acceptanceChannelPortFor(
        {[VARIABLE]: LOG_FILE},
        VARIABLE,
        real,
        new AppendedText().append,
      ),
      real,
    );
  });

  it('D-85: with the switch at any value but 1 it is the real port itself', () => {
    const real = new NotingChannels();
    strictEqual(
      acceptanceChannelPortFor(
        {REMOTE_OSS_ACCEPTANCE: 'yes', [VARIABLE]: LOG_FILE},
        VARIABLE,
        real,
        new AppendedText().append,
      ),
      real,
    );
  });

  it('D-85: with the switch on and an empty log variable it is the real port itself', () => {
    const real = new NotingChannels();
    strictEqual(
      acceptanceChannelPortFor(
        {REMOTE_OSS_ACCEPTANCE: '1', [VARIABLE]: ''},
        VARIABLE,
        real,
        new AppendedText().append,
      ),
      real,
    );
  });

  it('D-85: with the switch on and no log variable it is the real port itself', () => {
    const real = new NotingChannels();
    strictEqual(
      acceptanceChannelPortFor(
        {REMOTE_OSS_ACCEPTANCE: '1'},
        VARIABLE,
        real,
        new AppendedText().append,
      ),
      real,
    );
  });

  it('D-85: the file holds both lines, in order, each ending in a newline', () => {
    const files = new AppendedText();
    const channel = acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      new NotingChannels(),
      files.append,
    ).createOutputChannel('Remote - SSH');
    channel.appendLine('first');
    channel.appendLine('second');
    strictEqual(files.appended.get(LOG_FILE), 'first\nsecond\n');
  });

  it('D-85: the real channel gets both lines too', () => {
    const real = new NotingChannels();
    const channel = acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      real,
      new AppendedText().append,
    ).createOutputChannel('Remote - SSH');
    channel.appendLine('first');
    channel.appendLine('second');
    deepStrictEqual(real.channel.lines, ['first', 'second']);
  });

  it('D-85: the real channel is opened under the name asked for', () => {
    const real = new NotingChannels();
    acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      real,
      new AppendedText().append,
    ).createOutputChannel('Remote - SSH');
    deepStrictEqual(real.names, ['Remote - SSH']);
  });

  it('D-85: show and dispose reach the real channel', () => {
    const real = new NotingChannels();
    const channel = acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      real,
      new AppendedText().append,
    ).createOutputChannel('Remote - SSH');
    channel.show(false);
    channel.dispose();
    deepStrictEqual([real.channel.shown, real.channel.disposed], [[false], 1]);
  });

  it('#3572: a copy that throws loses its line, the real channel still gets it, and no call throws', () => {
    const real = new NotingChannels();
    const channel = acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      real,
      () => {
        throw new Error('EBUSY: resource busy or locked');
      },
    ).createOutputChannel('Remote - SSH');
    channel.appendLine('first');
    channel.appendLine('second');
    deepStrictEqual(real.channel.lines, ['first', 'second']);
  });

  it('#3572: the copy of a line is written after the real channel got it', () => {
    const order: string[] = [];
    const channel = acceptanceChannelPortFor(
      SWITCHED_ON,
      VARIABLE,
      {
        createOutputChannel: () => ({
          appendLine: () => {
            order.push('real');
          },
          show: () => undefined,
          dispose: () => undefined,
        }),
      },
      () => {
        order.push('copy');
      },
    ).createOutputChannel('Remote - SSH');
    channel.appendLine('line');
    deepStrictEqual(order, ['real', 'copy']);
  });

  it('the file is the one the named variable gives, and another variable is not read', () => {
    const files = new AppendedText();
    const channel = acceptanceChannelPortFor(
      {
        REMOTE_OSS_ACCEPTANCE: '1',
        [VARIABLE]: LOG_FILE,
        OTHER_LOG: '/run/other.txt',
      },
      'OTHER_LOG',
      new NotingChannels(),
      files.append,
    ).createOutputChannel('Dev Containers');
    channel.appendLine('line');
    deepStrictEqual([...files.appended], [['/run/other.txt', 'line\n']]);
  });
});

describe('acceptanceLogFileOf (card connect-130b)', () => {
  it('names the file only when the switch is 1 and the variable is not empty', () => {
    deepStrictEqual(
      [
        {REMOTE_OSS_ACCEPTANCE: '1', [VARIABLE]: LOG_FILE},
        {[VARIABLE]: LOG_FILE},
        {REMOTE_OSS_ACCEPTANCE: 'yes', [VARIABLE]: LOG_FILE},
        {REMOTE_OSS_ACCEPTANCE: '1'},
        {REMOTE_OSS_ACCEPTANCE: '1', [VARIABLE]: ''},
      ].map(environment => acceptanceLogFileOf(environment, VARIABLE)),
      [LOG_FILE, undefined, undefined, undefined, undefined],
    );
  });
});
