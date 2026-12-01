/**
 * @fileoverview What the reload after the give-up may take (F-0502 AC-5, card #3517): the bounds of the row that tells a
 * reload that connects at once from one that waits for another reconnection cycle. The resolver must start promptly after
 * the click, whatever the platform: a reload that waited for a cycle would start its resolve about 30 s late. The length of
 * the resolve is a platform bound, measured on the macOS runner, whose engine runs each container call in tenths of a
 * second to seconds; and the window's connected state has only a ceiling that says it is alive, since core's own sockets
 * and first remote call, which come after our resolve, took 15 to 60 s there.
 */

/** How soon after the click the reloaded window's resolve must have begun, on every platform. */
export const RELOAD_RESOLVE_STARTS_WITHIN_MILLISECONDS = 10_000;

/**
 * The longest our own resolve of the reload may take (`Resolving Remote: <n> ms`) where it has a measured bound: on
 * macOS, the largest of the twelve reads of the hosted runner (5.9 to 18.2 s, the next largest 12.5 s) times 1.5,
 * rounded up to the second. Elsewhere the row has the one bound on the whole reload that it has always had.
 */
export function reloadResolveMilliseconds(
  platform: string = process.platform,
): number | undefined {
  return platform === 'darwin' ? 28_000 : undefined;
}

/**
 * How long the window may take to be connected after the click: on macOS a liveness ceiling, since what comes after our
 * resolve is core's and does not separate the excluded case; elsewhere the eight seconds the whole reload has had.
 */
export function reloadConnectedMilliseconds(
  platform: string = process.platform,
): number {
  return platform === 'darwin' ? 120_000 : 8_000;
}
