/**
 * @fileoverview The Windows drive-path forms of a container bind's source, shared by the engine stand-in and the rows
 * that compare a mount's source as the engine reports it. No main block, so a suite bundle that imports it holds no
 * top-level await.
 */

import {realpathSync} from 'node:fs';

/** A path on a Windows drive, `C:\…` or `c:/…`. */
export const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** The long form of `source` on this machine (`RUNNER~1` spelled out), or `source` itself when it does not exist. */
export function longPath(source: string): string {
  try {
    return realpathSync.native(source);
  } catch {
    return source;
  }
}

/** The distro's `/mnt/<drive>/…` path of the long form of `source`, a Windows drive path. */
export function longPathOfDrive(
  source: string,
  longPathOf: (source: string) => string,
): string {
  const long = longPathOf(source);
  return `/mnt/${long.charAt(0).toLowerCase()}${long.slice(2).replaceAll('\\', '/')}`;
}

/** The distro's `/mnt/<drive>/…` path of a Windows drive path's long form, or undefined for any other path. */
export function distroPathOf(
  source: string,
  longPathOf: (source: string) => string,
): string | undefined {
  return DRIVE_PATH.test(source)
    ? longPathOfDrive(source, longPathOf)
    : undefined;
}
