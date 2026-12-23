/**
 * @fileoverview The name of a `vsc-` image tag and the tag itself, as the dev container CLI gives the image it builds for a
 * folder: the folder's base name in lower case with what Docker does not take dropped, then the SHA-256 of the folder's
 * path.
 */

import path from 'node:path';

/** The part of a `vsc-` tag that names `folder`: its base name in lower case, with what Docker does not take dropped. */
export function nameOf(folder: string): string {
  return path
    .basename(folder)
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]/g, '');
}

/** The tag the CLI gives the image it builds for `folder`, without `-uid`, when the hash part is `hash`. */
export function tagWithHash(folder: string, hash: string): string {
  return `vsc-${nameOf(folder)}-${hash}`;
}
