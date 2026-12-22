/**
 * @fileoverview The pick of an attach target, handed to the window that opens for it: the picker window records the
 * pick in the global state, which the new window may read before the write reaches it, so the picker also leaves a
 * handoff that the new window's gate takes once.
 */

import type {Logger} from 'lib-log';
import {
  type HandoffKind,
  leaveHandoff,
  takeHandoff,
} from '../state/handoffs.ts';

/** The key under which an earlier version kept these handoffs in the global state: none did, so nothing is ever there. */
export const ATTACH_PICK_HANDOFFS_KEY =
  'remote-oss.remote-containers.attachPickHandoffs';

/** What a handoff holds: that the target was picked. */
interface PickValue {
  picked: true;
}

/** The shape a stored pick has. */
export function isPickValue(value: unknown): value is PickValue {
  const record = value as Record<string, unknown> | null;
  return (
    typeof record === 'object' && record !== null && record.picked === true
  );
}

/** The handoffs of picks. */
export type AttachPickHandoffs = HandoffKind<PickValue>;

/** Leaves the pick of the target named `key` for the window that opens for it; rejects when the write fails. */
export function leaveAttachPick(
  handoffs: AttachPickHandoffs,
  key: string,
): Promise<void> {
  return leaveHandoff(handoffs, key, {picked: true});
}

/** Takes the pick of the target named `key` once; whether there was one, and it has not expired. */
export function takeAttachPick(
  handoffs: AttachPickHandoffs,
  key: string,
): boolean {
  return takeHandoff(handoffs, key) !== undefined;
}

/**
 * Leaves the pick as `leaveAttachPick` does, and when the write fails says so in the log with the key and goes on: the
 * window that opens then finds the pick in the profile instead.
 */
export async function leaveAttachPickLogged(
  handoffs: AttachPickHandoffs,
  key: string,
  logger: Logger,
): Promise<void> {
  try {
    await leaveAttachPick(handoffs, key);
  } catch (caught) {
    logger.warn(
      `the pick of ${key} could not be left for the window that opens: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }
}
