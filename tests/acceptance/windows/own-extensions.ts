/**
 * @fileoverview The folders of this project's own extensions among the ones a server installed. It imports nothing from
 * the harness or the editor, so that the tools project can test it.
 */

/** The start of the folder of an extension of ours: its publisher, `remote-oss`, and the dot. */
const OWN_PREFIX = 'remote-oss.';

/** The folders among `folders` that hold an extension of ours; none when the server installed only others. */
export function ownExtensionsOf(folders: readonly string[]): string[] {
  return folders.filter(folder => folder.startsWith(OWN_PREFIX));
}
