/**
 * @fileoverview A folder that cannot be written, for the rows that prove what the product does when its write fails: on
 * Linux and macOS the permission bits of the folder, on Windows a deny entry in its access list, since a Windows
 * folder's mode bits do not stop a write.
 */

import {execFileSync} from 'node:child_process';
import {chmodSync} from 'node:fs';

/** What sets the permission bits of a folder. */
type ModeChanger = (folder: string, mode: number) => void;

/** The folder's access, taken away and given back. */
export interface WriteAccess {
  deny(): void;
  allow(): void;
}

/** The arguments of `icacls` that deny every user the right to create files and folders in `folder`, or take that denial away. */
export function icaclsArguments(folder: string, denied: boolean): string[] {
  return denied
    ? [folder, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)']
    : [folder, '/remove:d', '*S-1-1-0'];
}

/** The access of `folder` on `platform`, its permission bits set by `changeMode` where the platform has them. */
export function writeAccessOf(
  folder: string,
  platform: string = process.platform,
  changeMode: ModeChanger = chmodSync,
): WriteAccess {
  if (platform === 'win32') {
    return {
      deny: () => {
        execFileSync('icacls', icaclsArguments(folder, true));
      },
      allow: () => {
        execFileSync('icacls', icaclsArguments(folder, false));
      },
    };
  }
  return {
    deny: () => {
      changeMode(folder, 0o555);
    },
    allow: () => {
      changeMode(folder, 0o755);
    },
  };
}
