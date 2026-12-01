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
