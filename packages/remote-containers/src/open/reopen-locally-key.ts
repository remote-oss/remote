/**
 * @fileoverview The rule of the context key `canReopenLocally`: the window's container sits on this machine's
 * Docker host, whether it opened a host folder or works on a volume.
 */

import {windowOriginOf} from '../authority/payload.ts';
import {volumeOnWSLOf} from '../authority/reopen-in-wsl.ts';
import {volumeWindowOf} from '../volumes/volume-payload.ts';

/**
 * Whether Reopen Folder Locally is offered in the window of `authority`: a folder window with a host folder to go back
 * to, or a volume window (a clone, a recovery or an explored volume) that came through no SSH remote or tunnel, or came through a
 * Remote - WSL window.
 */
export function canReopenLocallyOf(
  authority: string | undefined,
  platform: string,
): boolean {
  if (windowOriginOf(authority, platform)?.kind === 'local') {
    return true;
  }
  const window = volumeWindowOf(authority);
  return (
    window !== undefined &&
    (window.outer === undefined || volumeOnWSLOf(authority))
  );
}
