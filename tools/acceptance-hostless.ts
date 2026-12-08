/**
 * @fileoverview acceptance-hostless: a run made only of hostless launches has no SSH host (#4465). Its variables name
 * no host; `HARNESS_HOSTLESS` names the run's launches instead, and a helper that reads a host variable in such a run
 * throws an error naming them, so a row never reads an empty host.
 */

import type {Launch} from './acceptance-launches.ts';

/** The variable that names the launches of a hostless run, joined by commas; a run with a host has none. */
export const HOSTLESS_VARIABLE = 'HARNESS_HOSTLESS';

/** The variables that name the run's SSH host and what it holds, none of which a hostless run has. */
export const HOST_VARIABLES: ReadonlySet<string> = new Set([
  'HARNESS_SSH_CONFIG',
  'HARNESS_CONTAINER',
  'HARNESS_HOST_CONTAINERS',
  'HARNESS_ROUTED_ADDRESS',
  'HARNESS_PASSWORD_FILE',
  'HARNESS_TOTP_FILE',
]);

/** Whether a run of `launches` is hostless: it has at least one launch, and every one is a hostless plain launch. */
export function hostlessRun(launches: readonly Launch[]): boolean {
  return (
    launches.length > 0 &&
    launches.every(
      launch => launch.kind === 'plain' && launch.hostless === true,
    )
  );
}

/**
 * The error of reading the variable `name` in the run whose variables are `environment`: one naming the run's launches
 * when the variable is the host's and the run is hostless, and none otherwise.
 */
export function hostlessReadProblem(
  name: string,
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const launches = environment[HOSTLESS_VARIABLE];
  return HOST_VARIABLES.has(name) && launches !== undefined && launches !== ''
    ? `${name} is not set: the run of ${launches} is hostless, so it has no SSH host`
    : undefined;
}
