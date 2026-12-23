/**
 * @fileoverview The connection sharing of the user's configuration that a Windows client turns off: the Windows
 * OpenSSH client has no connection sharing, so a run that carries the user's `ControlMaster` or `ControlPath` fails.
 */

import type {EffectiveOptions} from './effective.ts';
import type {ClientPlatform} from './platform.ts';

/** A keyword of the user's configuration that a run turns off. */
export type SharingKeyword = 'ControlMaster' | 'ControlPath';

/** The values of `ControlMaster` that `ssh -G` prints for the no state. */
const OFF_MASTER_VALUES = new Set(['false', 'no']);

/**
 * The keywords of the host's configuration that a run on `platform` turns off, in the order `ControlMaster`,
 * `ControlPath`: on a Windows client the `ControlMaster` that is not `no` and the `ControlPath` that is not `none`;
 * on every other client none, which leaves both to OpenSSH.
 */
export function sharingTurnedOff(
  effective: Pick<EffectiveOptions, 'controlMaster' | 'controlPath'>,
  platform: ClientPlatform,
): SharingKeyword[] {
  if (platform !== 'windows') {
    return [];
  }
  const keywords: SharingKeyword[] = [];
  if (
    effective.controlMaster !== undefined &&
    !OFF_MASTER_VALUES.has(effective.controlMaster)
  ) {
    keywords.push('ControlMaster');
  }
  if (effective.controlPath !== undefined) {
    keywords.push('ControlPath');
  }
  return keywords;
}
