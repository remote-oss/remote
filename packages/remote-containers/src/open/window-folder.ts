/**
 * @fileoverview The host folder a dev container window was opened on, which the commands that start from the window's
 * own folder read from its authority.
 */

import {devContainerTargetOf} from '../authority/payload.ts';

/** The dev container authority's prefix. */
const AUTHORITY_PREFIX = 'dev-container+';

/** The host folder the dev container window `remoteAuthority` bind-mounts; none for a window that names no such folder, as a volume's does. */
export function hostFolderOfAuthority(
  remoteAuthority: string | undefined,
): string | undefined {
  const target = devContainerTargetOf(
    (remoteAuthority ?? '').slice(AUTHORITY_PREFIX.length),
  );
  return 'hostPath' in target ? target.hostPath : undefined;
}
