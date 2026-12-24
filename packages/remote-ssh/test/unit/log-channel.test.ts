import {deepStrictEqual} from 'node:assert';
import type {ChannelPort, Level, RevealableChannel} from 'lib-log';
import {settingLines} from '../../src/diagnostics/log-content.ts';
import {
  levelOfSetting,
  type LogEnvironment,
  openLogChannel,
} from '../../src/log-channel.ts';

const ENVIRONMENT: LogEnvironment = {
  editorVersion: '1.139.1',
  extensionName: 'Remote - SSH',
  extensionVersion: '0.1.0',
  platform: 'linux',
  architecture: 'arm64',
};

/** A channel that keeps the lines, the reveals and the disposals it saw, and the names it was created with. */
class RecordingChannel implements RevealableChannel {
  readonly lines: string[] = [];
  readonly reveals: Array<boolean | undefined> = [];
  disposals = 0;

  appendLine(text: string): void {
    this.lines.push(text);
  }

  show(preserveFocus?: boolean): void {
    this.reveals.push(preserveFocus);
  }

  dispose(): void {
    this.disposals += 1;
  }
}

function recordingPort(): {
  port: ChannelPort;
  channel: RecordingChannel;
  names: string[];
} {
  const channel = new RecordingChannel();
  const names: string[] = [];
  return {
    channel,
    names,
    port: {
      createOutputChannel: name => {
        names.push(name);
        return channel;
      },
    },
  };
}

/** Epoch milliseconds of a local time on a fixed day, so that the stamps do not depend on the zone. */
function localTime(
  hours: number,
  minutes: number,
  seconds: number,
  milliseconds: number,
): number {
  return new Date(2026, 9, 8, hours, minutes, seconds, milliseconds).getTime();
}

describe('the log channel', () => {
  it('is created at once under the extension name, before any line is logged', () => {
    const {port, names} = recordingPort();
    openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => 0,
    );
    deepStrictEqual(names, ['Remote - SSH']);
  });

  it('F-2003 BR-5: starts with the level alone', () => {
    const {port, channel} = recordingPort();
    openLogChannel(
      port,
      ENVIRONMENT,
      () => 'trace',
      () => localTime(9, 5, 7, 42),
    );
    deepStrictEqual(channel.lines, ['[09:05:07.042] Log level: trace']);
  });

  it('F-2003 BR-5: the versions follow the settings in a resolving window, once', () => {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'trace',
      () => localTime(9, 5, 7, 42),
    );
    logChannel.logger.info('remote.SSH.useFlock = true');
    logChannel.writeWindowStart();
    logChannel.writeWindowStart();
    deepStrictEqual(channel.lines, [
      '[09:05:07.042] Log level: trace',
      '[09:05:07.042] remote.SSH.useFlock = true',
      '[09:05:07.042] Editor version: 1.139.1',
      '[09:05:07.042] Remote - SSH 0.1.0',
      '[09:05:07.042] Client: linux arm64',
    ]);
  });

  it('reads the level for each line, so a change applies to the next one', () => {
    const {port, channel} = recordingPort();
    let level: Level = 'debug';
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => level,
      () => 0,
    );
    logChannel.logger.trace('before');
    level = 'trace';
    logChannel.logger.trace('after');
    deepStrictEqual(
      channel.lines.slice(1).map(line => line.slice(15)),
      ['after'],
    );
  });

  it('reveals the channel with the focus, as often as asked', () => {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => 0,
    );
    logChannel.reveal();
    logChannel.reveal();
    deepStrictEqual(channel.reveals, [false, false]);
  });

  it('#2537: a reveal that preserves the focus shows the channel and leaves the focus where it is', () => {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => 0,
    );
    logChannel.reveal(true);
    deepStrictEqual(channel.reveals, [true]);
  });

  it('keeps the text of its lines from the first, one to a line, as the channel shows them', () => {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => localTime(9, 5, 7, 42),
    );
    logChannel.logger.info('later');
    deepStrictEqual(
      [logChannel.text(), logChannel.mark(), logChannel.text(1)],
      [channel.lines.join('\n'), 2, channel.lines[1]],
    );
  });

  it('writes a control character of a line as its code point, in the channel and in its text', () => {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => localTime(9, 5, 7, 42),
    );
    const mark = logChannel.mark();
    logChannel.logger.info('host a\u009bb\u0007');
    deepStrictEqual(
      [channel.lines.at(-1), logChannel.text(mark)],
      [
        '[09:05:07.042] host a\\u{9b}b\\u{7}',
        '[09:05:07.042] host a\\u{9b}b\\u{7}',
      ],
    );
  });

  it('ends the channel when it is disposed', () => {
    const {port, channel} = recordingPort();
    openLogChannel(
      port,
      ENVIRONMENT,
      () => 'debug',
      () => 0,
    ).dispose();
    deepStrictEqual(channel.disposals, 1);
  });
});

describe('the level the setting names', () => {
  it('takes debug and trace as they are', () => {
    deepStrictEqual(
      [levelOfSetting('debug'), levelOfSetting('trace')],
      ['debug', 'trace'],
    );
  });

  it('reads anything else as debug, the empty string and an unlisted level included', () => {
    deepStrictEqual(
      [levelOfSetting(''), levelOfSetting('info'), levelOfSetting(undefined)],
      ['debug', 'debug', 'debug'],
    );
  });
});

describe('the settings listing in the log (card #5828)', () => {
  /** The line the channel holds after the settings listing wrote `entries`. */
  function listedLine(entries: Array<readonly [string, unknown]>): string {
    const {port, channel} = recordingPort();
    const logChannel = openLogChannel(
      port,
      ENVIRONMENT,
      () => 'info',
      () => localTime(0, 0, 0, 0),
    );
    settingLines(entries).forEach(line => {
      logChannel.logger.info(line);
    });
    return channel.lines.at(-1) ?? '';
  }

  it('card #5828: the settings listing keeps remote.SSH.useCurlAndWgetConfigurationFiles, a 32-character name, readable', () => {
    deepStrictEqual(
      listedLine([['remote.SSH.useCurlAndWgetConfigurationFiles', true]]),
      '[00:00:00.000] remote.SSH.useCurlAndWgetConfigurationFiles = true',
    );
  });

  it('card #5828: the settings listing marks a 32-character value and keeps its name', () => {
    deepStrictEqual(
      listedLine([
        ['remote.SSH.useCurlAndWgetConfigurationFiles', 'v'.repeat(32)],
      ]),
      '[00:00:00.000] remote.SSH.useCurlAndWgetConfigurationFiles = "[redacted]"',
    );
  });

  it('card #5828: the run folder in the path of remote.SSH.configFile is still marked', () => {
    deepStrictEqual(
      listedLine([['remote.SSH.configFile', `/tmp/${'a'.repeat(32)}/config`]]),
      '[00:00:00.000] remote.SSH.configFile = "/tmp/[redacted]/config"',
    );
  });
});
