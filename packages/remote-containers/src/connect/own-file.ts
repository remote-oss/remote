/**
 * @fileoverview Whether a file of the client's cache is the user's own to use: a regular file, not a link, that this
 * user owns and that no other user can write. On Windows the temporary folder is the user's own and every file passes.
 */

import {lstat} from 'node:fs/promises';

/** What is known of a file at a path, a link not followed. */
export interface FileFacts {
  isFile: boolean;
  owner: number;
  mode: number;
}

/** Whether `found` is a regular file of the user `userId` that the group and the others cannot write. */
export function isOwnPlainFile(
  found: FileFacts | undefined,
  userId: number | undefined,
): boolean {
  return (
    found?.isFile === true &&
    found.owner === userId &&
    (found.mode & 0o022) === 0
  );
}

/** The check of a file on this machine, for the user of this process. */
export function nodeOwnFile(
  platform: string,
  userId: number | undefined,
): (file: string) => Promise<boolean> {
  if (platform === 'win32' || userId === undefined) {
    return () => Promise.resolve(true);
  }
  return async file => {
    try {
      const found = await lstat(file);
      return isOwnPlainFile(
        {isFile: found.isFile(), owner: found.uid, mode: found.mode},
        userId,
      );
    } catch {
      return false;
    }
  };
}
