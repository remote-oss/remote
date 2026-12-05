/**
 * @fileoverview The rebuild intent: what a window leaves for the resolve that follows its reload, so that the next
 * connect removes and builds the container again. It is one file of the extension's own storage for each payload,
 * taken once by the window that gets to it first, and expires after five minutes.
 */

import {
  type HandoffKind,
  leaveHandoff,
  takeHandoff,
} from '../state/handoffs.ts';

/** The key under which an earlier version kept the intents in the global state. */
export const REBUILD_INTENTS_KEY =
  'remote-oss.remote-containers.rebuildIntents';

/** What a rebuild command asks for beyond removing the container. */
export interface RebuildOptions {
  buildNoCache: boolean;
}

/** A taken intent: when it was stored, and what it asks. */
export interface RebuildIntent {
  storedAt: number;
  removeExistingContainer: true;
  buildNoCache: boolean;
}

/** What a stored intent holds. */
export interface RebuildIntentValue {
  removeExistingContainer: true;
  buildNoCache: boolean;
  /** The host that stored it; an intent an earlier version stored has none. */
  hostId?: string;
}

/** The shape a stored intent has. */
export function isIntentValue(value: unknown): value is RebuildIntentValue {
  const record = value as Record<string, unknown> | null;
  return (
    typeof record === 'object' &&
    record !== null &&
    record.removeExistingContainer === true &&
    typeof record.buildNoCache === 'boolean' &&
    (record.hostId === undefined || typeof record.hostId === 'string')
  );
}

/** The handoffs of rebuild intents, and the id of the extension host that leaves and takes them. */
export type RebuildHandoffs = HandoffKind<RebuildIntentValue> & {
  hostId: string;
};

/** Leaves an intent for `payload`, the authority's payload of the window that will reload. */
export function storeRebuildIntent(
  handoffs: RebuildHandoffs,
  payload: string,
  options: RebuildOptions,
): Promise<void> {
  return leaveHandoff(handoffs, payload, {
    removeExistingContainer: true,
    buildNoCache: options.buildNoCache,
    hostId: handoffs.hostId,
  });
}

/**
 * Takes the intent for `payload` once; none when there was none, it expired, or this host stored it: a connect of the
 * host that reloads must leave the intent for the host that follows the reload.
 */
export function takeRebuildIntent(
  handoffs: RebuildHandoffs,
  payload: string,
): RebuildIntent | undefined {
  if (handoffs.store.peek(payload)?.value.hostId === handoffs.hostId) {
    return undefined;
  }
  const entry = takeHandoff(handoffs, payload);
  return entry === undefined
    ? undefined
    : {
        storedAt: entry.storedAt,
        removeExistingContainer: true,
        buildNoCache: entry.value.buildNoCache,
      };
}
