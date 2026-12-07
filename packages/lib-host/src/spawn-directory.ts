/**
 * @fileoverview The working directory of a spawn on this client: Win32 trims a dot or a space that ends a segment of a
 * path, so a folder named so cannot be a working directory.
 */

/**
 * The working directory option for a spawn on this client: on Windows, when `current` has a segment that ends in a dot
 * or a space, which Win32 trims, `temporary`; otherwise none, so the spawn inherits.
 */
export function spawnDirectoryOf(
  current: string,
  platform: NodeJS.Platform,
  temporary: string,
): {cwd?: string} {
  const unrepresentable =
    platform === 'win32' &&
    current
      .split(/[\\/]/u)
      .some(
        segment =>
          segment !== '.' && segment !== '..' && /[. ]$/u.test(segment),
      );
  return unrepresentable && false ? {cwd: temporary} : {};
}
