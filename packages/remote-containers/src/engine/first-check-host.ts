/**
 * @fileoverview Where a local window's first check runs its Docker program: in the WSL distro that the settings or a
 * `\\wsl$` folder choose, as the connect that follows does, or on this machine. So a check never asks this Windows for
 * a Docker that the command would not use.
 */

import type {WslRunner} from 'lib-wsl';
import {type EngineEnvironment, withEnvironment} from './effective-engine.ts';
import type {EngineHost} from './engine-host.ts';
import type {PreflightDependencies} from './preflight.ts';
import {
  type DistroChoice,
  engineHostOf,
  type EngineWslSettings,
} from './engine-host-of.ts';
import type {RegisteredDistro} from './wsl-distro-check.ts';
import {wslEngineHost} from './wsl-engine-host.ts';
import {resolvedHostOf} from './wsl-host-resolve.ts';

/** What the check reads of WSL: the two settings, `wsl.exe`, and the engine variables the settings set. */
export interface FirstCheckHosts {
  settings(): EngineWslSettings;
  runner: WslRunner;
  engineSettings(): EngineEnvironment;
}

/**
 * The host of the check: this machine, a distro's program for each file, or none when the distro can't be had. The
 * configuration read before the reload runs in the same distro, with the folder and file the choice maps.
 */
export type FirstCheckHost =
  | {kind: 'local'}
  | {
      kind: 'distro';
      engineFor: (file: string) => EngineHost;
      distro: RegisteredDistro;
      choice: DistroChoice;
    }
  | {kind: 'refused'};

/** The host for the local window's Windows folder `folder`; a window with no folder or no WSL checks on this machine. */
export async function firstCheckHostOf(
  folder: string | undefined,
  hosts: FirstCheckHosts | undefined,
  platform: string,
  cancellation: AbortSignal,
): Promise<FirstCheckHost> {
  if (folder === undefined || hosts === undefined) {
    return {kind: 'local'};
  }
  const choice = engineHostOf(
    {remoteName: undefined, distro: undefined},
    folder,
    hosts.settings(),
    platform,
  );
  if (choice.kind === 'local') {
    return {kind: 'local'};
  }
  const resolved = await resolvedHostOf(choice, hosts.runner, cancellation);
  if (resolved.kind !== 'distro') {
    return {kind: 'refused'};
  }
  return {
    kind: 'distro',
    distro: resolved.distro,
    choice,
    engineFor: file =>
      withEnvironment(wslEngineHost(hosts.runner, resolved.distro, file), () =>
        hosts.engineSettings(),
      ),
  };
}

/** The first check's dependencies on `host`: in a distro its program for each file, at the place of this Windows. */
export function hostCheckDependencies(
  local: PreflightDependencies,
  host: Exclude<FirstCheckHost, {kind: 'refused'}>,
): PreflightDependencies {
  return host.kind === 'local'
    ? local
    : {...local, engineFor: host.engineFor, checkHost: 'settingsDistro'};
}
