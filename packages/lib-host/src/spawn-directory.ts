/**
 * @fileoverview The working directory of a spawn on this client: Win32 trims a dot or a space that ends a segment of a
 * path, so a folder named so cannot be a working directory, and it starts no process in a working directory longer than
 * a fixed length.
 */

/**
 * The longest working directory Win32 starts a process in, in characters of the path as passed (measured on hosted
 * Windows, #4623).
 */
const LONGEST_WORKING_DIRECTORY = 258;

/** Whether `current` has a segment, other than `.` and `..`, that ends in a dot or a space, which Win32 trims. */
export function hasTrimmedSegment(current: string): boolean {
  return current
    .split(/[\\/]/u)
    .some(
      segment => segment !== '.' && segment !== '..' && /[. ]$/u.test(segment),
    );
}

/**
 * The working directory option for a spawn on this client: on Windows, when `current` has a segment that ends in a dot
 * or a space, which Win32 trims, or is longer than Win32 starts a process in, `temporary`; otherwise none, so the spawn
 * inherits.
 */
export function spawnDirectoryOf(
  current: string,
  platform: NodeJS.Platform,
  temporary: string,
): {cwd?: string} {
  const unrepresentable =
    platform === 'win32' &&
    (hasTrimmedSegment(current) || current.length > LONGEST_WORKING_DIRECTORY);
  return unrepresentable ? {cwd: temporary} : {};
}
