/**
 * @fileoverview The two files of the host's Git configuration that the copy reads, at their fixed paths, whatever `GIT_CONFIG_GLOBAL` says:
 * `.gitconfig` in the home folder and the XDG file, `$XDG_CONFIG_HOME/git/config` or `.config/git/config` in the home
 * folder. A file that is a symbolic link is read through it, and a link with no target counts as absent.
 */

import {readFile, stat} from 'node:fs/promises';
import path from 'node:path';

/** What reading one source gave. `file` is the path the copy started from, which a link keeps (the log names it). */
type SourceRead =
  | {kind: 'absent'}
  | {kind: 'read'; file: string; bytes: Buffer}
  | {kind: 'unreadable'; file: string; detail: string};

/** Both sources of one connection. */
export interface GitConfigSources {
  main: SourceRead;
  xdgFile: SourceRead;
}

/** Where the sources are: the host's home folder and the window's `XDG_CONFIG_HOME` (unset or empty for the default). */
export interface GitConfigSourcePlaces {
  home: string;
  xdgConfigHome: string | undefined;
}

/** The paths of the two sources. */
export function sourcePathsOf(places: GitConfigSourcePlaces): {
  main: string;
  xdgFile: string;
} {
  const xdgBase =
    places.xdgConfigHome === undefined || places.xdgConfigHome === ''
      ? path.join(places.home, '.config')
      : places.xdgConfigHome;
  return {
    main: path.join(places.home, '.gitconfig'),
    xdgFile: path.join(xdgBase, 'git', 'config'),
  };
}

/** Reads `file`, following a link: a missing file or a link with no target is absent, any other failure is unreadable. */
async function readSource(file: string): Promise<SourceRead> {
  try {
    await stat(file);
  } catch (error) {
    return codeOf(error) === 'ENOENT' || codeOf(error) === 'ENOTDIR'
      ? {kind: 'absent'}
      : {kind: 'unreadable', file, detail: String(error)};
  }
  try {
    return {kind: 'read', file, bytes: await readFile(file)};
  } catch (error) {
    return {kind: 'unreadable', file, detail: String(error)};
  }
}

/** The error's code, when it has one. */
function codeOf(error: unknown): unknown {
  return Reflect.get(Object(error), 'code');
}

/**
 * Reads the main file, and then the XDG file only when the main file did not fail: an unreadable main file ends the
 * reading, because nothing follows it.
 */
export async function readGitConfigSources(
  places: GitConfigSourcePlaces,
): Promise<GitConfigSources> {
  const paths = sourcePathsOf(places);
  const main = await readSource(paths.main);
  if (main.kind === 'unreadable') {
    return {main, xdgFile: {kind: 'absent'}};
  }
  return {main, xdgFile: await readSource(paths.xdgFile)};
}
