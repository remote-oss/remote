/**
 * @fileoverview The time the queries of one attempt of the first check share: the engine's context read and each query
 * draw from one budget, so that a program that never exits gives its dialog after the budget and not after a bound for
 * each query. A box a person is answering stops the clock, as it stops a single query's timer.
 */

import type {BoxCounter} from './pausable-timer.ts';

/** How long one query of the engine's program may take, in milliseconds, and how long the queries of one attempt of the first check may take together. */
export const QUERY_TIMEOUT_MILLISECONDS = 60_000;

/** What one attempt of a check may spend on its queries. */
export interface QueryBudget {
  /** Whether nothing is left, so that no further query may start. */
  spent(): boolean;
  /**
   * Starts the timer of one query over what is left of the budget: it calls `callback` when that has run, and gives the
   * way to stop it, which takes what the query used from the budget. The clock stops while a box is open.
   */
  timerFor(callback: () => void): () => void;
}

/** A budget of `milliseconds` over `setTimer`, read with `clock`, that waits out the boxes of `boxes`. */
export function queryBudget(
  milliseconds: number,
  setTimer: (milliseconds: number, callback: () => void) => () => void,
  clock: () => number,
  boxes: BoxCounter | undefined,
): QueryBudget {
  let left = milliseconds;
  return {
    spent: () => left <= 0,
    timerFor: callback => {
      let running: {cancel: () => void; since: number} | undefined;
      function start(): void {
        running = {
          since: clock(),
          cancel: setTimer(left, () => {
            left = 0;
            running = undefined;
            callback();
          }),
        };
      }
      function stop(): void {
        if (running !== undefined) {
          running.cancel();
          left = Math.max(0, left - (clock() - running.since));
          running = undefined;
        }
      }
      if (boxes === undefined || boxes.openBoxes() === 0) {
        start();
      }
      const stopListening = boxes?.onBoxes(open => {
        if (open > 0) {
          stop();
        } else if (running === undefined && left > 0) {
          start();
        }
      });
      return () => {
        stop();
        stopListening?.();
      };
    },
  };
}
