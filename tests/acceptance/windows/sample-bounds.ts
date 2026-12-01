/**
 * @fileoverview The rules of three rows whose bounds a platform's engine speed moves (card #3517): where the row was
 * written (Linux and Windows) each keeps the bound it has always had, and on macOS, where the hosted runner's engine ran
 * a connect in 6 to 12 s, each takes a rule that follows from its own measured reads and still tells what it excludes.
 */

/** What athena ruled (#1204) for the spec's 1 s of a connect to a running container and of its S087. */
const TOAST_BOUND_MILLISECONDS = 1500;

/**
 * How much longer than the connect it announces S087 may stay on screen on macOS: the toast was up 0.5 to 0.8 s less than
 * the reuse's own connect in five reads, and 0.05 to 0.12 s more on Linux, whose bound of 1.5 s is about 0.8 s over the
 * connect.
 */
const TOAST_OVERSTAY_MILLISECONDS = 800;

/**
 * Whether S087 of a reuse was on screen briefly: under 1.5 s where the row was written; on macOS, where the connect
 * itself takes 5.7 to 11.4 s, under 0.8 s longer than that connect.
 */
export function toastBrief(
  onScreenMilliseconds: number,
  connectMilliseconds: number,
  platform: string = process.platform,
): boolean {
  return platform === 'darwin'
    ? onScreenMilliseconds - connectMilliseconds < TOAST_OVERSTAY_MILLISECONDS
    : onScreenMilliseconds < TOAST_BOUND_MILLISECONDS;
}

/** What athena ruled for a dialog that must come at once after a reopen: 1.5 s. */
const DIALOG_BOUND_MILLISECONDS = 1500;

/**
 * Whether the dialog of a configuration that fails at once came at once: within 1.5 s where the row was written; on macOS,
 * where it took 4.3 to 4.6 s, before half of the shortest of the cases that retry before they fail (36 s there, 6 s on
 * Linux), so that a dialog that waited for a retry cycle still fails.
 */
export function dialogComesAtOnce(
  atOnceMilliseconds: number,
  retryMilliseconds: readonly number[],
  platform: string = process.platform,
): boolean {
  return platform === 'darwin'
    ? retryMilliseconds.length > 0 &&
        atOnceMilliseconds < Math.min(...retryMilliseconds) / 2
    : atOnceMilliseconds <= DIALOG_BOUND_MILLISECONDS;
}

/**
 * Whether, among the samples that read Opening Remote..., the first show no Configuring text and the text shows only in
 * the last ones: it may appear a moment before the indicator flips (F-0415 AC-4). On macOS the last sample may read the
 * indicator still Opening Remote... after the text is gone, since the two reads of a sample are not one: one such trailing
 * sample is not a text shown early.
 */
export function configuringOnlyAtTheEnd(
  flags: readonly boolean[],
  platform: string = process.platform,
): boolean {
  const firstShown = flags.indexOf(true);
  const shown = flags.slice(firstShown);
  const trailing = platform === 'darwin' ? shown.slice(0, -1) : shown;
  return flags[0] === false && (firstShown === -1 || trailing.every(Boolean));
}
