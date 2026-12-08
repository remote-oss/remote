/**
 * @fileoverview The folders opened in attached containers, kept in the profile by container name: most recent first,
 * and the one the last window had active. It outlives the container, so a new container with the name shows the folders
 * again. The attached window writes it, and the Dev Containers view reads it.
 */

import type {IntentMemento} from '../state/timed-store.ts';

/**
 * What is recorded of one container: its folders, most recent first, and the active one, if a window holds one. A dev
 * container's `original` is the folder its connect opens, which is never in `folders`.
 */
interface FolderRecord {
  folders: readonly string[];
  active: string | undefined;
  original?: string;
}

/** The records by container name. */
export type FolderHistory = Readonly<Record<string, FolderRecord>>;

/** Whether a value is a plain object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The record a stored value holds, or none when it is not one: strings only, each folder once. */
function recordOf(stored: unknown): FolderRecord | undefined {
  if (!isObject(stored) || !Array.isArray(stored.folders)) {
    return undefined;
  }
  const folders = [
    ...new Set(
      stored.folders.filter(
        (folder): folder is string =>
          typeof folder === 'string' && folder !== '',
      ),
    ),
  ];
  const {active, original} = stored;
  return {
    folders,
    active:
      typeof active === 'string' && folders.includes(active)
        ? active
        : undefined,
    ...(typeof original === 'string' && original !== '' ? {original} : {}),
  };
}

/** The history a stored value holds; entries that are not well formed are dropped. */
export function historyOf(stored: unknown): FolderHistory {
  if (!isObject(stored)) {
    return {};
  }
  const history: Record<string, FolderRecord> = {};
  for (const [name, value] of Object.entries(stored)) {
    const record = recordOf(value);
    if (record !== undefined && record.folders.length > 0) {
      history[name] = record;
    }
  }
  return history;
}

/** The folders of `name` in the order the view lists them: the active one first, then the rest most recent first. */
export function listedFoldersOf(
  history: FolderHistory,
  name: string,
): string[] {
  const record = history[name];
  if (record === undefined) {
    return [];
  }
  return record.active === undefined
    ? [...record.folders]
    : [
        record.active,
        ...record.folders.filter(folder => folder !== record.active),
      ];
}

/** `history` with `folder` opened in container `name`: the folder is the most recent and the active one. */
export function withFolderOpened(
  history: FolderHistory,
  name: string,
  folder: string,
): FolderHistory {
  const record = history[name];
  const folders = record?.folders ?? [];
  return {
    ...history,
    [name]: {
      ...(record?.original === undefined ? {} : {original: record.original}),
      folders: [folder, ...folders.filter(other => other !== folder)],
      active: folder,
    },
  };
}

/** `history` with the window of container `name` closed: its folders stay and none of them is active. */
export function withFolderClosed(
  history: FolderHistory,
  name: string,
): FolderHistory {
  const record = history[name];
  return record === undefined
    ? history
    : {...history, [name]: {...record, active: undefined}};
}

/** `history` without `folder` of container `name`; the container with no folder left is dropped. */
export function withFolderRemoved(
  history: FolderHistory,
  name: string,
  folder: string,
): FolderHistory {
  const record = history[name];
  if (record === undefined) {
    return history;
  }
  const folders = record.folders.filter(other => other !== folder);
  const others = Object.fromEntries(
    Object.entries(history).filter(([other]) => other !== name),
  );
  return folders.length === 0
    ? others
    : {
        ...others,
        [name]: {
          ...record,
          folders,
          active: record.active === folder ? undefined : record.active,
        },
      };
}

/**
 * `history` with the folders a window of container `name` has open: they are opened last to first, so that the first
 * is the most recent and the active one; a window with no folder leaves the folders it had and none active. A dev
 * container's window gives its `original` folder too, which the record keeps beside the folders it has.
 */
export function withWindowFolders(
  history: FolderHistory,
  name: string,
  folders: readonly string[],
  original?: string,
): FolderHistory {
  const opened =
    folders.length === 0
      ? withFolderClosed(history, name)
      : folders
          .toReversed()
          .reduce(
            (changed, folder) => withFolderOpened(changed, name, folder),
            history,
          );
  const record = opened[name];
  return original === undefined || record === undefined
    ? opened
    : {...opened, [name]: {...record, original}};
}

/**
 * The folders a dev container's window records: those of a window of one folder, without its `original` folder, which the
 * record keeps beside them; none for a window of a workspace file or of several folders, whose container stays one row.
 */
export function recordableFoldersOf(
  windowFolders: readonly string[],
  hasWorkspaceFile: boolean,
  original: string,
): string[] | undefined {
  return hasWorkspaceFile || windowFolders.length !== 1
    ? undefined
    : windowFolders.filter(folder => folder !== original);
}

/** The key under which the profile keeps the folder history. */
export const FOLDER_HISTORY_KEY =
  'remote-oss.remote-containers.attachedFolderHistory';

/** The history the profile keeps: every window of the profile reads the same one. */
export function storedHistoryOf(memento: IntentMemento): FolderHistory {
  return historyOf(memento.get(FOLDER_HISTORY_KEY));
}

/** Changes the history the profile keeps; nothing is written when the change leaves it as it was. */
export async function updateStoredHistory(
  memento: IntentMemento,
  change: (history: FolderHistory) => FolderHistory,
): Promise<void> {
  const before = storedHistoryOf(memento);
  const after = change(before);
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    await memento.update(FOLDER_HISTORY_KEY, after);
  }
}
