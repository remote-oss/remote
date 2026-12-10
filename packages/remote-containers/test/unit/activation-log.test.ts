import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {
  activationLogName,
  createActivationLog,
  elapsedLine,
} from '../../src/logging/activation-log.ts';

const START = Date.UTC(2026, 9, 2, 4, 43, 28, 609);

/** Runs `body` over a log folder of its own and removes it after. */
async function inFolder(body: (folder: string) => void | Promise<void>) {
  const folder = mkdtempSync(path.join(tmpdir(), 'activation-log-'));
  try {
    await body(folder);
  } finally {
    rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 20,
    });
  }
}

describe('the log file of an activation (card containers-186, F-0104 BR-3, BR-4)', () => {
  it('F-0104 BR-4, AC-12: the name is the activation’s ISO time in UTC with each colon written as a hyphen, the dot of the milliseconds and the Z kept', () => {
    deepStrictEqual(
      [
        activationLogName(START),
        activationLogName(Date.UTC(2026, 0, 5, 23, 59, 0, 0)),
      ],
      [
        'remoteContainers-2026-10-02T04-43-28.609Z.log',
        'remoteContainers-2026-01-05T23-59-00.000Z.log',
      ],
    );
  });

  it('F-0104 BR-1: a line shows the milliseconds since the activation started, its level, its scope and its message, controls escaped', () => {
    deepStrictEqual(
      [
        elapsedLine(START, {
          level: 'info',
          scope: [],
          message: 'Initializing',
          time: START,
        }),
        elapsedLine(START, {
          level: 'debug',
          scope: ['engine', 'list'],
          message: 'a\u001bb',
          time: START + 1500,
        }),
      ],
      [
        '[0 ms] [info] Initializing',
        '[1500 ms] [debug] engine.list: a\\u{1b}b',
      ],
    );
  });

  it('F-0104 BR-3, AC-11: every line of the activation from the first goes to the file, one to a line, in order, the banner after the start showing an elapsed value above 0', async () => {
    await inFolder(async folder => {
      const log = createActivationLog(folder, START);
      let now = START;
      const logger = createLogger(log, {
        minimumLevel: () => 'info',
        clock: () => now,
      });
      logger.info('first');
      now = START + 40;
      logger.child('setup').info('second');
      const text = await log.text();
      deepStrictEqual(
        [readdirSync(folder), text, readFileSync(log.file, 'utf8')],
        [
          ['remoteContainers-2026-10-02T04-43-28.609Z.log'],
          '[0 ms] [info] first\n[40 ms] [info] setup: second\n',
          text,
        ],
      );
    });
  });

  it('F-0104 R-26: a line the logger masks reaches the file masked', async () => {
    await inFolder(async folder => {
      const log = createActivationLog(folder, START);
      createLogger(log, {
        minimumLevel: () => 'info',
        clock: () => START,
        secrets: () => ['hunter2'],
      }).info('the password is hunter2');
      deepStrictEqual((await log.text()).includes('hunter2'), false);
    });
  });

  it('a listener hears each line with its place, until it is disposed', async () => {
    await inFolder(folder => {
      const log = createActivationLog(folder, START);
      const heard: Array<[number, string]> = [];
      const listening = log.onLine((index, text) => {
        heard.push([index, text]);
      });
      const logger = createLogger(log, {
        minimumLevel: () => 'info',
        clock: () => START,
      });
      logger.info('one');
      logger.info('two');
      listening.dispose();
      logger.info('three');
      deepStrictEqual(heard, [
        [0, '[0 ms] [info] one'],
        [1, '[0 ms] [info] two'],
      ]);
    });
  });

  it('a folder that cannot be made loses the lines to the file, and reads as empty, without a throw', async () => {
    await inFolder(async folder => {
      const log = createActivationLog(path.join(folder, 'a\0b'), START);
      createLogger(log, {
        minimumLevel: () => 'info',
        clock: () => START,
      }).info('lost');
      deepStrictEqual(await log.text(), '');
    });
  });
});
