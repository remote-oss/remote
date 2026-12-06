/**
 * @fileoverview What the rows of a Windows machine with no WSL share: the guard that the machine is in that state, the
 * error the commands show (F-6202 S063) and what a window must keep as it was when a command only shows it.
 */

import {strictEqual} from 'node:assert';
import {runCommand} from '../../../tools/command-runner.ts';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {waitFor} from '../windows/harness.ts';
import {type ToastDetails, toastDetails} from '../windows/renderer.ts';

/** The error of S063. */
export const NOT_DETECTED =
  'Windows Subsystem for Linux not detected. The WSL extension requires Windows 10 with the Windows Subsystem for Linux feature installed.';

/** The buttons of that error, in the order they are shown. */
export const BUTTONS: readonly string[] = ['Install Now', 'Documentation'];

/** The page the Documentation button opens. */
export const INSTALL_PAGE =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-wsl/installing-wsl.md';

/** What `wsl.exe --status` prints when the feature is not installed. */
const NOT_INSTALLED = 'Windows Subsystem for Linux is not installed';

/**
 * Fails unless this machine has no WSL: `wsl.exe --status` must end non-zero with the not-installed sentence, decoded
 * from UTF-16LE. A row that starts here fails here and not in a later assertion about the product.
 */
export function guardAbsent(): void {
  const result = runCommand('wsl.exe', ['--status']);
  const text = wslText(`${result.stdout}${result.stderr}`);
  strictEqual(
    result.status !== 0 && text.includes(NOT_INSTALLED),
    true,
    `this machine has WSL: wsl.exe --status ended ${String(result.status)} with ${JSON.stringify(text)}`,
  );
}

/** The toasts of window `name` that show the error, after a wait for the first one. */
export async function errorToasts(name: string): Promise<ToastDetails[]> {
  await waitFor(
    `the not-detected error in window ${name}`,
    async () =>
      (await toastDetails(name)).some(each => each.message === NOT_DETECTED),
    30_000,
  );
  return (await toastDetails(name)).filter(
    each => each.message === NOT_DETECTED,
  );
}
