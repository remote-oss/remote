/**
 * @fileoverview The silence watchdog of the steps in a WSL distribution: a decorator of the host
 * channel that restarts a timer on every line a script writes and ends the run when the timer fires, as a timeout.
 * The channel ends the script's process tree on the cancel the watchdog raises, which kills `wsl.exe`.
 */

import {type HostChannel, hostPathOf, type ScriptOutcome} from 'lib-host';

/** How long a step in the distro may write no line before the watchdog ends it. */
export const SILENCE_MILLISECONDS = 90_000;

/** A timer: calls `callback` after `milliseconds`; the returned function cancels it. */
export type SetTimer = (
  milliseconds: number,
  callback: () => void,
) => () => void;

/** The cancel of a timer that is not armed yet. */
function nothingArmed(): void {
  return undefined;
}

/** The text of the failure of a run that wrote no line for `SILENCE_MILLISECONDS`. */
const SILENCE_DETAIL = `no output line for ${String(SILENCE_MILLISECONDS / 1000)} s`;

/** `channel` with every script run ended after `SILENCE_MILLISECONDS` without an output line, as a `timeout` failure. */
export function silenceWatched(
  channel: HostChannel,
  setTimer: SetTimer,
): HostChannel {
  return {
    runScript: async (request, onLine): Promise<ScriptOutcome> => {
      const ended = new AbortController();
      const state = {silent: false, disarm: nothingArmed};
      function startTimer(): void {
        state.disarm();
        state.disarm = setTimer(SILENCE_MILLISECONDS, () => {
          state.silent = true;
          ended.abort();
        });
      }
      startTimer();
      const outcome = await channel.runScript(
        {
          ...request,
          cancellation: AbortSignal.any([request.cancellation, ended.signal]),
        },
        line => {
          startTimer();
          onLine(line);
        },
      );
      state.disarm();
      return state.silent && !request.cancellation.aborted
        ? {kind: 'failed', failure: {kind: 'timeout', detail: SILENCE_DETAIL}}
        : outcome;
    },
    copyToHost: request => channel.copyToHost(request),
    identity: () => channel.identity(),
    platformHint: () => channel.platformHint(),
    clientPathOnHost: localFile => hostPathOf(channel, localFile),
  };
}
