/**
 * @fileoverview The route of Reopen in Container in a Remote - WSL window: the window's own distro, checked against
 * WSL's list, whose engine and CLI the command reaches through `wsl.exe`. The container's authority is not nested, so
 * no exec server is asked for.
 */

import type {WslRunner} from 'lib-wsl';
import {windowDistroOf} from '../engine/engine-host-of.ts';
import {
  checkedDistroOf,
  type RegisteredDistro,
} from '../engine/wsl-distro-check.ts';
import type {DistroRouteOutcome, ReopenPorts} from './reopen-ports.ts';

/**
 * The ports over the distro that the window's `authority` names, made by `portsOf` once WSL's list holds it, or why
 * they could not be: no WSL on this editor, an authority that names no distro, or a distro the list doesn't hold.
 */
export async function distroRouteOf<
  Hosts extends {runner: Pick<WslRunner, 'manage'>},
>(
  authority: string | undefined,
  hosts: Hosts | undefined,
  portsOf: (
    hosts: Hosts,
    distro: RegisteredDistro,
    authority: string,
  ) => ReopenPorts,
  cancellation: AbortSignal,
): Promise<DistroRouteOutcome> {
  const typed = windowDistroOf(authority);
  if (hosts === undefined || authority === undefined || typed === undefined) {
    return {
      kind: 'refused',
      reason: 'the window names no distro this editor can reach',
    };
  }
  const checked = await checkedDistroOf(hosts.runner, typed, cancellation);
  if (checked.kind === 'registered') {
    return {kind: 'routed', ports: portsOf(hosts, checked.name, authority)};
  }
  return {
    kind: 'refused',
    reason:
      checked.kind === 'unavailable'
        ? `the list of WSL distros could not be read: ${checked.detail}`
        : `WSL holds no distro named ${typed}`,
  };
}
