import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  AgentStoppedError,
  completeLines,
  readUnlessStopped,
  stoppedWindowLogs,
  withLogTail,
  withoutStamp,
} from './harness.ts';
import {handledResolves, resolveErrorsOf} from './resolve-errors.ts';

describe('withLogTail', () => {
  it('tooling-90: a message with no log lines is the message', () => {
    deepStrictEqual(withLogTail('timed out', []), 'timed out');
  });

  it('tooling-90: a message with few lines carries them all after a line break', () => {
    deepStrictEqual(
      withLogTail('timed out', ['one', 'two']),
      'timed out\none\ntwo',
    );
  });

  it('tooling-90: a message with more than forty lines carries the last forty', () => {
    const lines = [...Array(45).keys()].map(
      position => `line ${String(position)}`,
    );
    const carried = withLogTail('timed out', lines).split('\n');
    deepStrictEqual(
      [carried.length, carried[1], carried.at(-1)],
      [41, 'line 5', 'line 44'],
    );
  });
  describe('a Feature that failed to install (card #2675)', () => {
    const failure =
      '#14 64.95 ERROR: Feature "Java (via SDKMAN!)" (ghcr.io/devcontainers/features/java) failed to install!';
    const later = [...Array(45).keys()].map(
      position => `later ${String(position)}`,
    );

    it('#2675: a failure older than the last forty lines goes before them with the three lines that said why', () => {
      const lines = [
        'earlier',
        '#14 64.76 Downloading: maven 3.10.0',
        '#14 64.95 Stop! The archive was corrupt and has been removed!',
        '#14 64.95 (!) Installing maven  via SDKMAN failed after 5 attempts.',
        failure,
        ...later,
      ];
      const carried = withLogTail('timed out', lines).split('\n');
      deepStrictEqual(
        [carried.slice(0, 6), carried.length, carried.at(-1)],
        [
          [
            'timed out',
            'the Feature that failed to install:',
            '#14 64.76 Downloading: maven 3.10.0',
            '#14 64.95 Stop! The archive was corrupt and has been removed!',
            '#14 64.95 (!) Installing maven  via SDKMAN failed after 5 attempts.',
            failure,
          ],
          // the message, the heading and four lines, the heading of the tail and its forty lines
          1 + 1 + 4 + 1 + 40,
          'later 44',
        ],
      );
    });

    it('#2675: a failure near the start carries the lines there are before it', () => {
      const carried = withLogTail('timed out', [
        'first',
        failure,
        ...later,
      ]).split('\n');
      deepStrictEqual(carried.slice(1, 4), [
        'the Feature that failed to install:',
        'first',
        failure,
      ]);
    });

    it('#2675: a failure within the first lines of the last forty carries the lines before it that the tail lacks', () => {
      const lines = [
        'before 0',
        'before 1',
        'why one',
        'why two',
        'why three',
        failure,
        ...[...Array(38).keys()].map(position => `after ${String(position)}`),
      ];
      const carried = withLogTail('timed out', lines).split('\n');
      deepStrictEqual(carried.slice(0, 7), [
        'timed out',
        'the Feature that failed to install:',
        'why one',
        'why two',
        'why three',
        failure,
        'the last 40 lines:',
      ]);
    });

    it('#2675: a failure inside the last forty lines is not carried twice', () => {
      const lines = ['before', failure, 'after'];
      deepStrictEqual(
        withLogTail('timed out', lines),
        `timed out\nbefore\n${failure}\nafter`,
      );
    });
  });
});

describe('completeLines (card #2650)', () => {
  it('#2650: the lines a newline has ended are read, and a last line still being written is left out', () => {
    deepStrictEqual(
      [
        completeLines('{"event":"state"}\n{"event":"rep'),
        completeLines('{"event":"state"}\n{"event":"report"}\n'),
        completeLines('{"event":"sta'),
        completeLines(''),
      ],
      [[{event: 'state'}], [{event: 'state'}, {event: 'report'}], [], []],
    );
  });
});

