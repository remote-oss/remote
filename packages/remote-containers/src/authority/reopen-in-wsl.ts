/**
 * @fileoverview Whether a dev container window can be reopened in WSL: its payload names a distro, or its folder lives
 * on a WSL share.
 */

import {decodeAuthority} from 'lib-authority';
import {shareToDistro} from 'lib-wsl';
import {windowDistroOf} from '../engine/engine-host-of.ts';
import {volumeWindowOf} from '../volumes/volume-payload.ts';
import {devContainerTargetOf} from './payload.ts';

/**
 * Whether the window of `authority` works on a volume reached through a Remote - WSL window (`wsl+<distro>` as its
 * outer hop): the only window whose Reopen Folder in WSL is offered, and which informs instead of opening.
 */
export function volumeOnWSLOf(authority: string | undefined): boolean {
  const outer = volumeWindowOf(authority)?.outer;
  return windowDistroOf(outer) !== undefined;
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
