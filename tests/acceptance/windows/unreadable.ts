/**
 * @fileoverview A configuration the run makes unreadable to its own user, and what puts it back, per platform
 * (card #3439): the mode bits on Linux and macOS, a deny-read entry in the file's access list on Windows.
 */

import {execFileSync} from 'node:child_process';
import {statSync} from 'node:fs';

/** The program `makeUnreadable` runs for each of its commands. */
type ProgramRunner = (program: string, argv: string[]) => void;

/** Makes `file` unreadable to the run's own user and gives what puts it back: `chmod 000` and `chmod` back on Linux and macOS, a deny-read ACL for the current user (`icacls <file> /deny <USERDOMAIN>\<USERNAME>:(R)`) and `icacls <file> /remove:d <USERDOMAIN>\<USERNAME>` on Windows. */
export function makeUnreadable(
  file: string,
  platform: NodeJS.Platform = process.platform,
  runner: ProgramRunner = (program, argv) => {
    execFileSync(program, argv);
  },
): () => void {
  if (platform === 'win32') {
    const account = `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? ''}`;
    runner('icacls', [file, '/deny', `${account}:(R)`]);
    return (): void => {
      runner('icacls', [file, '/remove:d', account]);
    };
  }
  const mode = (statSync(file).mode & 0o777).toString(8);
  runner('chmod', ['000', file]);
  return (): void => {
    runner('chmod', [mode, file]);
  };
}
