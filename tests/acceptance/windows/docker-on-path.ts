/**
 * @fileoverview The docker of a launch that has none on its PATH: the launch took the folder that holds it off the
 * editor's PATH and names it as `HARNESS_DOCKER_FOLDER`, so that the rows' own calls (which read what Docker holds)
 * and the wrappers they write name the program they found, not a `docker` the PATH would have to hold.
 */

import path from 'node:path';
import {dockerFolderOf} from '../../../tools/docker-folder.ts';
import {environmentOf} from './harness.ts';

/** The folder that holds the run's docker, as the launch took it off the PATH. */
export function dockerFolder(): string {
  const folder = process.env.HARNESS_DOCKER_FOLDER ?? '';
  if (folder === '') {
    throw new Error('the launch names no folder that holds docker');
  }
  return folder;
}

/**
 * The folder of a docker program on the PATH of window `name`'s own extension host: the Given of a row with no docker
 * on its PATH reads it there, because the window a row opens does not get the PATH of the window the harness runs in
 * (on macOS and Linux an editor not started from a command line gives it the login shell's); none when none holds one.
 */
export async function dockerFolderInWindow(
  name: string,
): Promise<string | undefined> {
  return dockerFolderOf((await environmentOf(name, 'PATH')) ?? '');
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
