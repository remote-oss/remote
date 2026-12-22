/**
 * @fileoverview The files whose change the window tells the user about: the configuration, the Dockerfile it names, the
 * compose files of a Compose configuration, and the Dockerfile its primary service builds from.
 */

import path from 'node:path';
import {
  composeFileNamesOf,
  dockerfileValueOf,
} from '../config/configuration-text.ts';

/**
 * Each watched file's identifier and absolute path. A value with a variable or an empty value names no Dockerfile. The
 * compose files are named by their values as written, and the service's Dockerfile by its path from the configuration's
 * folder, written with `/` on every platform, as the notification shows it (`../Dockerfile`, never a backslash). The paths are
 * read with `pathModule`, the platform's by default.
 */
export function watchedFilesOf(
  parsed: Record<string, unknown> | undefined,
  configFile: string,
  serviceDockerfile?: string,
  pathModule: typeof path = path,
): ReadonlyMap<string, string> {
  const folder = pathModule.dirname(configFile);
  const files = new Map([[pathModule.basename(configFile), configFile]]);
  const value = parsed === undefined ? undefined : dockerfileValueOf(parsed);
  if (value !== undefined && value !== '' && !value.includes('${')) {
    files.set(value, pathModule.resolve(folder, value));
  }
  for (const name of composeFileNamesOf(parsed?.dockerComposeFile) ?? []) {
    if (name !== '' && !name.includes('${')) {
      files.set(name, pathModule.resolve(folder, name));
    }
  }
  if (serviceDockerfile !== undefined) {
    files.set(
      pathModule
        .relative(folder, serviceDockerfile)
        .split(pathModule.sep)
        .join('/'),
      serviceDockerfile,
    );
  }
  return files;
}
