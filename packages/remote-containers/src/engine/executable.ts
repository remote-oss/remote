import {type HostPath, hostPathOfFolder, WINDOWS_PATHS} from '../host-path.ts';

/** The program a check spawns, or the news that the written value names none. */
export type Executable =
  | {kind: 'spawn'; file: string; written: string}
  | {kind: 'notFound'; written: string};

const DEFAULT_PROGRAM = 'docker';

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
 * holds a separator of either host and is absolute on neither has no program: Windows' rules hold POSIX's, so it is
 * relative on Windows, and on any other host it is relative or names no program found there. An empty or absent value
 * names `defaultProgram`.
 */
export function executableOf(
  value: unknown,
  base: string | undefined,
  defaultProgram: string = DEFAULT_PROGRAM,
): Executable {
  const written =
    typeof value === 'string' && value !== '' ? value : defaultProgram;
  if (isShellForm(written)) {
    return {kind: 'spawn', file: written, written};
  }
  if (base === undefined) {
    return relativeOn(WINDOWS_PATHS, written)
      ? {kind: 'notFound', written}
      : {kind: 'spawn', file: written, written};
  }
  const paths = hostPathOfFolder(base);
  return relativeOn(paths, written)
    ? {kind: 'spawn', file: paths.resolve(base, written), written}
    : {kind: 'spawn', file: written, written};
}
