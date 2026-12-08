/**
 * @fileoverview The spawns of the dev container CLI on Windows. The CLI starts every program it runs, `docker`, Compose,
 * `git` and the host's lifecycle commands, in the workspace folder, and Win32 cannot start a process in a folder that has
 * a segment ending in a dot or a space, or a path longer than 258 characters: the spawn fails with ENOENT on the program.
 * The preload moves such a spawn out of the folder, keeping what the program takes of the folder.
 */

import path from 'node:path';
import {hasTrimmedSegment, spawnDirectoryOf} from 'lib-host';

/** A spawn as the wrapper passes it on: its program, its arguments and its working directory. */
export interface MovedSpawn {
  command: string;
  programArguments: string[];
  cwd: string | undefined;
  /** Variables the moved spawn adds to its environment. */
  environment?: Readonly<Record<string, string>>;
}

/** The marker the preload writes on stderr when it first moves a spawn (ADR-0010 rule 1). */
const MOVED_MARKER = 'remote-oss-cli-moved-cwd: ';

/** The program a command names, in lower case and without its `.exe`. */
function programOf(command: string): string {
  return path.win32
    .basename(command)
    .toLowerCase()
    .replace(/\.exe$/u, '');
}

/** `programArguments` with each value of a Compose file option made absolute against `folder`. */
function absoluteComposeFiles(
  programArguments: string[],
  folder: string,
): string[] {
  return programArguments.map((value, index) =>
    ['-f', '--file'].includes(programArguments[index - 1] ?? '') &&
    !path.win32.isAbsolute(value)
      ? path.win32.resolve(folder, value)
      : value,
  );
}

/** Whether `spawned` runs Compose: its own program, or the `compose` command of `docker`. */
function runsCompose(spawned: MovedSpawn): boolean {
  const program = programOf(spawned.command);
  return (
    program === 'docker-compose' ||
    (program === 'docker' && spawned.programArguments[0] === 'compose')
  );
}

/**
 * The spawn the CLI asked for, moved out of a working directory Win32 can't represent: on win32, a `cwd` with a segment
 * that ends in a dot or a space, or longer than Win32 starts a process in, runs from `temporary`. A git call for a
 * trimmed folder finds no repository there (its search ends at `temporary`, by `GIT_CEILING_DIRECTORIES`); one for a
 * folder that is only too long keeps `-C <folder>`, which git reads as a missing folder, never another. A relative
 * Compose file becomes absolute against the folder. Any other spawn, and every spawn off win32, is unchanged.
 */
export function movedSpawn(
  spawned: MovedSpawn,
  platform: NodeJS.Platform,
  temporary: string,
): MovedSpawn {
  const folder = spawned.cwd ?? '';
  const directory = spawnDirectoryOf(folder, platform, temporary);
  if (directory.cwd === undefined) {
    return spawned;
  }
  const runsGit =
    programOf(spawned.command) === 'git' &&
    !spawned.programArguments.includes('-C');
  if (runsGit && !hasTrimmedSegment(folder)) {
    return {
      ...spawned,
      programArguments: ['-C', folder, ...spawned.programArguments],
      cwd: directory.cwd,
    };
  }
  if (runsGit) {
    // Git trims a dot that ends the folder too, whatever the form of `-C`, and could answer for a sibling folder: the call
    // runs from the temporary folder, where the ceiling ends its search, so it finds no repository and never another.
    return {
      ...spawned,
      cwd: directory.cwd,
      environment: {GIT_CEILING_DIRECTORIES: path.win32.dirname(temporary)},
    };
  }
  if (runsCompose(spawned)) {
    return {
      ...spawned,
      programArguments: absoluteComposeFiles(spawned.programArguments, folder),
      cwd: directory.cwd,
    };
  }
  return {...spawned, cwd: directory.cwd};
}

/** The line the preload writes when it moves a spawn out of `folder` to `temporary`. */
export function movedCwdLine(folder: string, temporary: string): string {
  return `${MOVED_MARKER}${JSON.stringify({folder, temporary})}`;
}

/** What a stderr line says of a moved spawn, when it is the preload's marker line: undefined for any other line. */
export function movedCwdOf(
  line: string,
): {folder: string; temporary: string} | undefined {
  if (!line.startsWith(MOVED_MARKER)) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(line.slice(MOVED_MARKER.length));
    return typeof parsed === 'object' &&
      parsed !== null &&
      'folder' in parsed &&
      typeof parsed.folder === 'string' &&
      'temporary' in parsed &&
      typeof parsed.temporary === 'string'
      ? {folder: parsed.folder, temporary: parsed.temporary}
      : undefined;
  } catch {
    return undefined;
  }
}

/** The warning the Dev Containers log gets for a spawn moved out of `folder` to `temporary`. */
export function movedCwdWarning(folder: string, temporary: string): string {
  return `the folder ${folder} can't be a working directory on Windows; the dev container CLI's commands run from ${temporary}, and a relative path in initializeCommand resolves there`;
}
