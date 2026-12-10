/**
 * @fileoverview A folder as the editor names it, which is how the dev container CLI labels a folder's container. It
 * imports nothing from the harness or the editor, so that the tools project can test it.
 */

import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import nodePath from 'node:path';

/**
 * `folder` as the editor names it: on Windows a URI's fsPath gives a drive path's letter in lower case, so the label
 * `devcontainer.local_folder` holds `c:\…` for the folder `C:\…`. Any other path is unchanged.
 */
export function editorFolderOf(folder: string): string {
  return /^[A-Za-z]:[\\/]/.test(folder)
    ? `${folder.charAt(0).toLowerCase()}${folder.slice(1)}`
    : folder;
}

/** The sha256 of `folder` as the editor names it, which is the hash the dev container CLI puts in the tag of the image it builds for the folder. */
export function folderHashOf(folder: string): string {
  return createHash('sha256').update(editorFolderOf(folder)).digest('hex');
}

/**
 * `path` as the harness writes a path: a drive path's letter in upper case (the editor reports it in lower case, the
 * folders the rows make have the upper-case one), and a path under the run base's real path back under the run base —
 * on macOS the base `/tmp/…` is really `/private/tmp/…`, so the editor reports the file with the real path (proteus's
 * design check on #3505: e3's red in the first full macOS run). `base` is the harness's run base; with no base, or a
 * base with no link, the mapping is the identity. Any other path is unchanged.
 */
export function harnessFolderOf(
  path: string,
  base: string = process.env.HARNESS_RUN_FOLDER ?? '',
): string {
  if (base !== '') {
    const realBase = realpathSync(base);
    if (path.startsWith(realBase + nodePath.sep)) {
      path = base + path.slice(realBase.length);
    }
  }
  return /^[A-Za-z]:[\\/]/.test(path)
    ? `${path.charAt(0).toUpperCase()}${path.slice(1)}`
    : path;
}
