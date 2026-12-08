/**
 * @fileoverview The deadline of one query to the engine: the time a call may take before its run is cancelled, which
 * ends the call's process group. The engine check and the Dev Containers view's listings share it.
 */

import type {EngineHost, EngineRunOutcome} from './engine-host.ts';
import {type BoxCounter, pausableTimer} from './pausable-timer.ts';

/** How long one query may take, in milliseconds. */
export const QUERY_TIMEOUT_MILLISECONDS = 60_000;

/** A query's cancellation, which the deadline also ends, and the way to stop the deadline's timer. */
export interface QueryDeadline {
  /** Aborted when the caller cancels or the time is up. */
  signal: AbortSignal;
  /** Whether the time ran out. */
  timedOut(): boolean;
  /** Stops the timer; the query has ended. */
  stop(): void;
}

/**
 * The deadline of a query that `cancellation` may also end. Its timer waits out the boxes of `boxes`, where a person
 * is answering.
 */
export function queryDeadline(
  setTimer: SetTimer,
  cancellation: AbortSignal,
  boxes?: BoxCounter,
): QueryDeadline {
  const expired = new AbortController();
  const stop = pausableTimer(
    setTimer,
    QUERY_TIMEOUT_MILLISECONDS,
    () => {
      expired.abort();
    },
    boxes,
  );
  return {
    signal: AbortSignal.any([cancellation, expired.signal]),
    timedOut: () => expired.signal.aborted,
    stop,
  };
}

/** The setting of a timer: calls `callback` after `milliseconds`, and gives the way to stop it. */
export type SetTimer = (
  milliseconds: number,
  callback: () => void,
) => () => void;

/**
 * Runs `argv` on `engine` with no input and the query deadline: when the time is up, or `cancellation` ends, the run's
 * process group is ended, and the outcome is the run's.
 */
export async function runUnderDeadline(
  engine: EngineHost,
  argv: readonly string[],
  setTimer: SetTimer,
  cancellation: AbortSignal,
): Promise<EngineRunOutcome> {
  const deadline = queryDeadline(setTimer, cancellation);
  try {
    return await engine.run(
      argv,
      {kind: 'none'},
      {cancellation: deadline.signal},
    );
  } finally {
    deadline.stop();
  }
}
