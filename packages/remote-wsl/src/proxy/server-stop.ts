/**
 * @fileoverview The fixed script that stops the WSL server when its helper ends: it sends `TERM` to the server's process
 * only when that process runs this server's own node, so a process id that was reused is never signalled, and it waits
 * at most five seconds for the process to go. The process id and the program reach it as variables of its request, never
 * in its text.
 */
import type {ScriptRequest} from 'lib-host';

/** The variable that holds the process id the script stops. */
const PID_VARIABLE = 'REMOTE_OSS_SERVER_PID';

/** The variable that holds the path of the server's node, the program the process must be running. */
const NODE_VARIABLE = 'REMOTE_OSS_SERVER_NODE';

/** The exit status when the process is gone or has stopped. */
const STOPPED_STATUS = 0;

/** The exit status when the process id is no number. */
const BAD_PID_STATUS = 2;

/** The exit status when the process runs another program, which is not signalled. */
const NOT_OURS_STATUS = 3;

/** The exit status when the process still runs five seconds after `TERM`. */
const STILL_RUNNING_STATUS = 4;

/** The stop script (POSIX sh). Exit 0: stopped or already gone; 2: a bad pid; 3: the pid is another program's (not signalled); 4: still running 5 s after TERM. */
export const SERVER_STOP_SCRIPT: string = [
  `pid=$${PID_VARIABLE}`,
  `node=$${NODE_VARIABLE}`,
  `case $pid in ''|*[!0-9]*) exit ${String(BAD_PID_STATUS)} ;; esac`,
  `exe=$(readlink "/proc/$pid/exe" 2>/dev/null) || exit ${String(STOPPED_STATUS)}`,
  'want=$(readlink -f "$node" 2>/dev/null) || want=$node',
  `[ "$exe" = "$want" ] || exit ${String(NOT_OURS_STATUS)}`,
  `kill -TERM "$pid" 2>/dev/null || exit ${String(STOPPED_STATUS)}`,
  'count=0',
  'while [ "$count" -lt 50 ]; do',
  `  kill -0 "$pid" 2>/dev/null || exit ${String(STOPPED_STATUS)}`,
  '  sleep 0.1',
  '  count=$((count + 1))',
  'done',
  `exit ${String(STILL_RUNNING_STATUS)}`,
].join('\n');

/** The H1 request that stops the server process `processId` whose program is `serverNode`. */
export function serverStopRequest(
  processId: number,
  serverNode: string,
  cancellation: AbortSignal,
): ScriptRequest {
  return {
    script: SERVER_STOP_SCRIPT,
    interpreter: 'posixShell',
    environment: {
      [PID_VARIABLE]: String(processId),
      [NODE_VARIABLE]: serverNode,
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
