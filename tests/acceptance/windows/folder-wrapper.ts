import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Writes the program at `<folder>/tools/dk` that records each call it gets in the run's file `calls` and passes it on
 * to Docker, found as `docker` on the PATH or at the path `docker` names.
 */
export function folderWrapper(
  folder: string,
  calls: string,
  docker = 'docker',
): void {
  const wrapper = path.join(folder, 'tools', 'dk');
  mkdirSync(path.dirname(wrapper), {recursive: true});
  writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$*" >>"${calls}"\nexec ${docker} "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
}

/**
 * Puts the folder's own Docker program under `<folder>/tools` and gives the relative `dev.containers.dockerPath` that
 * names it: the recording wrapper of {@link folderWrapper} on Linux and macOS, and on Windows a copy of the `docker.exe`
 * on `searchPath`, which records nothing, since Windows starts no script without a shell (reading-2828-dockerpath-windows).
 */
export function folderProgram(
  folder: string,
  calls: string,
  platform: string = process.platform,
  searchPath: string = process.env.PATH ?? '',
): string {
  if (platform !== 'win32') {
    // The docker found on the search path by its full path: a launch whose PATH has none passes the one folder of it.
    const docker = searchPath
      .split(path.delimiter)
      .map(entry => path.join(entry, 'docker'))
      .find(candidate => existsSync(candidate));
    if (docker === undefined) {
      throw new Error(`no docker program on the search path: ${searchPath}`);
    }
    folderWrapper(folder, calls, docker);
    return 'tools/dk';
  }
  const program = path.join(folder, 'tools', 'dk.exe');
  mkdirSync(path.dirname(program), {recursive: true});
  copyFileSync(dockerExeOf(searchPath), program);
  return 'tools\\dk.exe';
}

/** The `docker.exe` on the Windows search path `searchPath`, by its full path; it fails, naming the path, when none holds one. */
export function dockerExeOf(searchPath: string): string {
  const docker = searchPath
    .split(';')
    .map(entry => path.join(entry, 'docker.exe'))
    .find(candidate => existsSync(candidate));
  if (docker === undefined) {
    throw new Error(`no docker.exe on the PATH: ${searchPath}`);
  }
  return docker;
}

/** The calls the recording wrapper got, one per line; none when it was never run. */
export function recordedCalls(calls: string): string[] {
  return existsSync(calls)
    ? readFileSync(calls, 'utf8')
        .split('\n')
        .filter(line => line !== '')
    : [];
}

/**
 * Whether the run's host can record the calls of the folder's program: Windows starts no script without a shell, so its
 * program is a copy of docker.exe, which records nothing (reading-2828-dockerpath-windows).
 */
export const RECORDS_CALLS = process.platform !== 'win32';

/** What a row compares in place of the recorded calls on Windows: they are proved on Linux and macOS. */
export const NOT_RECORDED = 'recorded on Linux and macOS only';
