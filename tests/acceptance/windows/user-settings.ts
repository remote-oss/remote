/**
 * @fileoverview The form a window reports for a user setting, in the terms the rows wait on it. It imports nothing
 * from the harness or the editor, so that the tools project can test it.
 */

/**
 * Whether the form a window reports for a setting matches what a write of `value` leaves: `read` is what `settingIn`
 * reports for the setting's value, `inUserScope` whether the window's user settings hold it. `value` of `undefined`
 * is a removal, so the user scope holds it no more, and the read's form is no part of the wait; `null` is held in the
 * user scope as a key with `null`, which reads as none, so the read's form alone carries it.
 */
export function readsSetting(
  read: unknown,
  inUserScope: boolean,
  value: unknown,
): boolean {
  if (value === undefined) {
    return !inUserScope;
  }
  return (
    JSON.stringify(read) === JSON.stringify(value) &&
    (value === null || inUserScope)
  );
}

/**
 * What a poll of a window in a wait for a setting waits on: `openBefore` whether the window was open when the poll
 * began, `read` whether the window's read of the setting completed and what it said (`null` when it did not: its read
 * failed or its deadline came first), and `openAfter` whether the window is open once the read ends. A window that was
 * not open when the poll began no longer matters, and neither does a window whose read failed and which is closed
 * after — it ended; a window that reloaded is still waited for.
 */
export function settingPollOutcome(
  openBefore: boolean,
  read: boolean | null,
  openAfter: boolean,
): 'read' | 'wait' | 'drop' {
  if (!openBefore) {
    return 'drop';
  }
  if (read === true) {
    return 'read';
  }
  if (read === null && !openAfter) {
    return 'drop';
  }
  return 'wait';
}
