/**
 * @fileoverview Which windows a row left behind (card #3534): the part of the root hooks that decides, with no access to
 * the editor, so that its rules are unit-tested.
 */

/** The windows a row opened that are still open after it: open now, not open before it, and not the launch's own `local`. */
export function windowsLeftBy(
  openBefore: readonly string[],
  openNow: readonly string[],
): string[] {
  return openNow.filter(name => name !== 'local' && !openBefore.includes(name));
}

/** How long closing one window may take, in milliseconds: the close is bounded at 60 s, a second close at 30 s, and a margin. */
const CLOSE_MILLISECONDS_EACH = 120_000;

/** What the hook needs beyond the closes: reading which windows are open, and printing. */
const CLOSE_MILLISECONDS_BASE = 30_000;

/** How long the hook may take to close `count` windows: a failed hook makes mocha skip the rest of the launch. */
export function closeMillisecondsFor(count: number): number {
  return CLOSE_MILLISECONDS_BASE + CLOSE_MILLISECONDS_EACH * count;
}

/** The windows of `left` that are still open in `openNow`: the ones a close did not take. */
export function stillOpenAfter(
  left: readonly string[],
  openNow: readonly string[],
): string[] {
  return left.filter(name => openNow.includes(name));
}

/** The settings of a user settings file's bytes: none when there is no file. */
function settingsOf(bytes: string | undefined): Record<string, unknown> {
  return bytes === undefined
    ? {}
    : (JSON.parse(bytes) as Record<string, unknown>);
}

/** The user settings keys whose value differs between the bytes of the file before a row and now, in the order they appear. */
export function leakedSettingKeys(
  bytesBefore: string | undefined,
  bytesNow: string | undefined,
): string[] {
  const before = settingsOf(bytesBefore);
  const now = settingsOf(bytesNow);
  return [...new Set([...Object.keys(now), ...Object.keys(before)])].filter(
    key => JSON.stringify(before[key]) !== JSON.stringify(now[key]),
  );
}