describe('readUnlessStopped (card #4047)', () => {
  /** What one read of a stand-in window gives: the outcome, and the lines said. */
  async function asked(
    readOnce: () => Promise<unknown>,
    stopped: (over: () => boolean) => Promise<void>,
  ): Promise<{outcome: {found: unknown} | undefined; said: string[]}> {
    const said: string[] = [];
    const outcome = await readUnlessStopped({
      window: 'local',
      key: 'remote.SSH.serverDownloadUrlTemplate',
      lastWritten: 'remote.SSH.localServerDownload',
      readOnce,
      stopped,
      logs: () => 'the logs',
      report: line => said.push(line),
    });
    return {outcome, said};
  }

  it('#4047: a window that stopped under the ask gives no value and is said, with the window, the setting read and the last one written', async () => {
    deepStrictEqual(
      await asked(
        () => Promise.reject(new AgentStoppedError('window local stopped')),
        () => new Promise(() => undefined),
      ),
      {
        outcome: undefined,
        said: [
          'window local stopped before it answered the read of remote.SSH.serverDownloadUrlTemplate; the last setting written before it: remote.SSH.localServerDownload; asking the window that is open next; the logs\n',
        ],
      },
    );
  });

  it('#4047: a window that stops while its ask is never taken gives no value and is said once', async () => {
    deepStrictEqual(
      (
        await asked(
          () => new Promise(() => undefined),
          () => Promise.resolve(),
        )
      ).said.length,
      1,
    );
  });

  it("#4047: an ask that fails with another error ends the poll of the window's state and rejects with it", async () => {
    let polling = true;
    const outcome = await asked(
      () => Promise.reject(new Error('the ask failed')),
      async over => {
        while (!over()) {
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        polling = false;
      },
    ).catch((caught: unknown) => String(caught));
    await new Promise(resolve => setTimeout(resolve, 50));
    deepStrictEqual([outcome, polling], ['Error: the ask failed', false]);
  });

  it('#4047: a window that answers gives its value and says nothing', async () => {
    deepStrictEqual(
      await asked(
        () => Promise.resolve('off'),
        async over => {
          while (!over()) {
            await new Promise(resolve => setTimeout(resolve, 5));
          }
        },
      ),
      {outcome: {found: 'off'}, said: []},
    );
  });
});

describe('stoppedWindowLogs (card #4047)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'stopped-window-logs-'));
  });
  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('#4047: the tails of the extension host log and the main log hold the lines since the write and no earlier one, a long unbroken run redacted', () => {
    const exthost = path.join(folder, 'exthost.log');
    const main = path.join(folder, 'main.log');
    writeFileSync(
      exthost,
      '2026-12-04 05:48:40.000 [info] before the write\n2026-12-04 05:48:42.358 [info] deactivating extension abcdefghijklmnopqrstuvwxyz0123456789\n',
    );
    writeFileSync(main, '2026-12-04 05:48:43.000 [error] host exited\n');
    deepStrictEqual(
      stoppedWindowLogs(
        exthost,
        main,
        new Date('2026-12-04 05:48:41.000').getTime(),
      ),
      'extension host log since the write: 2026-12-04 05:48:42.358 [info] deactivating extension [redacted]; main log since the write: 2026-12-04 05:48:43.000 [error] host exited',
    );
  });

  it('#4047: a log that is not there is told as not readable', () => {
    deepStrictEqual(
      stoppedWindowLogs(path.join(folder, 'none.log'), undefined, 0),
      'extension host log since the write: not readable; main log since the write: not readable',
    );
  });
});

describe('the resolve errors of a renderer log', () => {
  function LINE(error: string): string {
    return `2026-12-23 11:56:27.579 [error] [resolveAuthority(wsl,45)] returned an error ${error}`;
  }

  it('tooling-91: each WSL resolve line gives its object, with or without a message, and a line that is not JSON is unparsed', () => {
    deepStrictEqual(
      resolveErrorsOf([
        'unrelated',
        LINE('{"code":"NotAvailable","detail":true}'),
        LINE(
          '{"code":"NotAvailable","message":"Unknown distro: x","detail":false}',
        ),
        '[resolveAuthority(ssh,3)] returned an error {"code":"NotAvailable"}',
        LINE('not json'),
      ]),
      [
        {code: 'NotAvailable', detail: true},
        {code: 'NotAvailable', message: 'Unknown distro: x', detail: false},
        {code: 'unparsed'},
      ],
    );
  });

  it('tooling-91: the resolves are handled when there are some and every one after the skipped ones is a handled NotAvailable', () => {
    const handled = LINE(
      '{"code":"NotAvailable","message":"Unknown distro: x","detail":true}',
    );
    const unhandled = LINE('{"code":"NotAvailable","detail":false}');
    deepStrictEqual(
      [
        handledResolves([]),
        handledResolves([handled, handled]),
        handledResolves([unhandled, handled]),
        handledResolves([unhandled, handled], 1),
        handledResolves([unhandled], 1),
        handledResolves([handled, LINE('{"code":"Unknown"}')]),
      ],
      [false, true, false, true, false, false],
    );
  });
});

describe('withoutStamp (card #5713)', () => {
  it('tooling-96: a stamped line loses its time and level, and a line with none, the second line of a message, stays whole', () => {
    deepStrictEqual(
      [
        '2026-12-23T10:48:58.405Z [info] Setting current directory to /root',
        'Setting ~/dotfiles/install.sh as executable',
        '2026-12-23T10:48:58.406Z [warn] [remote] a bracket ] inside',
        '[10:00:01.250] Resolving ssh-remote+harness, attempt 1',
      ].map(withoutStamp),
      [
        'Setting current directory to /root',
        'Setting ~/dotfiles/install.sh as executable',
        '[remote] a bracket ] inside',
        'Resolving ssh-remote+harness, attempt 1',
      ],
    );
  });
});
