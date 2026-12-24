/**
 * @fileoverview The Docker engine of the WSL distro the platform workflow's Windows job starts, as the rows of a Windows
 * client read it from the Windows side: through wsl.exe, with no Docker program or engine of the Windows side.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** The WSL distro that holds the engine: the one the platform workflow's Windows job runs Docker Engine in (`Ubuntu-24.04`). */
export const DISTRO = 'Ubuntu-24.04';

/**
 * The value of `devcontainer.local_folder` for a Windows folder: its path with a lower-case drive letter and the rest as
 * it is (F-0405).
 */
export function labelOf(folder: string): string {
  return `${folder.slice(0, 1).toLowerCase()}${folder.slice(1)}`;
}

/**
 * Runs `docker` with the arguments inside the distro and gives what it printed, without its final newline. The program
 * is started directly, not through the distro's shell, which would take the backslashes of a Windows path for escapes.
 */
export async function inDistro(...dockerArguments: string[]): Promise<string> {
  const {stdout} = await execFileAsync('wsl', [
    '-d',
    DISTRO,
    '--exec',
    'docker',
    ...dockerArguments,
  ]);
  return stdout.trim();
}

/**
 * Runs `docker` with `dockerArguments` where the run has it: this machine's program, or, on a Windows client that has
 * none, the distro's through wsl.exe. Gives what the program printed.
 */
export async function runDocker(
  dockerArguments: string[],
): Promise<{stdout: string}> {
  try {
    return await execFileAsync('docker', dockerArguments);
  } catch (failure) {
    if (
      (failure as NodeJS.ErrnoException).code !== 'ENOENT' ||
      process.platform !== 'win32'
    ) {
      throw failure;
    }
    return execFileAsync('wsl', [
      '-d',
      DISTRO,
      '--exec',
      'docker',
      ...dockerArguments,
    ]);
  }
}

/** The ids of the distro's containers, running or not, of the Windows folder `folder`; empty when it has none. */
export async function distroContainersOf(folder: string): Promise<string> {
  return inDistro(
    'ps',
    '-a',
    '-q',
    '--filter',
    `label=devcontainer.local_folder=${labelOf(folder)}`,
  );
}
