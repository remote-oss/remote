/**
 * @fileoverview What kind of window a dev-container authority is, for the failure dialog it shows: the payload of a
 * volume's window says whether it clones into the volume or only explores it.
 */

import {volumeTargetOf} from '../volumes/volume-payload.ts';
import type {WindowKind} from './failure-dialog.ts';

/**
 * The kind of the window whose authority has `payload`: a plain one unless the payload names a volume, and a volume's
 * recovery window is the kind of the clone it recovers.
 */
export function windowKindOfPayload(payload: string): WindowKind {
  const volume = volumeTargetOf(payload);
  if (volume === undefined) {
    return 'plain';
  }
  return volume.inspectVolume && volume.recovery !== true ? 'explore' : 'clone';
}
