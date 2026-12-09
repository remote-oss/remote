/**
 * @fileoverview The folder the install command offers to put the `devcontainer` link in: a fixed list of
 * names, each looked at only when the window's PATH names it by its exact text, never a scan of the PATH.
 */

import path from 'node:path';

/** What a path is on disk, following links. */
export type EntryKind = 'folder' | 'other' | 'missing';

/** What the search asks of the machine. */
export interface CandidatePorts {
  kindOf(entry: string): Promise<EntryKind>;
  /** Whether the user can create files in `folder` with no elevation. */
  writable(folder: string): Promise<boolean>;
}

/** The place of the search: the user's home, the system, the window's PATH and its separator. */
export interface CandidateSearch {
  platform: 'linux' | 'darwin';
  home: string;
  pathText: string;
  delimiter: string;
}

/** The fallback folder of macOS, a candidate only where the user can write it. */
const SYSTEM_FOLDER = '/usr/local/bin';

/**
 * The folder to offer, or none. A home name is skipped when the PATH does not list it or it is missing; one that is
 * listed and is not a folder ends the search. `/usr/local/bin` comes last, on macOS only, and only when the user can
 * write it.
 */
export async function candidateFolderOf(
  search: CandidateSearch,
  ports: CandidatePorts,
): Promise<string | undefined> {
  const entries = search.pathText.split(search.delimiter);
  const homeNames = [
    path.posix.join(search.home, 'bin'),
    path.posix.join(search.home, '.local', 'bin'),
  ];
  if (
    search.platform === 'darwin' &&
    entries.includes(SYSTEM_FOLDER) &&
    (await ports.kindOf(SYSTEM_FOLDER)) === 'folder' &&
    (await ports.writable(SYSTEM_FOLDER))
  ) {
    return SYSTEM_FOLDER;
  }
  for (const name of homeNames) {
    if (!entries.includes(name)) {
      continue;
    }
    const kind = await ports.kindOf(name);
    if (kind === 'folder') {
      return name;
    }
    if (kind === 'other') {
      return undefined;
    }
  }
  if (
    search.platform === 'darwin' &&
    entries.includes(SYSTEM_FOLDER) &&
    (await ports.kindOf(SYSTEM_FOLDER)) === 'folder' &&
    (await ports.writable(SYSTEM_FOLDER))
  ) {
    return SYSTEM_FOLDER;
  }
  return undefined;
}
