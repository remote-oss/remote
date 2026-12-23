/**
 * @fileoverview The fixed scripts of the WSL server's process: one reads its start time when its helper starts, and one
 * stops it when its helper ends. The stop sends `TERM` only when the process runs this server's own node and started at
 * the time that was read, so a process id that was reused is never signalled, even by a later server of the same node
 * after the distro restarted, and it waits at most five seconds for the process to go. The values reach the scripts as
 * variables of their requests, never in their text.
 */
import type {ScriptRequest} from 'lib-host';

/** The variable that holds the process id the script stops. */
const PID_VARIABLE = 'REMOTE_OSS_SERVER_PID';

/** The variable that holds the path of the server's node, the program the process must be running. */
const NODE_VARIABLE = 'REMOTE_OSS_SERVER_NODE';

/** The variable that holds the start time the process must have, as `/proc/<pid>/stat` gives it. */
const START_VARIABLE = 'REMOTE_OSS_SERVER_START';

/** The exit status when the process is gone or has stopped. */
const STOPPED_STATUS = 0;

/** The exit status when the process id is no number. */
const BAD_PID_STATUS = 2;

/** The exit status when the process runs another program or started at another time, which is not signalled. */
const NOT_OURS_STATUS = 3;

/** The exit status when the process still runs five seconds after `TERM`. */
const STILL_RUNNING_STATUS = 4;

/** The exit status of the start-time script when the process is gone. */
const GONE_STATUS = 1;

/**
 * The lines that set `start` to the start time of the process `$pid` (field 22 of `/proc/<pid>/stat`, counted after the
 * parenthesised program name, which may hold spaces), or exit with `goneStatus` when the process is gone.
 */
function startTimeLines(goneStatus: number): string[] {
  return [
    `stat=$(cat "/proc/$pid/stat" 2>/dev/null) || exit ${String(goneStatus)}`,
    'rest=${stat##*) }',
    'set -- $rest',
    'shift 19',
    'start=$1',
  ];
}

/** The lines that refuse a process id that is no number. */
const PID_LINES: readonly string[] = [
  `pid=$${PID_VARIABLE}`,
  `case $pid in ''|*[!0-9]*) exit ${String(BAD_PID_STATUS)} ;; esac`,
];

/** The start-time script (POSIX sh): it writes the start time of the process. Exit 0: written; 1: gone; 2: a bad pid. */
export const SERVER_START_TIME_SCRIPT: string = [
  ...PID_LINES,
  ...startTimeLines(GONE_STATUS),
  'printf \'%s\\n\' "$start"',
].join('\n');

/**
 * The stop script (POSIX sh). Exit 0: stopped or already gone; 2: a bad pid; 3: the pid is another program's or another
 * start's (not signalled); 4: still running 5 s after TERM.
 */
export const SERVER_STOP_SCRIPT: string = [
  ...PID_LINES,
  `node=$${NODE_VARIABLE}`,
  `exe=$(readlink "/proc/$pid/exe" 2>/dev/null) || exit ${String(STOPPED_STATUS)}`,
  'want=$(readlink -f "$node" 2>/dev/null) || want=$node',
  `[ "$exe" = "$want" ] || exit ${String(NOT_OURS_STATUS)}`,
  ...startTimeLines(STOPPED_STATUS),
  `[ -n "$start" ] && [ "$start" = "$${START_VARIABLE}" ] || exit ${String(NOT_OURS_STATUS)}`,
  `kill -TERM "$pid" 2>/dev/null || exit ${String(STOPPED_STATUS)}`,
  'count=0',
  'while [ "$count" -lt 50 ]; do',
  `  kill -0 "$pid" 2>/dev/null || exit ${String(STOPPED_STATUS)}`,
  '  sleep 0.1',
  '  count=$((count + 1))',
  'done',
  `exit ${String(STILL_RUNNING_STATUS)}`,
].join('\n');

/** The H1 request that reads the start time of the server process `processId`. */
export function serverStartTimeRequest(
  processId: number,
  cancellation: AbortSignal,
): ScriptRequest {
  return {
    script: SERVER_START_TIME_SCRIPT,
    interpreter: 'posixShell',
    environment: {[PID_VARIABLE]: String(processId)},
    input: {kind: 'text', text: ''},
    cancellation,
  };
}

/** The start time in the lines of a start-time script that ended with status 0, or undefined when they hold none. */
export function serverStartTimeOf(
  lines: readonly string[] | undefined,
): string | undefined {
  const start = lines?.[0]?.trim();
  return start !== undefined && /^[0-9]+$/.test(start) ? start : undefined;
}

/**
 * The H1 request that stops the server process `processId` whose program is `serverNode` and whose start time is
 * `startTime`; an empty start time, one that could not be read, matches no process.
 */
export function serverStopRequest(
  processId: number,
  serverNode: string,
  startTime: string,
  cancellation: AbortSignal,
): ScriptRequest {
  return {
    script: SERVER_STOP_SCRIPT,
    interpreter: 'posixShell',
    environment: {
      [PID_VARIABLE]: String(processId),
      [NODE_VARIABLE]: serverNode,
      [START_VARIABLE]: startTime,
    },
    input: {kind: 'text', text: ''},
    cancellation,
  };
}

/** What a stop's exit status means. */
export function serverStopResult(
  status: number,
): 'stopped' | 'badPid' | 'notOurs' | 'stillRunning' | 'unknown' {
  switch (status) {
    case STOPPED_STATUS:
      return 'stopped';
    case BAD_PID_STATUS:
      return 'badPid';
    case NOT_OURS_STATUS:
      return 'notOurs';
    case STILL_RUNNING_STATUS:
      return 'stillRunning';
    default:
      return 'unknown';
  }
}
