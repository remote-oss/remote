import {deepStrictEqual} from 'node:assert';
import type {EditorLogPort} from 'lib-log';
import {paintWslLine, wslLogOf} from '../../src/log/wsl-log.ts';

const GREEN = '\u001b[32m';
const RESET = '\u001b[0m';

/** A terminal port that records the terminals made, the text each got and how each was revealed. */
function recordingPort(): {
  port: EditorLogPort;
  terminals: Array<{name: string; text: string[]; shown: boolean[]}>;
} {
  const terminals: Array<{name: string; text: string[]; shown: boolean[]}> = [];
  return {
    terminals,
    port: {
      createOutputChannel: () => ({
        appendLine: () => undefined,
        dispose: () => undefined,
      }),
      createTerminalWriter: name => {
        const record = {name, text: [] as string[], shown: [] as boolean[]};
        terminals.push(record);
        return {
          write: text => record.text.push(text),
          show: preserveFocus => record.shown.push(preserveFocus),
          onDidClose: () => undefined,
          dispose: () => undefined,
        };
      },
    },
  };
}

const NOON = Date.UTC(2026, 11, 23, 23, 59, 59, 999);

describe('the WSL log (card #5631, F-6002 BR-5)', () => {
  it('a line without a scope is the UTC time in brackets with green digits, then the message', () => {
    deepStrictEqual(
      paintWslLine(
        {level: 'info', scope: [], message: 'hello', time: NOON},
        text => text,
      ),
      `[${GREEN}2026-12-23 23:59:59.999${RESET}] hello`,
    );
  });

  it('a line with a scope has the dotted scope and a colon before the message', () => {
    deepStrictEqual(
      paintWslLine(
        {level: 'info', scope: ['a', 'b'], message: 'hello', time: NOON},
        text => text,
      ),
      `[${GREEN}2026-12-23 23:59:59.999${RESET}] a.b: hello`,
    );
  });

  it('the scope and the message are escaped and the green is not', () => {
    deepStrictEqual(
      paintWslLine(
        {level: 'info', scope: ['x'], message: 'y', time: NOON},
        text => `<${text}>`,
      ),
      `[${GREEN}2026-12-23 23:59:59.999${RESET}] <x>: <y>`,
    );
  });

  it('the time is UTC whatever the zone the process runs in', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland';
    try {
      deepStrictEqual(
        paintWslLine(
          {level: 'info', scope: [], message: 'x', time: NOON},
          text => text,
        ),
        `[${GREEN}2026-12-23 23:59:59.999${RESET}] x`,
      );
    } finally {
      if (zone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = zone;
      }
    }
  });

  it('the time is UTC whatever the local zone: the clock of the log gives it', () => {
    const {port, terminals} = recordingPort();
    const log = wslLogOf(port, 'WSL', () => NOON);
    log.logger.info('one');
    log.reveal(false);
    deepStrictEqual(terminals, [
      {
        name: 'WSL',
        text: [`[${GREEN}2026-12-23 23:59:59.999${RESET}] one\r\n`],
        shown: [false],
      },
    ]);
  });

  it('a line with an escape in its message reaches the terminal escaped', () => {
    const {port, terminals} = recordingPort();
    const log = wslLogOf(port, 'WSL', () => NOON);
    log.reveal(true);
    log.logger.info('a\u001b[31mb');
    deepStrictEqual(terminals.at(0)?.text, [
      `[${GREEN}2026-12-23 23:59:59.999${RESET}] a\\u{1b}[31mb\r\n`,
    ]);
  });

  it('a log without a clock stamps lines with the time of the day', () => {
    const {port, terminals} = recordingPort();
    const log = wslLogOf(port, 'WSL');
    log.logger.info('now');
    log.reveal(false);
    deepStrictEqual(
      // eslint-disable-next-line no-control-regex -- the painter's own escapes are what the row reads
      /^\[\u001b\[32m\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}\u001b\[0m\] now\r\n$/.test(
        terminals.at(0)?.text.at(0) ?? '',
      ),
      true,
    );
  });

  it('debug lines are below the log level and reveal() twice makes one terminal', () => {
    const {port, terminals} = recordingPort();
    const log = wslLogOf(port, 'WSL', () => NOON);
    log.logger.debug('quiet');
    log.reveal(false);
    log.reveal(true);
    log.dispose();
    deepStrictEqual(
      terminals.map(terminal => [terminal.text, terminal.shown]),
      [[[], [false, true]]],
    );
  });
});
