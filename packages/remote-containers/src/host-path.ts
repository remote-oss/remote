/**
 * @fileoverview The paths of one host's file system, as a folder's own platform writes them: a local folder in a
 * Windows UI is a Windows path, joined with `\`, named by its last segment after either separator and compared without
 * regard to case or separator; every other folder, a Linux or macOS UI's own and any folder in a container or on a
 * remote host, is a POSIX path, joined and named at `/` and compared exactly.
 */

import path from 'node:path';

/** How a host's paths are joined, named and compared. */
export interface HostPath {
  /** The parts joined with the host's separator and normalised as the host does. */
  join(...parts: string[]): string;
  /** The folder that holds `value`, as the host writes it; `value` itself at the root. */
  dirname(value: string): string;
  /** The last segment of `value` with its trailing separators dropped; the value when nothing is left (BR-3). */
  nameOf(value: string): string;
  /** Whether `left` and `right` name the same place on the host. */
  equal(left: string, right: string): boolean;
  /** Whether `value` holds a separator of the host. */
  holdsSeparator(value: string): boolean;
  /** Whether `value` is absolute by the host's rule. */
  isAbsolute(value: string): boolean;
  /** `relative` resolved against the absolute `base`, as the host resolves it. */
  resolve(base: string, relative: string): string;
}

/** The last non-empty segment of `value` between `separators`, or the value itself when it has none. */
function lastSegment(value: string, separators: RegExp): string {
  return (
    value
      .split(separators)
      .filter(segment => segment !== '')
      .at(-1) ?? value
  );
}

/** A Windows path in one spelling: both separators as `\`, and every letter, the drive's too, in lower case. */
function windowsKey(value: string): string {
  return value.replaceAll('/', '\\').toLowerCase();
}

/** The paths of a Windows host. */
export const WINDOWS_PATHS: HostPath = {
  join: (...parts) => path.win32.join(...parts),
  dirname: value => path.win32.dirname(value),
  nameOf: value => lastSegment(value, /[\\/]/),
  equal: (left, right) => windowsKey(left) === windowsKey(right),
  holdsSeparator: value => /[\\/]/.test(value),
  isAbsolute: value => path.win32.isAbsolute(value),
  resolve: (base, relative) => path.win32.resolve(base, relative),
};

/** The paths of a POSIX host. */
export const POSIX_PATHS: HostPath = {
  join: (...parts) => path.posix.join(...parts),
  dirname: value => path.posix.dirname(value),
  nameOf: value => lastSegment(value, /\//),
  equal: (left, right) => left === right,
  holdsSeparator: value => value.includes('/'),
  isAbsolute: value => path.posix.isAbsolute(value),
  resolve: (base, relative) => path.posix.resolve(base, relative),
};

/** The paths of the UI's own host, for the platform the editor's UI runs on. */
export function hostPathOf(platform: string): HostPath {
  return platform === 'win32' ? WINDOWS_PATHS : POSIX_PATHS;
}

/** A path in a Windows form: it starts with a drive letter and a separator, or with the two backslashes of a UNC path. */
const WINDOWS_FORM = /^(?:[A-Za-z]:[\\/]|\\\\)/u;

/**
 * The paths of the host that holds `folder`, told by its form: a drive-letter or UNC folder is a Windows UI's local one,
 * and any other, which starts with `/`, is a POSIX host's.
 */
export function hostPathOfFolder(folder: string): HostPath {
  return WINDOWS_FORM.test(folder) ? WINDOWS_PATHS : POSIX_PATHS;
}
