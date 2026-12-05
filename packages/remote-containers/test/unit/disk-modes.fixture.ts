/**
 * @fileoverview What a row may ask of this machine's disk about modes: a POSIX disk keeps the mode bits and the
 * permissions a row sets, a Windows disk does not (a folder made `0o700` reads back `0o777`, and `chmod 0o111` leaves it
 * listable), so the cells that read them back are asserted on a disk that keeps them.
 */

/** Whether this machine's disk keeps the mode bits and permissions the rows set. */
export const KEEPS_MODES = process.platform !== 'win32';

/** `value` on a disk that keeps modes, and `undefined` on one that does not: the same wrap on the actual and the expected cell. */
export function whereModesAreKept<Value>(value: Value): Value | undefined {
  return KEEPS_MODES ? value : undefined;
}

/** What `read` gives on a disk that keeps modes, and `undefined` on one that does not, where `read` is not called at all. */
export function readWhereModesAreKept<Value>(
  read: () => Value,
): Value | undefined {
  return KEEPS_MODES ? read() : undefined;
}
