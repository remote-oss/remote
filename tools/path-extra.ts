/**
 * @fileoverview The folder of the run where a row puts a program it stands in for on the editor's PATH (a `podman`
 * that the editor finds, for instance). It starts empty and is first on the PATH of every launch, so nothing changes
 * until a row writes into it; a row names it by `HARNESS_PATH_EXTRA`.
 */

import {mkdirSync} from 'node:fs';
import path from 'node:path';

/** The folder of the run's stand-in programs, first on the PATH of every launch, as `paths` joins it. */
export function pathExtraOf(
  runFolder: string,
  paths: path.PlatformPath = path,
): string {
  return paths.join(runFolder, 'path-extra');
}

/** Makes the run's stand-in folder, empty. */
export function makePathExtra(runFolder: string): void {
  mkdirSync(pathExtraOf(runFolder), {recursive: true});
}

/**
 * `environment` with the run's stand-in folder first on its PATH: the launch's own PATH when it names one, else
 * `searchPath`. A PATH that has the folder first already is left as it is.
 */
export function withPathExtra(
  environment: Readonly<Record<string, string | undefined>> | undefined,
  runFolder: string,
  searchPath: string,
  paths: path.PlatformPath = path,
): Record<string, string | undefined> {
  const folder = pathExtraOf(runFolder, paths);
  const current = environment?.PATH ?? searchPath;
  const first = current.split(paths.delimiter)[0];
  return {
    ...environment,
    PATH:
      first === folder
        ? current
        : [folder, current].filter(part => part !== '').join(paths.delimiter),
  };
}
