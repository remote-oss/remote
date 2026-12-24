/**
 * @fileoverview The name of the askpass file of a run, apart from the code that writes it, so that the harness the
 * editor bundles can name it without bundling the tools that write it.
 */

import path from 'node:path';

/** The askpass file of the run in `runFolder`: a batch file on Windows (`platform`), which OpenSSH for Windows starts, else a shell script. */
export function askpassFileOf(
  runFolder: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(
    runFolder,
    platform === 'win32' ? 'askpass-passphrase.cmd' : 'askpass-passphrase',
  );
}
