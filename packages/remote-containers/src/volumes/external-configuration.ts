/**
 * @fileoverview The configuration a repository cloned into a volume has under the user's `repositoryConfigurationPaths`:
 * the first root that holds `<host>/<owner>/<repo>/.devcontainer/devcontainer.json` for the clone's
 * URL, the folder its remote URL maps to as for a local folder. No other shape of folder counts.
 */

import path from 'node:path';
import {mirroredFolderIn, mirroredPathsOf} from '../config/mirrored-paths.ts';

/** The file of a configuration folder that a repository's configuration is read from. */
const CONFIGURATION_FILE = path.join('.devcontainer', 'devcontainer.json');

/** A configuration found under a root: its path on the host, and its text. */
export interface ExternalConfiguration {
  file: string;
  text: string;
}

/**
 * The configuration for the clone of `url` under the first of `roots` that has one: the file of the folder the URL maps
 * to, read by `readText` (`undefined` for a file that is not there). A URL that maps to no folder has none.
 */
export async function externalConfigurationOf(
  roots: readonly string[],
  url: string,
  readText: (file: string) => Promise<string | undefined>,
): Promise<ExternalConfiguration | undefined> {
  for (const relative of mirroredPathsOf(url)) {
    for (const root of roots) {
      const folder = mirroredFolderIn(root, relative);
      if (folder === undefined) {
        continue;
      }
      const file = path.join(folder, CONFIGURATION_FILE);
      const text = await readText(file);
      if (text !== undefined) {
        return {file, text};
      }
    }
  }
  return undefined;
}
