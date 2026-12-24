/**
 * @fileoverview The host's own Docker credential helper programs for the Docker credential relay: `docker-credential-<name>`
 * run from this machine's `PATH` in the user's home folder, with the subcommand and the request on standard input, as
 * Docker's CLI runs them. A name from the configuration file that is not a plain helper name is never run.
 */

import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {type ProgramLookup, programFoundOnPath} from 'lib-host';
import type {CredentialRun, DockerOperation} from './credential-relay.ts';
import {type HostGit, runHostProgram} from './host-git-credential.ts';

/** How long one request may take, in milliseconds: a helper may ask the user to unlock a store. */
const HOST_DOCKER_MILLISECONDS = 5 * 60_000;

/** What a helper's name may hold: the letters, digits and signs the published helpers' names use. */
const HELPER_NAME = /^[A-Za-z0-9._+-]+$/u;

/**
 * The home folder whose `.docker/config.json` the host check reads: on Windows the folder of the user's profile, which
 * a window's `USERPROFILE` does not move, and elsewhere the home of the user running the editor.
 */
export function dockerHomeOf(
  platform: NodeJS.Platform,
  homes: {environment: () => string; profile: () => string},
): string {
  return platform === 'win32' ? homes.profile() : homes.environment();
}

/** The text of the host's Docker configuration, `.docker/config.json` in `home`; nothing when it can't be read. */
export async function readHostDockerConfiguration(
  home: string,
): Promise<string | undefined> {
  try {
    return await readFile(path.join(home, '.docker', 'config.json'), 'utf8');
  } catch {
    return undefined;
  }
}

/** Whether `docker-credential-<name>` is a program of this machine: a plain helper name whose program is in a folder of the `PATH` of `host`. */
export function hostDockerHelperFound(
  name: string,
  host: HostGit,
  lookup?: ProgramLookup,
): Promise<boolean> {
  return Promise.resolve(
    HELPER_NAME.test(name) &&
      programFoundOnPath(`docker-credential-${name}`, host.environment, lookup),
  );
}

/**
 * Runs `docker-credential-<name> <operation>` with `input` on its standard input. Nothing when the name isn't a plain
 * helper name or no such program is on the `PATH`.
 */
export async function runHostDockerHelper(
  request: {name: string; operation: DockerOperation; input: string},
  cancellation: AbortSignal,
  host: HostGit,
  lookup?: ProgramLookup,
): Promise<CredentialRun | undefined> {
  if (!HELPER_NAME.test(request.name)) {
    return undefined;
  }
  const run = await runHostProgram(
    `docker-credential-${request.name}`,
    [request.operation],
    request.input,
    cancellation,
    {...host, milliseconds: HOST_DOCKER_MILLISECONDS},
    lookup,
  );
  return run.status === null &&
    /was not found on PATH$|ENOENT/u.test(run.stderr)
    ? undefined
    : run;
}
