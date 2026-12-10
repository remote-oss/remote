/**
 * @fileoverview The two operations left of the background download of the server: with no extension API that reports
 * an editor update, nothing is prefetched, so a log line says so when the setting is on, and each connect records that
 * its platform was used. Nothing reads the recorded time while no background download exists.
 */

/** The log line of `announce`. */
export const NO_BACKGROUND_DOWNLOAD_LINE =
  'remote.WSL.downloadInBackground is on, but no server is downloaded in the background: the editor reports no update to extensions.';

/**
 * Writes one log line when `downloadInBackground` is on. The setting's default is on, so the caller passes its
 * effective value; only the boolean `true` counts, and any other value writes nothing.
 */
export function announce(
  downloadInBackground: unknown,
  logLine: (line: string) => void,
): void {
  if (downloadInBackground === true) {
    logLine(NO_BACKGROUND_DOWNLOAD_LINE);
  }
}

/** Records that `platform` was used now: the global state key `usageTime.<platform>`, in epoch milliseconds. */
export async function recordUse(
  platform: string,
  store: {update(key: string, value: unknown): PromiseLike<void>},
  now: () => number,
): Promise<void> {
  try {
    await store.update(`usageTime.${platform}`, now());
  } catch {
    // The record is a convenience of the stored state: a connect does not fail for it.
  }
}
