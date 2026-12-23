/**
 * @fileoverview The progress line of a long wait for a window to connect to its container: when it is due and what it
 * says.
 */

/** The longest a wait stays silent while the Dev Containers log grows, in milliseconds. */
export const PROGRESS_MILLISECONDS = 300_000;

/** What a wait has reported: the log's length then and when, and when the wait began, in epoch milliseconds. */
export interface WaitProgress {
  length: number;
  reportedAt: number;
  startedAt: number;
}

/** The line to write now, if one is due, and the progress to carry on from. */
export interface ProgressStep {
  line: string | undefined;
  progress: WaitProgress;
}

/**
 * The step of a wait for window `name`: a line naming the seconds since the wait began and the log's last line when
 * the log has grown since the last report and `PROGRESS_MILLISECONDS` have passed since it, else none.
 */
export function progressStepOf(
  name: string,
  log: readonly string[],
  progress: WaitProgress,
  now: number,
): ProgressStep {
  const last = log.at(-1);
  if (
    last === undefined ||
    log.length <= progress.length ||
    now - progress.reportedAt < PROGRESS_MILLISECONDS
  ) {
    return {line: undefined, progress};
  }
  const seconds = Math.floor((now - progress.startedAt) / 1000);
  return {
    line: `acceptance: waiting for ${name} to connect (${String(seconds)} s): ${last}\n`,
    progress: {...progress, length: log.length, reportedAt: now},
  };
}
