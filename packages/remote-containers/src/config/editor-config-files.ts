/**
 * @fileoverview What discovery asks of the file system, answered through the editor's own: the way to read the
 * configuration files of a folder on a remote host, which the extension's own process cannot open by path.
 */

import type {ConfigFiles} from './discovery.ts';

/** The `FileType` flags of the editor's file system a listing tells apart: a link carries its target's flag too. */
const FILE_TYPE = {file: 1, directory: 2} as const;

/** What the listing needs of the editor's file system, by the path on the host. */
export interface EditorFileSystem {
  /** The names of the folder's entries with their `FileType` flags; it fails when the folder is not there. */
  readDirectory(
    path: string,
  ): PromiseLike<ReadonlyArray<readonly [string, number]>>;
}

/** What a `FileType` of the editor is to discovery: a folder, a file, or neither (a link counts as its target). */
export function kindOfFileType(type: number): 'file' | 'folder' | 'other' {
  if (Math.floor(type / FILE_TYPE.directory) % 2 === 1) {
    return 'folder';
  }
  return type % 2 === FILE_TYPE.file ? 'file' : 'other';
}

/** The listing of discovery over the editor's file system; none for a folder that cannot be listed. */
export function editorListing(
  files: EditorFileSystem,
): Pick<ConfigFiles, 'list'> {
  return {
    list: async folder => {
      try {
        return (await files.readDirectory(folder)).map(([name, type]) => ({
          name,
          kind: kindOfFileType(type),
        }));
      } catch {
        return [];
      }
    },
  };
}
