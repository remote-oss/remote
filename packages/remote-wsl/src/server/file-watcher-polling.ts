/**
 * @fileoverview The value of the server's `--file-watcher-polling` option for a WSL distribution.
 */

const DEFAULT_MILLISECONDS = 5000;
const MINIMUM_MILLISECONDS = 500;

/**
 * The milliseconds of the server's file-watcher polling for a distribution of WSL `version`, or 0 for no option. Only
 * the boolean `true` of `polling` on WSL 1 enables it. The interval is raised to a whole number of milliseconds, at least
 * 500 and at most the largest safe integer, so that a huge value is never written to the server in exponent notation; a
 * value that is not a number, `NaN` and the infinities included, gives 5000.
 */
export function fileWatcherPolling(
  version: 1 | 2,
  polling: unknown,
  interval: unknown,
): number {
  if (version !== 1 || polling !== true) {
    return 0;
  }
  return typeof interval === 'number' && Number.isFinite(interval)
    ? Math.min(
        Number.MAX_SAFE_INTEGER,
        Math.max(MINIMUM_MILLISECONDS, Math.ceil(interval)),
      )
    : DEFAULT_MILLISECONDS;
}
