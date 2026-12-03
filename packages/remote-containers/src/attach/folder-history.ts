/**
 * @fileoverview The folders opened in attached containers, kept in the profile by container name: most recent first,
 * and the one the last window had active. It outlives the container, so a new container with the name shows the folders
 * again. The attached window writes it, and the Dev Containers view reads it.
 */

/** What is recorded of one container: its folders, most recent first, and the active one, if a window holds one. */
interface FolderRecord {
  folders: readonly string[];
  active: string | undefined;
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
  const {active} = stored;
  return {
    folders,
    active:
      typeof active === 'string' && folders.includes(active)
        ? active
        : undefined,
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
  const folders = history[name]?.folders ?? [];
  return {
    ...history,
    [name]: {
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
    : {...history, [name]: {folders: record.folders, active: undefined}};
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
          folders,
          active: record.active === folder ? undefined : record.active,
        },
      };
}

/**
 * `history` with the folders a window of container `name` has open: they are opened last to first, so that the first
 * is the most recent and the active one; a window with no folder leaves the folders it had and none active.
 */
export function withWindowFolders(
  history: FolderHistory,
  name: string,
  folders: readonly string[],
): FolderHistory {
  return folders.length === 0
    ? withFolderClosed(history, name)
    : folders
        .toReversed()
        .reduce(
          (changed, folder) => withFolderOpened(changed, name, folder),
          history,
        );
}

/** The name of the file the history is kept in, in the extension's global storage folder. */
export const FOLDER_HISTORY_FILE = 'attached-folder-history.json';

/** The disk the history file is on. */
export interface HistoryFiles {
  /** The text of the file; none when it is missing or cannot be read. */
  read(file: string): Promise<string | undefined>;
  /** Writes the text to the file, which the folder around it holds or is made for. */
  write(file: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** A name part that no other write uses. */
  unique(): string;
}

/** The history of one file, read and changed on the disk each time, so that every window of the profile shares it. */
export interface HistoryStore {
  /** The history in the file now; empty for a file that is missing, unreadable or not a history. */
  read(): Promise<FolderHistory>;
  /**
   * Changes the history: the file is read again first, the change is applied to what it holds, and the result is written
   * to a file of its own that is then renamed over the old one. Nothing is written when the change leaves it as it was.
   * The changes of one store run one after the other.
   */
  update(change: (history: FolderHistory) => FolderHistory): Promise<void>;
}

/** The store of the history in `file`. */
export function historyStoreOf(
  files: HistoryFiles,
  file: string,
): HistoryStore {
  let tail: Promise<unknown> = Promise.resolve();
  async function read(): Promise<FolderHistory> {
    const text = await files.read(file);
    if (text === undefined) {
      return {};
    }
    try {
      return historyOf(JSON.parse(text));
    } catch {
      return {};
    }
  }
  async function update(
    change: (history: FolderHistory) => FolderHistory,
  ): Promise<void> {
    const before = await read();
    const after = change(before);
    if (JSON.stringify(after) === JSON.stringify(before)) {
      return;
    }
    const temporary = `${file}.${files.unique()}.tmp`;
    await files.write(temporary, JSON.stringify(after));
    await files.rename(temporary, file);
  }
  return {
    read,
    update: change => {
      const done = tail.then(() => update(change));
      tail = done.catch(() => undefined);
      return done;
    },
  };
}
