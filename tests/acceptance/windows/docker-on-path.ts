/**
 * @fileoverview The docker of a launch that has none on its PATH: the launch took the folder that holds it off the
 * editor's PATH and names it as `HARNESS_DOCKER_FOLDER`, so that the rows' own calls (which read what Docker holds)
 * and the wrappers they write name the program they found, not a `docker` the PATH would have to hold.
 */

import path from 'node:path';
import {dockerFolderOf} from '../../../tools/docker-folder.ts';

/** The folder that holds the run's docker, as the launch took it off the PATH. */
export function dockerFolder(): string {
  const folder = process.env.HARNESS_DOCKER_FOLDER ?? '';
  if (folder === '') {
    throw new Error('the launch names no folder that holds docker');
  }
  return folder;
}

/** The PATH this process was started with, before a row puts the docker folder back on it. */
const STARTED_WITH = process.env.PATH ?? '';

/**
 * The folder of a docker program on the PATH the launch started with (not the one a row has put docker back on): the
 * Given of a row with no docker on its PATH reads it; none when none holds one.
 */
export function dockerFolderOnPath(): string | undefined {
  return dockerFolderOf(STARTED_WITH);
}

/** The program `docker` of the run, by its full path. */
export function dockerProgram(): string {
  return path.join(
    dockerFolder(),
    process.platform === 'win32' ? 'docker.exe' : 'docker',
  );
}

/** Puts the docker folder back on this process's PATH: the editor was started without it, and the rows' own calls need it. */
export function putDockerBack(): void {
  process.env.PATH = [dockerFolder(), process.env.PATH ?? '']
    .filter(entry => entry !== '')
    .join(path.delimiter);
}
