/**
 * @fileoverview What the rows of the launch `containers-dwsl` share: Docker Desktop's default WSL distro, a program run
 * in it, and a Remote - WSL window on a folder of it.
 */

import path from 'node:path';
import {openAddress} from '../windows/explorer-folders.ts';
import {waitFor} from '../windows/harness.ts';
import {
  indicatorFor,
  indicatorOf,
  inDistro,
} from '../wsl/wsl-windows-support.ts';

/** The WSL distro Docker Desktop makes its default, and whose integration the platform workflow's job turns on. */
export const DESKTOP_DISTRO = 'Ubuntu-24.04';

/** How long a Remote - WSL window may take to connect: a fresh one downloads and installs the server in the distro. */
const CONNECT_MILLISECONDS = 300_000;

/** Runs `command` in the Docker Desktop distro and gives what it printed. */
export function inDesktopDistro(...command: string[]): string {
  return inDistro(DESKTOP_DISTRO, ...command);
}

/**
 * Opens `folder` of the Docker Desktop distro in a new Remote - WSL window, named by the folder's last part, and waits
 * until the window's indicator names the distro; gives the window's name.
 */
export async function wslFolderWindow(folder: string): Promise<string> {
  const name = path.posix.basename(folder);
  await openAddress(`vscode-remote://wsl+${DESKTOP_DISTRO}${folder}`, name);
  await waitFor(
    `window ${name} to connect to ${DESKTOP_DISTRO}`,
    async () =>
      (await indicatorOf(name)).includes(indicatorFor(DESKTOP_DISTRO)),
    CONNECT_MILLISECONDS,
  );
  return name;
}
