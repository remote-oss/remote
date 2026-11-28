/**
 * @fileoverview release-tag: the package a release tag names, and the VSIX the tag's run packs for it. A tag is
 * `<folder>-v<version>`: the folder under `packages/` of an extension the release ships (`SHIPPED_EXTENSION_IDS`)
 * and that manifest's version, so a tag can publish neither a package the release doesn't ship nor a version its
 * manifest doesn't hold. The workflows start a tag's run on `remote-*-v[0-9]*.[0-9]*.[0-9]*` only.
 *
 *   node tools/release-tag.ts <tag>   prints `folder=<folder>` and `vsix=<file>` for the step's outputs, or fails
 *                                     naming what the tag gets wrong
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {isMainModule, packageFolders, REPOSITORY_ROOT} from './repository.ts';
import {SHIPPED_EXTENSION_IDS} from './vsix-rules.ts';

/** A release tag's package folder, and the VSIX its run packs, relative to the repository. */
export interface Release {
  folder: string;
  vsix: string;
}

/** A tag: a package folder, `-v`, and a semantic version with an optional pre-release part. */
const TAG_SHAPE = /^(.+)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** The fields of a manifest a tag is checked against. */
interface Manifest {
  name?: string;
  publisher?: string;
  version?: string;
}

/** The release tag `releaseTag` names in the repository at `root`, or what is wrong with it. */
export function releaseOf(root: string, releaseTag: string): Release | string {
  const parts = TAG_SHAPE.exec(releaseTag);
  if (parts === null) {
    return `${releaseTag} is no release tag: a tag is <folder>-v<version>`;
  }
  const folder = String(parts[1]);
  const version = String(parts[2]);
  if (!packageFolders(root).includes(folder)) {
    return `${releaseTag} names no package: there is no folder packages/${folder}`;
  }
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'packages', folder, 'package.json'), 'utf8'),
  ) as Manifest;
  const name = String(manifest.name);
  if (
    !SHIPPED_EXTENSION_IDS.includes(`${String(manifest.publisher)}.${name}`)
  ) {
    return `${releaseTag} names packages/${folder}, which the release doesn't ship`;
  }
  if (manifest.version !== version) {
    return `${releaseTag} names version ${version}, but packages/${folder} is at ${String(manifest.version)}`;
  }
  return {folder, vsix: path.posix.join('dist', `${name}-${version}.vsix`)};
}

if (isMainModule(import.meta.url)) {
  const release = releaseOf(REPOSITORY_ROOT, process.argv[2] ?? '');
  if (typeof release === 'string') {
    console.error(`release-tag: ${release}`);
    process.exitCode = 1;
  } else {
    console.log(`folder=${release.folder}`);
    console.log(`vsix=${release.vsix}`);
  }
}
