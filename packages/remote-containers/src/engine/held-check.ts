/**
 * @fileoverview The dependencies of the first check for a window that holds a connection: the engine the connection
 * was made with, and where it runs, so that the check asks the host that has the containers.
 */

import type {HeldConnection} from '../connect/connector.ts';
import type {PreflightDependencies} from './preflight.ts';

/** The first check's dependencies for a window that holds `held`: the held engine's host, or this machine's. */
export function heldCheckDependencies(
  local: PreflightDependencies,
  held: HeldConnection | undefined,
): PreflightDependencies {
  if (
    held === undefined ||
    held.podWindow === true ||
    held.engineHost === 'local'
  ) {
    return local;
  }
  return {
    ...local,
    engineFor: () => held.engine,
    dockerPath: () => held.dockerPath,
    checkHost: held.engineHost === 'ssh' ? 'remote' : 'distro',
  };
}
