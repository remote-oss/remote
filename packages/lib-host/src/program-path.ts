/**
 * @fileoverview Where a Windows client's programs are: a system program by its absolute path under `SystemRoot`, a
 * program on `PATH` by the folders `PATH` names as absolute paths and never the current folder, and the program a
 * setting names, which is an absolute path, a bare name found on `PATH`, or refused as relative. A client that is not
 * Windows starts its programs by name, as `execvp` searches `PATH` without the current folder.
 */
import {statSync} from 'node:fs';
import path from 'node:path';

/** An environment as a process holds it; on Windows its names are read without regard to case. */
export type ProgramEnvironment = Readonly<Record<string, string | undefined>>;

/** What a program lookup asks of the system, which a row replaces. */
export interface ProgramLookup {
  /** Whether the client is Windows. */
  windows: boolean;
  /** Whether `file` names an existing regular file. */
  isFile(file: string): boolean;
}

/** The lookup over this process: Windows when the path separator is a backslash, and a file is what `statSync` says is one. */
export const NODE_PROGRAM_LOOKUP: ProgramLookup = {
  windows: path.sep === '\\',
  isFile: file => {
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  },
};

/** What a setting that names a program gives. */
export type ConfiguredProgram =
  {kind: 'program'; program: string} | {kind: 'notFound'} | {kind: 'relative'};

/** Where Windows keeps its system programs when `SystemRoot` is missing or no absolute path. */
const DEFAULT_SYSTEM_ROOT = 'C:\\Windows';

/** A drive path or a UNC path. */
const ABSOLUTE_WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/u;

/** A character a bare program name does not hold. */
const PATH_CHARACTER = /[\\/:]/u;

/** The value under `name` when that key exists, otherwise under the first key that differs from it in case alone. */
function environmentValue(
  environment: ProgramEnvironment,
  name: string,
): string | undefined {
  if (Object.hasOwn(environment, name)) {
    return environment[name];
  }
  const wanted = name.toLowerCase();
  const key = Object.keys(environment).find(
    candidate => candidate.toLowerCase() === wanted,
  );
  return key === undefined ? undefined : environment[key];
}

/** Whether `text` is a drive path or a UNC path. */
function isAbsoluteWindowsPath(text: string): boolean {
  return ABSOLUTE_WINDOWS_PATH.test(text);
}

/** What `SystemRoot` is in an environment: not there, there but no absolute path, or the absolute path. */
export type SystemRoot =
  {kind: 'unset'} | {kind: 'relative'} | {kind: 'absolute'; root: string};

/** The `SystemRoot` of `environment`, its name read without regard to case. */
export function systemRootOf(environment: ProgramEnvironment): SystemRoot {
  const root = environmentValue(environment, 'SystemRoot');
  if (root === undefined) {
    return {kind: 'unset'};
  }
  return isAbsoluteWindowsPath(root)
    ? {kind: 'absolute', root}
    : {kind: 'relative'};
}

/**
 * Where the system program `name` is: under `<SystemRoot>\Sysnative` for a 32-bit process on 64-bit Windows (which
 * Windows marks with `PROCESSOR_ARCHITEW6432`), under `<SystemRoot>\System32` otherwise. A `SystemRoot` that is missing
 * or no absolute path gives `C:\Windows`. Whether the file is there is not asked.
 */
export function systemProgramPath(
  name: string,
  environment: ProgramEnvironment,
): string {
  const systemRoot = systemRootOf(environment);
  const root =
    systemRoot.kind === 'absolute' ? systemRoot.root : DEFAULT_SYSTEM_ROOT;
  const folder =
    environmentValue(environment, 'PROCESSOR_ARCHITEW6432') === undefined
      ? 'System32'
      : 'Sysnative';
  return path.win32.join(root, folder, name);
}

/** The folders of a search path that are absolute paths, each without one pair of surrounding quotes. */
function absoluteFolders(searchPath: string): string[] {
  return searchPath
    .split(';')
    .map(entry =>
      entry.length >= 2 && entry.startsWith('"') && entry.endsWith('"')
        ? entry.slice(1, -1)
        : entry,
    )
    .filter(entry => entry !== '' && isAbsoluteWindowsPath(entry));
}

/**
 * The file that starts the program `name` on a Windows client: the first folder of `PATH` that is an absolute path and
 * holds `name`, or `name` with `.com` and then `.exe`; never the current folder and never `PATHEXT`. A client that is
 * not Windows gets `name`. None for a name that holds a separator or a drive colon, or that no folder holds.
 */
export function programOnPath(
  name: string,
  environment: ProgramEnvironment,
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): string | undefined {
  if (!lookup.windows) {
    return name;
  }
  if (name === '' || PATH_CHARACTER.test(name)) {
    return undefined;
  }
  const searchPath = environmentValue(environment, 'PATH');
  if (searchPath === undefined || searchPath === '') {
    return undefined;
  }
  const candidates =
    path.win32.extname(name) === '' ? [`${name}.com`, `${name}.exe`] : [name];
  for (const folder of absoluteFolders(searchPath)) {
    for (const candidate of candidates) {
      const file = path.win32.join(folder, candidate);
      if (lookup.isFile(file)) {
        return file;
      }
    }
  }
  return undefined;
}

/**
 * Whether a folder of `PATH` holds the program `name`: on Windows, as `programOnPath` finds it; elsewhere, a regular file
 * `name` in an absolute folder of `PATH`, never the current folder. Whether the file can be run is not asked.
 */
export function programFoundOnPath(
  name: string,
  environment: ProgramEnvironment,
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): boolean {
  if (lookup.windows) {
    return programOnPath(name, environment, lookup) !== undefined;
  }
  if (name === '' || name.includes('/')) {
    return false;
  }
  return (environment.PATH ?? '')
    .split(':')
    .filter(folder => path.posix.isAbsolute(folder))
    .some(folder => lookup.isFile(path.posix.join(folder, name)));
}

/**
 * The program a setting names: an absolute path as given, a bare name as `programOnPath` finds it or not found, and
 * anything else relative, which is refused. A client that is not Windows starts the value as given.
 */
export function configuredProgram(
  value: string,
  environment: ProgramEnvironment,
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): ConfiguredProgram {
  if (value === '') {
    return {kind: 'notFound'};
  }
  if (!lookup.windows || isAbsoluteWindowsPath(value)) {
    return {kind: 'program', program: value};
  }
  if (PATH_CHARACTER.test(value)) {
    return {kind: 'relative'};
  }
  const program = programOnPath(value, environment, lookup);
  return program === undefined
    ? {kind: 'notFound'}
    : {kind: 'program', program};
}
