/**
 * @fileoverview The SHA-256 of each server archive the client keeps, recorded in the extension's own state when the
 * archive passed the checks of its download, so that a kept archive is used again only while it is that file.
 */

import type {KeptArchiveHashes} from 'lib-server';
import type {IntentMemento} from '../state/timed-store.ts';

/** The key of the global state under which the hashes are kept, by the archive's path. */
export const KEPT_ARCHIVE_HASHES_KEY =
  'remote-oss.remote-containers.keptArchiveHashes';

/** The hashes recorded in `memento`; a value of another shape is none. */
function recordedIn(memento: IntentMemento): Record<string, string> {
  const value = memento.get(KEPT_ARCHIVE_HASHES_KEY);
  return typeof value === 'object' && value !== null
    ? (value as Record<string, string>)
    : {};
}

/** The hashes of the kept archives, in `memento`. */
export function keptArchiveHashesOf(memento: IntentMemento): KeptArchiveHashes {
  return {
    read: archivePath => {
      const recorded = recordedIn(memento)[archivePath];
      return typeof recorded === 'string' ? recorded : undefined;
    },
    record: (archivePath, sha256) =>
      Promise.resolve(
        memento.update(KEPT_ARCHIVE_HASHES_KEY, {
          ...recordedIn(memento),
          [archivePath]: sha256,
        }),
      ),
  };
}
