/**
 * @fileoverview The pure names of the Windows-side server cache of WSL: the name of the archive an entry holds, and the
 * folder of a client's entries.
 */

import path from 'node:path';
import {REFERENCE_UPDATE_HOST, referenceServerArchiveName} from 'lib-product';
import {clientArchiveFolder} from 'lib-server';

/** The platform token the probe of the distribution gives. */
export type WslServerPlatform = 'linux-x64' | 'linux-arm64' | 'linux-alpine';

const UNKNOWN_QUALITY = 'unknown';
const CACHE_FOLDER = 'vscode-remote-wsl';
const ARCHIVE_SUFFIXES = ['.tar.gz', '.tgz'];

/** `segment` percent-decoded, or as it is when it holds a malformed escape. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * The entry name of the archive the resolved URL `url` gives for `platform`. The update service's URL gives the name
 * the product table keeps for it, so an archive already cached under that name is read. Any other URL gives
 * `<platform>-<file name>`: the last non-empty segment of its path (its host name with no segment), percent-decoded,
 * each UTF-16 code unit outside `A-Za-z0-9._-` replaced by `_`, with `.tar.gz` appended unless it ends in `.tar.gz` or
 * `.tgz`. The query and the fragment are never read.
 */
export function cacheEntryName(
  url: string,
  platform: WslServerPlatform,
  quality: string | undefined,
): string {
  const {hostname, pathname} = new URL(url);
  if (hostname === REFERENCE_UPDATE_HOST) {
    return referenceServerArchiveName(quality, platform);
  }
  const segment = pathname.split('/').findLast(each => each !== '') ?? hostname;
  const fileName = decoded(segment).replaceAll(/[^A-Za-z0-9._-]/g, '_');
  const archive = ARCHIVE_SUFFIXES.some(suffix => fileName.endsWith(suffix))
    ? fileName
    : `${fileName}.tar.gz`;
  return `${platform}-${archive}`;
}

/** The cache folder of a client: `home`\vscode-remote-wsl\[applicationName\]quality\commit, with no application name level for `code` and `code-insiders`, whose entries a cache filled earlier keeps. */
export function cacheFolderOf(
  home: string,
  client: {
    applicationName: string;
    quality: string | undefined;
    commit: string;
  },
): string {
  return path.win32.normalize(
    clientArchiveFolder(
      path.win32.join(home, CACHE_FOLDER),
      {
        applicationName: client.applicationName,
        quality: client.quality ?? UNKNOWN_QUALITY,
      },
      client.commit,
    ),
  );
}
