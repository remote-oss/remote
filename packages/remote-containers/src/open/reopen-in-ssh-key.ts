/**
 * @fileoverview The rule of the context key `canReopenInSSH`: the window's container was reached through a Remote -
 * SSH window, whether it opened a folder of that host or works on a volume there.
 */

import {windowOriginOf} from '../authority/payload.ts';
import {volumeWindowOf} from '../volumes/volume-payload.ts';

/** The authority family of a Remote - SSH window. */
const SSH_FAMILY = 'ssh-remote';

/** Whether `authority` names a window of the Remote - SSH family. */
export function isSSHAuthority(authority: string): boolean {
  return authority.startsWith(`${SSH_FAMILY}+`);
}

/** Whether the window of `authority` works on a volume that lives on a Remote - SSH host. */
export function volumeOnSSHOf(authority: string | undefined): boolean {
  const outer = volumeWindowOf(authority)?.outer;
  return outer !== undefined && isSSHAuthority(outer);
}

/**
 * Whether Reopen Folder in SSH is offered in the window of `authority`: a folder window whose container was reached
 * through a Remote - SSH window, or a volume window whose volume lives on that host.
 */
export function canReopenInSSHOf(
  authority: string | undefined,
  platform: string,
): boolean {
  const origin = windowOriginOf(authority, platform);
  if (origin?.kind === 'remote' && isSSHAuthority(origin.authority)) {
    return true;
  }
  return volumeOnSSHOf(authority);
}
