/**
 * @fileoverview One shell kept open on an engine host: a command line is written to its standard input and the reply is
 * read back, for the round trips of the developer command Test Connection.
 */

import type {EngineHost, EngineProcess} from '../engine/engine-host.ts';

/** The word the probe command prints, and the blank line that follows it. */
export const PROBE_WORD = 'ok';

/** The probe command: it prints its word on a line of its own and then a blank line. */
export const PROBE_COMMAND = `echo ${PROBE_WORD}; echo`;

/** What a reply to the probe ends with. */
const REPLY_END = `${PROBE_WORD}\n\n`;

/** How long a round trip waits for its reply, in milliseconds. */
export const ROUND_TRIP_BOUND_MILLISECONDS = 5 * 60 * 1000;

/** How long a closing shell is given to end before it is killed, in milliseconds. */
export const CLOSE_MILLISECONDS = 5000;

/** How long a shell's round trip and its closing are waited for, in milliseconds. */
export interface ShellBounds {
  roundTripMilliseconds?: number;
  closeMilliseconds?: number;
}

/** A shell that is open. */
export interface ShellSession {
  /** Sends the probe and resolves with what the shell replied, or rejects with why it didn't. */
  roundTrip(): Promise<string>;
  /** Ends the shell's input and resolves once it has ended, killing it when it takes too long. */
  close(): Promise<void>;
}

/** Why a shell that ended is described, in the words of the editor's own shell server. */
function terminatedAs(status: number | undefined, stderr: string): Error {
  return new Error(
    `Shell server terminated (code: ${status === undefined ? 'null' : String(status)}, signal: null) ${stderr.trim()}`.trim(),
  );
}

/**
 * Starts `argv` on `host` and keeps it open: rejects with the start's failure in the editor's words when the program
 * can't start. A round trip waits `bounds.roundTripMilliseconds` for its reply, and a close `bounds.closeMilliseconds` before it kills the shell.
 */
export async function openShell(
  host: EngineHost,
  argv: readonly string[],
  cancellation: AbortSignal,
  bounds: ShellBounds = {},
): Promise<ShellSession> {
  const roundTripBound =
    bounds.roundTripMilliseconds ?? ROUND_TRIP_BOUND_MILLISECONDS;
  const closeBound = bounds.closeMilliseconds ?? CLOSE_MILLISECONDS;
  const spawned = await host.spawn(argv, {cancellation});
  if (spawned.kind === 'failed') {
    throw new Error(`Shell server failed: Error: ${spawned.detail}`);
  }
  const shell: EngineProcess = spawned.process;
  let stdout = '';
  let stderr = '';
  let ended: {status: number | undefined} | undefined;
  const waiting = new Set<() => void>();
  function wake(): void {
    for (const listener of [...waiting]) {
      listener();
    }
  }
  shell.stdout.on('data', (chunk: Buffer | string) => {
    stdout += String(chunk);
    wake();
  });
  shell.stderr.on('data', (chunk: Buffer | string) => {
    stderr += String(chunk);
  });
  void shell.exited.then(status => {
    ended = {status};
    wake();
  });
  function roundTrip(): Promise<string> {
    stdout = '';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(check);
        reject(
          new Error(
            `the round trip did not answer within ${String(roundTripBound)} ms`,
          ),
        );
      }, roundTripBound);
      function check(): void {
        if (stdout.endsWith(REPLY_END)) {
          clearTimeout(timer);
          waiting.delete(check);
          resolve(stdout);
        } else if (ended !== undefined) {
          clearTimeout(timer);
          waiting.delete(check);
          reject(terminatedAs(ended.status, stderr));
        }
      }
      waiting.add(check);
      shell.stdin.write(`${PROBE_COMMAND}\n`);
      check();
    });
  }
  async function close(): Promise<void> {
    if (ended !== undefined) {
      return;
    }
    const timer = setTimeout(() => {
      shell.kill();
    }, closeBound);
    shell.stdin.end();
    await shell.exited;
    clearTimeout(timer);
  }
  return {roundTrip, close};
}
