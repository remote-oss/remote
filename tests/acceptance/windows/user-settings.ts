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
 * What a poll of a window in a wait for a setting waits on. `openBefore` whether the window was open when the poll
 * began, `read` whether the window's read of the setting completed and what it said (`null` when it did not answer,
 * `true` when it reads the value, `false` when it reads the old value), `openAfter` whether the window is open once the
 * read ends, `pastOwnBound` whether the window's own 10 s answer bound has elapsed, and `pastOverall` whether the
 * wait's 30 s overall deadline has. A window that was not open when the poll began, or whose read failed and which is
 * closed after, is dropped; a window that reads the value is done; a window that reads the old value holds the wait
 * (`wait`) until the overall deadline cuts it (`deadline`); a window that never answers is skipped for the rest of the
 * wait once its own bound is up (`skip`), and an answered read the overall deadline cut is `deadline`.
 */
export function settingPollOutcome(
  openBefore: boolean,
  read: boolean | null,
  openAfter: boolean,
  pastOwnBound: boolean,
  pastOverall: boolean,
): 'read' | 'wait' | 'drop' | 'skip' | 'deadline' {
  if (!openBefore) {
    return 'drop';
  }
  if (read === true) {
    return 'read';
  }
  if (!openAfter) {
    return 'drop';
  }
  if (read === false) {
    return pastOverall ? 'deadline' : 'wait';
  }
  if (pastOverall) {
    return 'deadline';
  }
  if (pastOwnBound) {
    return 'skip';
  }
  return 'wait';
}
