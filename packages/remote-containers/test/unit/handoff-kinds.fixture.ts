/**
 * @fileoverview The handoffs of the rows, over files in memory: the kinds the extension leaves for the window that
 * follows a reload, with the time of the files' own clock and an earlier version's global state beside them.
 */

import {createHash} from 'node:crypto';
import path from 'node:path';
import type {MemoryFiles} from 'lib-state/testing/memory-files';
import {
  isIntentValue,
  REBUILD_INTENTS_KEY,
  type RebuildHandoffs,
} from '../../src/open/rebuild-intent.ts';
import {
  ATTACH_PICK_HANDOFFS_KEY,
  type AttachPickHandoffs,
  isPickValue,
} from '../../src/attach/pick-handoff.ts';
import {
  isPendingEdit,
  PENDING_EDITS_KEY,
  type PendingEditHandoffs,
} from '../../src/open/pending-edit.ts';
import {
  isRecoveryLog,
  RECOVERY_LOG_HANDOFFS_KEY,
  type RecoveryLogHandoffs,
} from '../../src/volumes/recovery-log.ts';
import {
  isNoRecentValue,
  NO_RECENT_ENTRIES_KEY,
  type NoRecentHandoffs,
} from '../../src/open/no-recent-entry.ts';
import {handoffKindOf} from '../../src/state/handoffs.ts';
import type {IntentMemento} from '../../src/state/timed-store.ts';

/** The extension's storage folder in the rows. */
const STORAGE = '/profile/globalStorage/remote-oss.remote-containers';

/** The folder of the handoffs named `name`, as the client's path module writes it: the extension joins it with `path.join`. */
export function handoffFolderOf(
  name:
    | 'attach-pick'
    | 'no-recent-entry'
    | 'pending-edit'
    | 'rebuild-intent'
    | 'recovery-log',
): string {
  return path.join(STORAGE, 'handoffs', name);
}

/** A memento that holds nothing, which is what the global state of a profile that never ran an earlier version is. */
const EMPTY: IntentMemento = {
  get: () => undefined,
  update: () => Promise.resolve(),
};

/** The number of the next host a fixture makes. */
let nextHost = 0;

/** The rebuild intents in `files`, and what an earlier version kept in `earlier`, for the host `hostId`; each call without one is a new host. */
export function rebuildHandoffsOn(
  files: MemoryFiles,
  earlier: IntentMemento = EMPTY,
  hostId = `host-${String(nextHost++)}`,
): RebuildHandoffs {
  return {
    ...handoffKindOf({
      storageFolder: STORAGE,
      name: 'rebuild-intent',
      earlier,
      earlierKey: REBUILD_INTENTS_KEY,
      isValue: isIntentValue,
      now: () => files.clock,
      files,
    }),
    hostId,
  };
}

/** The hand-offs of opens with no Open Recent entry in `files`, for the host `hostId`; each call without one is a new host. */
export function noRecentHandoffsOn(
  files: MemoryFiles,
  hostId = `host-${String(nextHost++)}`,
): NoRecentHandoffs {
  return {
    ...handoffKindOf({
      storageFolder: STORAGE,
      name: 'no-recent-entry',
      earlier: EMPTY,
      earlierKey: NO_RECENT_ENTRIES_KEY,
      isValue: isNoRecentValue,
      now: () => files.clock,
      files,
    }),
    hostId,
  };
}

/** The attach picks in `files`. */
export function attachPickHandoffsOn(files: MemoryFiles): AttachPickHandoffs {
  return handoffKindOf({
    storageFolder: STORAGE,
    name: 'attach-pick',
    earlier: EMPTY,
    earlierKey: ATTACH_PICK_HANDOFFS_KEY,
    isValue: isPickValue,
    now: () => files.clock,
    files,
  });
}

/** The pending edits in `files`, and what an earlier version kept in `earlier`. */
export function pendingEditHandoffsOn(
  files: MemoryFiles,
  earlier: IntentMemento = EMPTY,
): PendingEditHandoffs {
  return handoffKindOf({
    storageFolder: STORAGE,
    name: 'pending-edit',
    earlier,
    earlierKey: PENDING_EDITS_KEY,
    isValue: isPendingEdit,
    now: () => files.clock,
    files,
  });
}

/** The failed attempts' logs left for recovery windows in `files`. */
export function recoveryLogHandoffsOn(files: MemoryFiles): RecoveryLogHandoffs {
  return handoffKindOf({
    storageFolder: STORAGE,
    name: 'recovery-log',
    earlier: EMPTY,
    earlierKey: RECOVERY_LOG_HANDOFFS_KEY,
    isValue: isRecoveryLog,
    now: () => files.clock,
    files,
  });
}

/** Puts a file of the text `text` where the handoff of `kind` for `key` is kept, whatever the text holds. */
export function writeRawHandoff(
  files: MemoryFiles,
  kind: 'no-recent-entry' | 'pending-edit' | 'rebuild-intent' | 'recovery-log',
  key: string,
  text: string,
): void {
  const name = createHash('sha256').update(key).digest('hex');
  files.write(path.join(handoffFolderOf(kind), `${name}.json`), text);
}
