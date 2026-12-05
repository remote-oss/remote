/**
 * @fileoverview The download the agent host supervisor makes before the first `serve` of a host that has no server
 * folder: the supervisor logs its bytes to a file of its own, which this follows from the file's end as it was when the
 * `serve` began, and turns into the S045 notification. Without a log or a line that matches, the notification stays
 * without a percentage and the connect's log says so.
 */

import type {Scheduler} from 'lib-helper';
import {
  type CliMethods,
  type S045Event,
  s045EventOfAgentHostLine,
} from 'lib-server';

/** How long between two looks at the log. */
const AGENT_HOST_POLL_MILLISECONDS = 250;

/** How long the stop waits for the last look: a control connection that stopped answering must not hold the connect. */
const STOP_MILLISECONDS = 2000;

/** The most bytes one look reads, so that a long log's backlog never fills the connect's memory. */
const MAXIMUM_READ_BYTES = 1_048_576;

/** The size of a file `fs_stat` answered for, none when it did not answer or reported none. */
function sizeOf(
  answer: Awaited<ReturnType<Pick<CliMethods, 'fsStat'>['fsStat']>>,
): number {
  return answer.kind === 'stat' ? (answer.stat.size ?? 0) : 0;
}

/** What the watch needs from the control connection. */
type WatchedControl = Pick<CliMethods, 'fsStat' | 'spawn'>;

/** The watch of one `serve`. */
export interface AgentHostWatch {
  /** Looks once more, then stops; it gives back after the last look. */
  stop(): Promise<void>;
}

/** What one watch is given. */
export interface AgentHostWatchOptions {
  control: WatchedControl;
  /** The supervisor's log, and the server folder whose absence means a download is to come. */
  logFile: string;
  serverFolder: string;
  /** The commit the connect asks for: the log lines of another commit are not this download's. */
  commit: string;
  scheduler: Scheduler;
  onEvent(event: S045Event): void;
  /** Writes to the connect's log. */
  writeLog(line: string): void;
}

/** The bytes the host's `tail` prints from the 1-based byte `from` of `file`, or why it could not be read. */
async function bytesFrom(
  control: WatchedControl,
  file: string,
  from: number,
): Promise<{text: string} | {reason: string}> {
  const spawned = await control.spawn({
    command: 'tail',
    argumentList: ['-c', `+${String(from)}`, file],
  });
  if (spawned.kind !== 'spawned') {
    return {reason: `the CLI would not run tail (${spawned.kind})`};
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  const closed = new Promise<void>(resolve => {
    spawned.stdout.onClose(resolve);
  });
  spawned.stdout.onData(chunk => {
    received += chunk.length;
    if (received <= MAXIMUM_READ_BYTES) {
      chunks.push(chunk);
    }
  });
  await closed;
  spawned.stdin.close();
  await spawned.exit;
  return {text: Buffer.concat(chunks).toString('utf8')};
}

/** Starts watching: it shows the notification at once when the server folder is absent, then follows the log. */
export function watchAgentHostLog(
  options: AgentHostWatchOptions,
): AgentHostWatch {
  const {logFile, commit} = options;
  const state: {stopped: boolean; signal?: () => void} = {stopped: false};
  const stopping = new Promise<void>(resolve => {
    state.signal = resolve;
  });
  let offset = 0;
  let matched = 0;
  let readFailure: string | undefined;
  let pending = '';
  let expected = false;

  async function look(): Promise<void> {
    const stat = await options.control.fsStat(logFile);
    if (stat.kind !== 'stat' || !stat.stat.exists) {
      return;
    }
    if (sizeOf(stat) <= offset) {
      return;
    }
    const read = await bytesFrom(options.control, logFile, offset + 1);
    if ('reason' in read) {
      readFailure = read.reason;
      return;
    }
    const text = pending + read.text;
    const complete = text.slice(0, text.lastIndexOf('\n') + 1);
    pending = text.slice(complete.length);
    offset += Buffer.byteLength(read.text, 'utf8');
    for (const line of complete.split('\n')) {
      const event = s045EventOfAgentHostLine(line, commit);
      if (event !== undefined) {
        matched += 1;
        options.onEvent(event);
      }
    }
  }

  async function begin(): Promise<void> {
    const server = await options.control.fsStat(options.serverFolder);
    if (server.kind === 'stat' && !server.stat.exists) {
      expected = true;
      options.onEvent({kind: 'show'});
    }
    const stat = await options.control.fsStat(logFile);
    offset = sizeOf(stat);
  }

  function sleep(): Promise<void> {
    return Promise.race([
      new Promise<void>(resolve => {
        options.scheduler.setTimer(AGENT_HOST_POLL_MILLISECONDS, resolve);
      }),
      stopping,
    ]);
  }

  const running = (async () => {
    await begin();
    while (!state.stopped) {
      await look();
      await sleep();
    }
    await look();
  })();

  return {
    stop: async () => {
      state.stopped = true;
      state.signal?.();
      await Promise.race([
        running,
        new Promise<void>(resolve => {
          options.scheduler.setTimer(STOP_MILLISECONDS, resolve);
        }),
      ]);
      if (expected && matched === 0) {
        options.writeLog(
          `the agent host supervisor's log ${logFile} gave no download line${
            readFailure === undefined ? '' : ` (${readFailure})`
          }: the download notification has no percentage`,
        );
      }
    },
  };
}
