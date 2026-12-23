/**
 * @fileoverview The hand-off of an open that asked for no Open Recent entry: what a window leaves for the connect that
 * follows its open, so that the connecting window adds no entry of its own. It is one file of the extension's own
 * storage for each payload, taken once by the window that gets to it first, and expires after five minutes.
 */

import {
  type HandoffKind,
  leaveHandoff,
  takeHandoff,
} from '../state/handoffs.ts';

/** The key an earlier version's global state would hold these under; no version wrote any. */
export const NO_RECENT_ENTRIES_KEY =
  'remote-oss.remote-containers.noRecentEntries';

/** What a stored hand-off holds: that the open asked for no entry, and the host that left it. */
export interface NoRecentValue {
  noRecentEntry: true;
  hostId: string;
}

/** The shape a stored hand-off has. */
export function isNoRecentValue(value: unknown): value is NoRecentValue {
  const record = value as Record<string, unknown> | null;
  return (
    typeof record === 'object' &&
    record !== null &&
    record.noRecentEntry === true &&
    typeof record.hostId === 'string'
  );
}

/** The hand-offs of opens with no entry, and the id of the extension host that leaves and takes them. */
export type NoRecentHandoffs = HandoffKind<NoRecentValue> & {hostId: string};

/** Leaves the hand-off for `payload`, the authority's payload of the window that will open. */
export function leaveNoRecentEntry(
  handoffs: NoRecentHandoffs,
  payload: string,
): Promise<void> {
  return leaveHandoff(handoffs, payload, {
    noRecentEntry: true,
    hostId: handoffs.hostId,
  });
}

/**
 * Takes the hand-off for `payload` once, and says whether there was one: not when it expired, or when this host left it,
 * because a connect of the host that opens must leave it for the host of the window that follows.
 */
export function takeNoRecentEntry(
  handoffs: NoRecentHandoffs,
  payload: string,
): boolean {
  if (handoffs.store.peek(payload)?.value.hostId === handoffs.hostId) {
    return false;
  }
  return takeHandoff(handoffs, payload) !== undefined;
}
