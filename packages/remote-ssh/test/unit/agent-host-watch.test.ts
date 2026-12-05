import {deepStrictEqual} from 'node:assert';
import type {CliMethods, S045Event} from 'lib-server';
import {watchAgentHostLog} from '../../src/cli/agent-host-watch.ts';

const LOG_FILE = '/home/dev/.server/cli/agent-host-insider.log';
const SERVER_FOLDER = '/home/dev/.server/cli/servers/Insiders-c1';
const COMMIT = 'bed945dd42ba59f994a249b12be656908e2c0ea1';
const TWO_PERCENT =
  '[2026-12-04 12:57:17] trace Downloading server: 2105344/90710929 (2%)\n';
const START = `[2026-12-04 12:57:17] info Downloading server ${COMMIT}\n`;

/** A host with files, as the control connection's `fs_stat` and `tail` see them. */
interface Host {
  files: Map<string, string>;
  /** Makes `spawn` fail, with what it reports. */
  spawnFails?: boolean;
  /** Makes `fs_stat` fail, or report no size. */
  statFails?: boolean;
  sizeless?: boolean;
}

/** A control connection over `host`. */
function controlOf(host: Host): Pick<CliMethods, 'fsStat' | 'spawn'> {
  return {
    fsStat: path => {
      if (host.statFails === true) {
        return Promise.resolve({kind: 'closed'});
      }
      const text = host.files.get(path);
      return Promise.resolve({
        kind: 'stat',
        stat: {
          exists: text !== undefined,
          size:
            text === undefined || host.sizeless === true
              ? undefined
              : Buffer.byteLength(text),
          type: text === undefined ? undefined : 'file',
        },
      });
    },
    spawn: params => {
      if (host.spawnFails === true) {
        return Promise.resolve({kind: 'closed'});
      }
      const from = Number((params.argumentList[1] ?? '+1').slice(1));
      const file = params.argumentList[2] ?? '';
      const bytes = Buffer.from(host.files.get(file) ?? '').subarray(from - 1);
      const closing: Array<() => void> = [];
      return Promise.resolve({
        kind: 'spawned',
        stdin: {
          send: () => true,
          onData: () => undefined,
          onClose: () => undefined,
          close: () => undefined,
        },
        stdout: {
          send: () => true,
          onData: listener => {
            listener(bytes);
          },
          onClose: listener => {
            closing.push(listener);
            setImmediate(listener);
          },
          close: () => undefined,
        },
        stderr: {
          send: () => true,
          onData: () => undefined,
          onClose: () => undefined,
          close: () => undefined,
        },
        exit: Promise.resolve({
          kind: 'exited',
          exit: {exitCode: 0, message: ''},
        }),
      });
    },
  };
}

/** Lets the watch look a few times. */
function looks(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 30);
  });
}

/** A watch over `host`, with the events and log lines it gave. */
function watching(host: Host) {
  const events: S045Event[] = [];
  const logged: string[] = [];
  const watch = watchAgentHostLog({
    control: controlOf(host),
    logFile: LOG_FILE,
    serverFolder: SERVER_FOLDER,
    commit: COMMIT,
    scheduler: {
      setTimer: (milliseconds, callback) => {
        const timer = setTimeout(callback, 1);
        return () => {
          clearTimeout(timer);
        };
      },
    },
    onEvent: event => {
      events.push(event);
    },
    writeLog: line => {
      logged.push(line);
    },
  });
  return {events, logged, watch};
}

/** A watch that has begun over a log with nothing in it, and the host. */
async function watchingEmptyLog() {
  const host: Host = {files: new Map([[LOG_FILE, '']])};
  const started = watching(host);
  await looks();
  return {host, ...started};
}

