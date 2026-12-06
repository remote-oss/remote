/**
 * @fileoverview The containers whose folder the user trusts, kept in the extension's own `globalState`: a container is
 * recorded once a window of it runs trusted over a folder with a host path, and its record goes when a window of it
 * starts untrusted. While its record stands, a path of the container that has no host path answers a canonical URI of
 * the extension's own scheme, which names the container and never a host folder, so that the editor trusts the
 * container's other folders together with the user's own folder.
 */

import type {IntentMemento} from '../state/timed-store.ts';

/** The key of the record in `globalState`. */
export const TRUSTED_CONTAINERS_KEY = 'trustedContainers';

/** The scheme of the canonical URI of a container path that has no host path. */
export const CONTAINER_TRUST_SCHEME = 'dev-container-trust';

/** A canonical URI of the extension's own scheme. */
export interface ContainerCanonical {
  scheme: string;
  authority: string;
  path: string;
}

/** The record as stored: the id of each trusted container, and the window payload it was trusted for. */
function recordOf(memento: IntentMemento): Record<string, string> {
  const stored = memento.get(TRUSTED_CONTAINERS_KEY);
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** The record without the containers trusted for `payload`. */
function withoutPayload(
  record: Record<string, string>,
  payload: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter(([, recorded]) => recorded !== payload),
  );
}

/** Records `containerId` as trusted for `payload`, in place of any container recorded for it before. */
export function recordTrusted(
  memento: IntentMemento,
  containerId: string,
  payload: string,
): PromiseLike<void> {
  return memento.update(TRUSTED_CONTAINERS_KEY, {
    ...withoutPayload(recordOf(memento), payload),
    [containerId]: payload,
  });
}

/** Drops the record of every container trusted for `payload`; a store with none is left as it is. */
export async function dropTrusted(
  memento: IntentMemento,
  payload: string,
): Promise<void> {
  const record = recordOf(memento);
  const kept = withoutPayload(record, payload);
  if (Object.keys(kept).length !== Object.keys(record).length) {
    await memento.update(TRUSTED_CONTAINERS_KEY, kept);
  }
}

/** The container recorded as trusted for `payload`, if there is one. */
export function trustedContainerOf(
  memento: IntentMemento,
  payload: string,
): string | undefined {
  return Object.entries(recordOf(memento)).find(
    ([, recorded]) => recorded === payload,
  )?.[0];
}

/** The canonical URI of `path` in the trusted container `containerId`. */
export function containerCanonicalOf(
  containerId: string,
  path: string,
): ContainerCanonical {
  return {scheme: CONTAINER_TRUST_SCHEME, authority: containerId, path};
}
