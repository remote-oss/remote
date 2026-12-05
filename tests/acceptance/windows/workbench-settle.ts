/**
 * @fileoverview The wait that lets a window reach core's last workbench phase before its connection ends. Core shows
 * "Cannot reconnect. Please reload the window." through a listener that is a workbench contribution of the last phase,
 * `LifecyclePhase.Eventually` ([oss] `src/vs/workbench/contrib/remote/browser/remote.contribution.ts`). Nothing in the
 * window shows that phase at the log level a launch runs at, so a row waits a fixed time: the phase came 2.1 s after the
 * window's agent had activated in a trace-level run, and the dialog showed after a 12 s wait. A connection that ends
 * before the phase has no listener for its permanent failure, and core never shows the dialog (cards #2753, #3762). The
 * wait avoids core's timing; it does not cure it.
 */

/** How long a window is given after its connect before its connection ends, in milliseconds. */
export const WORKBENCH_SETTLED_MILLISECONDS = 15_000;

/** Waits for the window that connected a moment ago to reach core's last workbench phase. */
export function workbenchSettled(
  milliseconds: number = WORKBENCH_SETTLED_MILLISECONDS,
): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}
