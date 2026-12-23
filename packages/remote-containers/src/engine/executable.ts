import {
  NODE_PROGRAM_LOOKUP,
  type ProgramEnvironment,
  type ProgramLookup,
  configuredProgram,
} from 'lib-host';
import {
  type HostPath,
  hostPathOf,
  hostPathOfFolder,
  WINDOWS_PATHS,
} from '../host-path.ts';

/**
 * The program a check spawns, or the news that the written value names none; a value that is relative and has no folder to
 * resolve against says so, for the line that names the setting.
 */
export type Executable =
  | {kind: 'spawn'; file: string; written: string}
  | {kind: 'notFound'; written: string; relative?: true};

/** What a bare program name is looked up in on a Windows client: the environment's `PATH`, and the files it holds. */
export interface ProgramSearch {
  environment: ProgramEnvironment;
  lookup: ProgramLookup;
}

/** The search over this process. */
const PROCESS_SEARCH: ProgramSearch = {
  environment: process.env,
  lookup: NODE_PROGRAM_LOOKUP,
};

/** The program the setting names when it names none. */
export const DEFAULT_PROGRAM = 'docker';

/** A value the shell would expand, which is not expanded here: it is spawned as it is, and does not exist. */
function isShellForm(value: string): boolean {
  return /^[~$%]/.test(value);
}

/** What a window says of its folder: the first one, and whether the window is trusted. */
export interface WindowFolder {
  folder: string | undefined;
  trusted: boolean;
}

/**
 * The base a relative `dev.containers.dockerPath` is resolved against: the window's first folder only once the window
 * is trusted, none before, since a relative value is a file of the folder and nothing of an untrusted folder runs.
 */
export function engineBaseOf(window: WindowFolder): string | undefined {
  return window.trusted ? window.folder : undefined;
}

/**
 * Whether `written` is relative by the rules of `paths`: it holds one of the host's separators and is not absolute
 * there.
 */
function relativeOn(paths: HostPath, written: string): boolean {
  return paths.holdsSeparator(written) && !paths.isAbsolute(written);
}

/**
 * The program that `dev.containers.dockerPath` names. The value is literal: nothing is expanded or split, and no
 * shell reads it. An absolute or bare name is spawned as written (a bare name is searched for on the PATH by the
 * spawn). A relative one is resolved against `base` by the rules of the host that holds it, so a Windows folder takes
 * `\` as well as `/`, and a POSIX folder, a WSL one in a Windows UI included, only `/`. With no `base`, a value that
 * is relative by the rules of the host on `platform`, where the program would run, has no program. An empty or absent
 * value names `defaultProgram`.
 */
export function executableOf(
  value: unknown,
  base: string | undefined,
  platform: string,
  defaultProgram: string = DEFAULT_PROGRAM,
  search: ProgramSearch = PROCESS_SEARCH,
): Executable {
  const written =
    typeof value === 'string' && value !== '' ? value : defaultProgram;
  if (isShellForm(written)) {
    return {kind: 'spawn', file: written, written};
  }
  const paths =
    base === undefined ? hostPathOf(platform) : hostPathOfFolder(base);
  if (relativeOn(paths, written) && base !== undefined) {
    return {kind: 'spawn', file: paths.resolve(base, written), written};
  }
  if (platform !== 'win32' || paths !== WINDOWS_PATHS) {
    return relativeOn(paths, written)
      ? {kind: 'notFound', written, relative: true}
      : {kind: 'spawn', file: written, written};
  }
  const program = configuredProgram(written, search.environment, {
    ...search.lookup,
    windows: true,
  });
  if (program.kind === 'program') {
    return {kind: 'spawn', file: program.program, written};
  }
  return program.kind === 'relative'
    ? {kind: 'notFound', written, relative: true}
    : {kind: 'notFound', written};
}

/** The file to start for `executable`: the program found, or the value as written when none was, which fails to start as a missing program does. */
export function fileOf(executable: Executable): string {
  return executable.kind === 'spawn' ? executable.file : executable.written;
}