describe('the download notification from the agent host supervisor’s log (card #4014)', () => {
  it('F-2403 AC-3: with no server folder the notification shows at once, before the log says anything', async () => {
    const {events, watch} = watching({files: new Map()});
    await looks();
    await watch.stop();
    deepStrictEqual(events, [{kind: 'show'}]);
  });

  it('F-2403 AC-3, AC-8: the percentages of the lines the supervisor writes after the serve began move the notification, in order', async () => {
    const host: Host = {files: new Map([[LOG_FILE, 'old line\n']])};
    const {events, watch} = watching(host);
    await looks();
    host.files.set(
      LOG_FILE,
      `old line\n${START}${TWO_PERCENT}[2026-12-04 12:57:18] trace Downloading server: 90710929/90710929 (100%)\n`,
    );
    await looks();
    await watch.stop();
    deepStrictEqual(events, [
      {kind: 'show'},
      {kind: 'show'},
      {kind: 'percent', value: 2},
      {kind: 'percent', value: 100},
    ]);
  });

  it('F-2403 AC-3: the lines the log held before the serve began are not read', async () => {
    const host: Host = {
      files: new Map([
        [
          LOG_FILE,
          `${START}[2026-12-04 12:57:17] trace Downloading server: 90710929/90710929 (100%)\n`,
        ],
      ]),
    };
    const {events, watch} = watching(host);
    await looks();
    await watch.stop();
    deepStrictEqual(events, [{kind: 'show'}]);
  });

  it('F-2403 AC-3: a line that is not whole yet is read once it is', async () => {
    const {host, events, watch} = await watchingEmptyLog();
    host.files.set(
      LOG_FILE,
      '[2026-12-04 12:57:17] trace Downloading server: 2105344/9071',
    );
    await looks();
    const before = events.length;
    host.files.set(LOG_FILE, TWO_PERCENT);
    await looks();
    await watch.stop();
    deepStrictEqual(
      [before, events.slice(before)],
      [1, [{kind: 'percent', value: 2}]],
    );
  });

  it('F-2403 AC-3: a download of another commit and a line of another format change nothing', async () => {
    const {host, events, watch} = await watchingEmptyLog();
    host.files.set(
      LOG_FILE,
      '[2026-12-04 12:57:17] info Downloading server b969547887c4497ab088897c3f77de0bde849b83\n[2026-12-04 12:57:17] debug Resolved server version:  (commit b969547887c4497ab088897c3f77de0bde849b83)\n',
    );
    await looks();
    await watch.stop();
    deepStrictEqual(events, [{kind: 'show'}]);
  });

  it('F-2403 AC-3: a line written just before the serve ends is read at the stop', async () => {
    const {host, events, watch} = await watchingEmptyLog();
    host.files.set(
      LOG_FILE,
      '[2026-12-04 12:57:18] trace Downloading server: 90710929/90710929 (100%)\n',
    );
    await watch.stop();
    deepStrictEqual(events.at(-1), {kind: 'percent', value: 100});
  });

  it('F-2403 AC-3: a control that cannot answer a stat shows nothing and logs nothing', async () => {
    const {events, logged, watch} = watching({
      files: new Map(),
      statFails: true,
    });
    await looks();
    await watch.stop();
    deepStrictEqual([events, logged], [[], []]);
  });

  it('F-2403 AC-3: a log whose size the CLI does not report is not read', async () => {
    const {events, watch} = watching({
      files: new Map([[LOG_FILE, `${START}${TWO_PERCENT}`]]),
      sizeless: true,
    });
    await looks();
    await watch.stop();
    deepStrictEqual(events, [{kind: 'show'}]);
  });

  it('F-2403 AC-3: with the server folder present the notification is not shown and nothing is logged', async () => {
    const {events, logged, watch} = watching({
      files: new Map([[SERVER_FOLDER, '']]),
    });
    await looks();
    await watch.stop();
    deepStrictEqual([events, logged], [[], []]);
  });

  it('F-2403 AC-3: a log with no download line leaves the notification without a percentage and says so', async () => {
    const {logged, watch} = watching({files: new Map()});
    await looks();
    await watch.stop();
    deepStrictEqual(logged, [
      `the agent host supervisor's log ${LOG_FILE} gave no download line: the download notification has no percentage`,
    ]);
  });

  it('F-2403 AC-3: a log the CLI cannot be made to read is named in what is logged', async () => {
    const host: Host = {files: new Map([[LOG_FILE, '']]), spawnFails: true};
    const {logged, watch} = watching(host);
    await looks();
    host.files.set(LOG_FILE, 'some line\n');
    await looks();
    await watch.stop();
    deepStrictEqual(logged, [
      `the agent host supervisor's log ${LOG_FILE} gave no download line (the CLI would not run tail (closed)): the download notification has no percentage`,
    ]);
  });
});
