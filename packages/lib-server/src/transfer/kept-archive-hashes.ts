/**
 * @fileoverview The SHA-256 of each server archive the client keeps, recorded in the extension's own state when the
 * archive passed the checks of its download, so that a kept archive is used again only while it is that file.
 */

import type {KeptArchiveHashes} from './transfer.ts';

/** The part of an extension's global state the hashes are kept in. */
export interface HashMemento {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** The hashes recorded in `memento` under `key`; a value of another shape is none. */
function recordedIn(memento: HashMemento, key: string): Record<string, string> {
  const value = memento.get(key);
  return typeof value === 'object' && value !== null
    ? (value as Record<string, string>)
    : {};
}

/** The hashes of the kept archives, in `memento` under the extension's own `key`, by the archive's path. */
export function keptArchiveHashesOf(
  memento: HashMemento,
  key: string,
): KeptArchiveHashes {
  return {
    read: archivePath => {
      const recorded = recordedIn(memento, key)[archivePath];
      return typeof recorded === 'string' ? recorded : undefined;
    },
    record: (archivePath, sha256) =>
      Promise.resolve(
        memento.update(key, {
          ...recordedIn(memento, key),
          [archivePath]: sha256,
        }),
      ),
  };
}
