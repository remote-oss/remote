/**
 * @fileoverview The folder that holds the run's `docker`, and the run's search path without it: a launch that must run
 * with no docker on its PATH takes every entry of the PATH that leads to that one folder, whatever the machine: Linux
 * (where `/bin` is `/usr/bin` too), a Homebrew prefix on macOS, Docker Desktop's folder on Windows. The harness's own
 * calls use the folder it found, so no bare `docker` is searched for.
 */

import {existsSync, realpathSync} from 'node:fs';
import path from 'node:path';

/** What the search reads of the machine. */
export interface PathProbes {
  /** Whether a file exists. */
  exists(file: string): boolean;
  /** The folder as the file system names it, symbolic links followed; the folder itself when it cannot be read. */
  realpath(folder: string): string;
}

const MACHINE: PathProbes = {
  exists: existsSync,
  realpath: folder => {
    try {
      return realpathSync(folder);
    } catch {
      return folder;
    }
  },
};

/** The files a docker program has on `platform`. */
function dockerFilesOf(platform: string): readonly string[] {
  return platform === 'win32'
    ? ['docker.exe', 'docker.cmd', 'docker.bat']
    : ['docker'];
}

/** What separates the entries of a search path on `platform`. */
function delimiterOf(platform: string): string {
  return platform === 'win32' ? ';' : ':';
}

/** The entries of `searchPath` on `platform`, without the empty ones. */
function entriesOf(searchPath: string, platform: string): string[] {
  return searchPath.split(delimiterOf(platform)).filter(entry => entry !== '');
}

/** A folder as two entries of a search path name it the same way: on Windows without regard to case or a trailing separator. */
function comparable(folder: string, platform: string): string {
  return platform === 'win32'
    ? folder.replace(/[\\/]+$/, '').toLowerCase()
    : folder;
}

/** The first entry of `searchPath` whose folder holds a docker program, as the entry is written; none when no one does. */
export function dockerFolderOf(
  searchPath: string,
  platform: string = process.platform,
  probes: PathProbes = MACHINE,
): string | undefined {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return entriesOf(searchPath, platform).find(entry =>
    dockerFilesOf(platform).some(file =>
      probes.exists(paths.join(entry, file)),
    ),
  );
}

/**
 * `searchPath` without every entry that holds a docker program, and without every entry that leads to such a folder (the
 * same folder through a link, as `/bin` is `/usr/bin` on a merged-usr Linux, and, on Windows, written in another case),
 * and the first of those folders as it is written; the search path as it is, and no folder, when it holds no docker. It
 * fails when the result still holds one: a launch that must have none does not start with one.
 */
export function withoutDocker(
  searchPath: string,
  platform: string = process.platform,
  probes: PathProbes = MACHINE,
): {searchPath: string; folder: string} {
  const folder = dockerFolderOf(searchPath, platform, probes);
  if (folder === undefined) {
    return {searchPath, folder: ''};
  }
  const entries = entriesOf(searchPath, platform);
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const holders = new Set(
    entries
      .filter(entry =>
        dockerFilesOf(platform).some(file =>
          probes.exists(paths.join(entry, file)),
        ),
      )
      .map(entry => comparable(probes.realpath(entry), platform)),
  );
  const rest = entries
    .filter(entry => !holders.has(comparable(probes.realpath(entry), platform)))
    .join(delimiterOf(platform));
  const left = dockerFolderOf(rest, platform, probes);
  if (left !== undefined) {
    throw new Error(
      `the search path still holds docker in ${left} after the folders that hold it were taken off`,
    );
  }
  return {searchPath: rest, folder};
}
