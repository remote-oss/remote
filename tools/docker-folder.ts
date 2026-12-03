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
 * `searchPath` without every entry that leads to the folder holding docker (the same folder through a link, as `/bin` is
 * `/usr/bin` on a merged-usr Linux, and, on Windows, written in another case), and that folder as it is written; the
 * search path as it is, and no folder, when it holds no docker.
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
  const target = comparable(probes.realpath(folder), platform);
  return {
    searchPath: entriesOf(searchPath, platform)
      .filter(entry => comparable(probes.realpath(entry), platform) !== target)
      .join(delimiterOf(platform)),
    folder,
  };
}
