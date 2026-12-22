/**
 * @fileoverview The client's default cache folder: on a machine whose temporary folder is shared by its users it is a
 * folder of the user's own, made with mode 700 and used only while it is a directory of this user alone. A folder
 * that is none of that is not used: the window keeps its cache in a new folder of its own, which lasts only as long
 * as the temporary folder keeps it.
 */

import {lstatSync, mkdirSync, mkdtempSync} from 'node:fs';
import type {Logger} from 'lib-log';

/** The name every default cache folder starts with. */
const CACHE_FOLDER = 'vscode-remote-containers';

/** What the choice of the folder reads and does. */
export interface CacheFolderFiles {
  /** Makes `folder` with mode 700 and the folders above it; one that exists is not an error. */
  makeFolder(folder: string): void;
  /** What is at `path`, a link not followed; none when nothing is. */
  inspect(
    path: string,
  ): {isFolder: boolean; owner: number; mode: number} | undefined;
  /** Makes a new folder of the user's alone, named `prefix` and a random part, and gives its path. */
  makeUniqueFolder(prefix: string): string;
}

/** The files of this machine. */
export const NODE_CACHE_FOLDER_FILES: CacheFolderFiles = {
  makeFolder: folder => {
    mkdirSync(folder, {recursive: true, mode: 0o700});
  },
  inspect: path => {
    try {
      const found = lstatSync(path);
      return {
        isFolder: found.isDirectory(),
        owner: found.uid,
        mode: found.mode & 0o777,
      };
    } catch {
      return undefined;
    }
  },
  makeUniqueFolder: prefix => mkdtempSync(prefix),
};

/** The default cache folder of this user, in `temporaryFolder`, as the module's text says. */
export function defaultCacheFolderOf(options: {
  platform: string;
  temporaryFolder: string;
  /** The user's number; none where the machine has none, which is Windows, whose temporary folder is the user's own. */
  userId: number | undefined;
  files: CacheFolderFiles;
  logger: Logger;
}): string {
  const {platform, temporaryFolder, userId, files, logger} = options;
  if (platform === 'win32' || userId === undefined) {
    return `${temporaryFolder}/${CACHE_FOLDER}`;
  }
  const folder = `${temporaryFolder}/${CACHE_FOLDER}-${String(userId)}`;
  try {
    files.makeFolder(folder);
  } catch {
    // The check below says why the folder is no use.
  }
  const found = files.inspect(folder);
  if (
    found?.isFolder === true &&
    found.owner === userId &&
    found.mode === 0o700
  ) {
    return folder;
  }
  logger.warn(
    `the cache folder ${folder} is not a folder of this user alone; this window keeps its cache in a new folder`,
  );
  return files.makeUniqueFolder(
    `${temporaryFolder}/${CACHE_FOLDER}-${String(userId)}-`,
  );
}
