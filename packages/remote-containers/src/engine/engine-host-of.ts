/**
 * @fileoverview Which engine host a command uses: the local one, or a WSL distro. One pure function,
 * read for every command, so a setting changed since the last one applies without a reload.
 */

import {
  distroToShare,
  mountToWindows,
  shareHostFor,
  shareToDistro,
} from 'lib-wsl';
import type {PinnedEngine} from './effective-engine.ts';

/** The prefix of a Remote - WSL window's authority, before the distro's name. */
const WSL_AUTHORITY_PREFIX = 'wsl+';

/** The distro a `wsl+<distro>` window names, from its authority; none for any other window. */
export function windowDistroOf(
  authority: string | undefined,
): string | undefined {
  const distro =
    authority?.startsWith(WSL_AUTHORITY_PREFIX) === true
      ? authority.slice(WSL_AUTHORITY_PREFIX.length)
      : '';
  return distro === '' ? undefined : distro;
}

/**
 * `engine` as a clone started in the window of `authority` pins it: in a Remote - WSL window it names the distro the
 * window is connected to, which a volume's window reads back to tell that it was reached through WSL; in any other
 * window it is `engine` as it is.
 */
export function pinnedInWindowDistro(
  engine: PinnedEngine,
  authority: string | undefined,
): PinnedEngine {
  const distro = windowDistroOf(authority);
  return distro === undefined ? engine : {...engine, wslDistro: distro};
}

/**
 * The window a connect's folder came from, as its configuration file's URI says: a `wsl` window on the distro its
 * `vscode-remote://wsl+<distro>/…` URI names, else a window with no remote. The window being resolved is the dev
 * container's own, so it never says where the folder came from.
 */
export function originWindowOf(configFile: {
  scheme: string;
  external?: string;
}): EngineWindow {
  let authority = '';
  if (
    configFile.scheme === 'vscode-remote' &&
    configFile.external !== undefined
  ) {
    try {
      authority = decodeURIComponent(new URL(configFile.external).host);
    } catch {
      authority = '';
    }
  }
  const distro = windowDistroOf(authority);
  return distro === undefined
    ? {remoteName: undefined, distro: undefined}
    : {remoteName: 'wsl', distro};
}

/** What the window is. */
export interface EngineWindow {
  /** The window's remote: `wsl` for a Remote - WSL window, otherwise another remote or none. */
  remoteName: string | undefined;
  /** The distro a `wsl+<d>` window names. */
  distro: string | undefined;
}

/** The three settings, each already read through its legacy twin. */
export interface EngineWslSettings {
  executeInWSL: boolean;
  /** The configured distro; empty when none is, which asks for WSL's default. */
  executeInWSLDistro: string;
}

/** An engine in a WSL distro. */
export interface DistroChoice {
  kind: 'distro';
  /** The registered name when it is known, else the typed one; none asks for WSL's default distro. */
  distro: string | undefined;
  /** The folder: in the distro for a share or a `wsl` window, the Windows folder for `executeInWSL`. */
  folder: string;
  /** What chose the distro: the folder's share, the `wsl` window, or the settings. */
  chosenBy: 'share' | 'window' | 'settings';
}

/** Where a command's engine lives and which folder it acts on. */
export type EngineHostChoice =
  | {
      kind: 'local';
      /** The folder, a Windows folder when a `wsl` window's `/mnt/<drive>/` folder was handed off. */
      folder: string;
    }
  | DistroChoice;

/** The engine host for the folder in the window, under the settings, on the platform of the editor. */
export function engineHostOf(
  window: EngineWindow,
  folder: string,
  settings: EngineWslSettings,
  platform: string,
): EngineHostChoice {
  const local: EngineHostChoice = {kind: 'local', folder};
  if (platform !== 'win32') {
    return local;
  }
  const share = shareToDistro(folder);
  if (share.kind === 'share') {
    return {
      kind: 'distro',
      distro: share.distro,
      folder: share.linuxPath,
      chosenBy: 'share',
    };
  }
  if (window.remoteName === 'wsl' && window.distro !== undefined) {
    const windows = mountToWindows(folder);
    return windows === undefined
      ? {kind: 'distro', distro: window.distro, folder, chosenBy: 'window'}
      : {kind: 'local', folder: windows};
  }
  if (window.remoteName === undefined && settings.executeInWSL) {
    return {
      kind: 'distro',
      distro:
        settings.executeInWSLDistro === ''
          ? undefined
          : settings.executeInWSLDistro,
      folder,
      chosenBy: 'settings',
    };
  }
  return local;
}

/**
 * The folder the container's `devcontainer.local_folder` label names: the Windows folder for `executeInWSL`, and the
 * `\\wsl.localhost\<distro>\...` form, never `wsl$`, for a folder that lives in `distro`, by a share or a `wsl` window,
 * so both routes find the same container.
 */
export function labelFolderOf(choice: DistroChoice, distro: string): string {
  return choice.chosenBy === 'settings'
    ? choice.folder
    : distroToShare(distro, choice.folder, shareHostFor(undefined));
}
