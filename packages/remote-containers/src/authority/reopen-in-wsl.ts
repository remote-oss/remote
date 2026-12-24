/**
 * @fileoverview Whether a dev container window can be reopened in WSL: its payload names a distro, or its folder lives
 * on a WSL share.
 */

import {decodeAuthority} from 'lib-authority';
import {shareToDistro} from 'lib-wsl';
import {volumeWindowOf} from '../volumes/volume-payload.ts';
import {originWindowOf} from '../engine/engine-host-of.ts';
import type {EditOuter} from '../surfaces/failure-dialog.ts';
import {type DevContainerFolder, devContainerTargetOf} from './payload.ts';

/**
 * The WSL window a folder's dev container was opened from, read from the address of its configuration file, as the engine's choice reads it: a window
 * already connected to a distro has no outer hop in its container's authority, and its folder's address names the
 * distro. None for a folder of any other window.
 */
export function wslOuterOfFolder(
  folder: DevContainerFolder,
): EditOuter | undefined {
  const {distro} = originWindowOf(folder.configFile);
  return distro === undefined
    ? undefined
    : {kind: 'wsl', authority: `wsl+${distro}`, distro};
}

/**
 * Whether the window of `authority` works on a volume cloned from a Remote - WSL window, whose payload names the distro
 * (`settings.wslDistro`): the only window whose Reopen Folder in WSL is offered, and which informs instead of opening.
 */
export function volumeOnWSLOf(authority: string | undefined): boolean {
  return volumeWindowOf(authority)?.volume.wslDistro !== undefined;
}

/** Whether the window of `authority` offers Reopen Folder in WSL. */
export function canReopenInWSLOf(authority: string | undefined): boolean {
  if (authority === undefined) {
    return false;
  }
  const decoded = decodeAuthority(authority);
  if (
    'malformed' in decoded ||
    decoded.family !== 'dev-container' ||
    !('payload' in decoded.target)
  ) {
    return false;
  }
  const target = devContainerTargetOf(decoded.target.payload);
  return (
    !('malformed' in target) &&
    target.kind === 'folder' &&
    (target.wslDistro !== undefined ||
      shareToDistro(target.hostPath).kind === 'share')
  );
}
