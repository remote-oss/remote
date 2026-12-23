/**
 * @fileoverview The platform a Docker program runs on, from the one choice of the engine's host: a program in a WSL
 * distro is a Linux one, whatever the editor's machine is, so this Windows' PATH is not searched for it.
 */

import {engineHostOf, type EngineWslSettings} from './engine-host-of.ts';

/**
 * `platform` when the program of the window's folder `folder` runs on this machine, and `linux` when `engineHostOf`
 * chooses a distro for it: a `\\wsl.localhost` share, or `executeInWSL`, in a local window. A window of a remote, or
 * with no folder or no WSL settings, runs it where the editor is.
 */
export function programPlatformOf(
  folder: string | undefined,
  remoteName: string | undefined,
  settings: (() => EngineWslSettings) | undefined,
  platform: string,
): string {
  if (
    folder === undefined ||
    remoteName !== undefined ||
    settings === undefined
  ) {
    return platform;
  }
  return engineHostOf(
    {remoteName: undefined, distro: undefined},
    folder,
    settings(),
    platform,
  ).kind === 'distro'
    ? 'linux'
    : platform;
}
