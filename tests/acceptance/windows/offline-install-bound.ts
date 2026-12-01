/**
 * @fileoverview How long an extension that is not in the shared cache may take to be installed in a container with no
 * network (F-0505 AC-21, row `c105-offline`, card #3517). Linux Docker takes about 6 s: the server's gallery query fails
 * after a DNS wait of about 5 s, then the install is relayed to the client and finished in about 2 s. On the macOS runners'
 * colima engine the same steps took 28.6 to 51.5 s (the DNS wait 8 to 11 s, the relayed download 6 to 12 s, the extraction
 * of the VSIX 22 to 32 s on the VM's disk), which is the engine's and is recorded in issue #3550.
 */

/** How long the row waits for the extension to appear before it reads whether it did: a hang of minutes still fails. */
export const OFFLINE_INSTALL_WAIT_MILLISECONDS = 120_000;

/**
 * How long after the window connects the offline extension may be installed: 10 s where the row was written, and on macOS
 * the largest of four hosted reads (51.5 s) times 1.5, rounded up to the second. Windows has no measurement and keeps 10 s.
 */
export function offlineInstallMilliseconds(
  platform: string = process.platform,
): number {
  return platform === 'darwin' ? 80_000 : 10_000;
}

/**
 * The line the row prints with its measured time on every run, which on macOS names the issue that records the limit: when
 * a run passes the bound, the phase that grew is read in the server's log before the bound is touched.
 */
export function offlineInstallLine(
  seconds: number,
  platform: string = process.platform,
): string {
  const measured = `F-0505 AC-21: the offline extension was installed ${String(seconds)} s after the window connected`;
  return platform === 'darwin'
    ? `${measured}; on macOS the bound is ${String(offlineInstallMilliseconds(platform) / 1000)} s and the limit is recorded in issue #3550`
    : measured;
}
