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
