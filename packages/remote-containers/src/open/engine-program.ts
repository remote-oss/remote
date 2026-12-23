/**
 * @fileoverview The engine check an open command makes before it goes on, and the Docker program it passes: a relative
 * `dev.containers.dockerPath` is a file of the window's folder, which runs only once that folder is trusted.
 */

import {type Executable, executableOf} from '../engine/executable.ts';
import type {ReopenPorts} from './reopen-ports.ts';

/**
 * The Docker program the setting names, after the engine check passed with `base` (the window's folder, or none while it
 * is not trusted); none when the check stopped the command, whose own dialog has shown.
 */
export async function checkedProgramOf(
  ports: Pick<ReopenPorts, 'engine' | 'dialogs' | 'settings' | 'platformOf'>,
  base: string | undefined,
): Promise<string | undefined> {
  if ((await ports.engine.firstCheck(base, ports.dialogs)) === 'stopped') {
    return undefined;
  }
  // The passed check means the setting names a program, with the window's folder as base or none.
  return (
    executableOf(
      ports.settings.dockerPath(),
      base,
      ports.platformOf(base),
    ) as Extract<Executable, {kind: 'spawn'}>
  ).file;
}

/**
 * The Docker program the setting names, with no engine check: for a command that goes on to a reload, whose own second
 * check shows what is wrong with the program once the window has reloaded. A value that names no program (a relative
 * one with no folder to resolve against) is passed as it is written.
 */
export function programOf(
  ports: Pick<ReopenPorts, 'settings' | 'platformOf'>,
  base: string | undefined,
): string {
  const executable = executableOf(
    ports.settings.dockerPath(),
    base,
    ports.platformOf(base),
  );
  return executable.kind === 'spawn' ? executable.file : executable.written;
}
