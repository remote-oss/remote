/**
 * @fileoverview release-tag: the package a release tag names, the VSIX the tag's run packs for it, and its release
 * notes. A tag is `<folder>-v<version>`: a folder that `tools/release-packages.json` lists, whose extension the
 * release ships (`SHIPPED_EXTENSION_IDS`), and that manifest's version. So a tag can publish neither a package that no
 * release decision listed, nor a version its manifest doesn't hold. The workflows start a tag's run on `remote-*-v[0-9]*.[0-9]*.[0-9]*`
 * only. The notes are the `## <version>` section of the package's `CHANGELOG.md`, or of `docs/<folder>/CHANGELOG.md`
 * for a package that ships none (the pack), and the GitHub release's title is the display name and the version. The
 * tag's commit must be on main as the run fetched it (`refs/remotes/origin/main`).
 *
 *   node tools/release-tag.ts <tag>   writes the notes and the title to dist/release-notes.md and
 *                                     dist/release-title.txt, and prints `folder=`, `vsix=`, `notes=` and `title=`
 *                                     for the step's outputs; or fails naming what the tag gets wrong
 */

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {isMainModule, packageFolders, REPOSITORY_ROOT} from './repository.ts';
import {SHIPPED_EXTENSION_IDS} from './vsix-rules.ts';

/** A release tag's package folder, the VSIX its run packs (relative to the repository), and its release's text. */
export interface Release {
  folder: string;
  vsix: string;
  title: string;
  notes: string;
}

/** A tag: a package folder, `-v`, and a semantic version with an optional pre-release part. */
const TAG_SHAPE = /^(.+)-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** The package folders a release tag may name: the release owner's decision, which a pull request changes. */
const RELEASES_FILE = 'tools/release-packages.json';

/** Where the tag's run leaves the release's notes and title, beside the VSIX, relative to the repository. */
const NOTES_FILE = 'dist/release-notes.md';
const TITLE_FILE = 'dist/release-title.txt';

/** Main as the tag's run fetches it: a release's commit must be on it, so that main's review saw what ships. */
const MAIN_REF = 'refs/remotes/origin/main';

/** The fields of a manifest a tag is checked against. */
interface Manifest {
  name?: string;
  publisher?: string;
  version?: string;
  displayName?: string;
}

/** Reads the JSON file at `file`. */
function jsonOf(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

/** The display name of the manifest in `directory`, with a `%key%` placeholder read from its package.nls.json. */
function displayNameOf(directory: string, manifest: Manifest): string {
  const placeholder = /^%(.+)%$/.exec(String(manifest.displayName));
  return placeholder === null
    ? String(manifest.displayName)
    : String(
        jsonOf(path.join(directory, 'package.nls.json'))[
          String(placeholder[1])
        ],
      );
}

/** The text under `## <version>` in `changelog`, up to the next `## ` heading, trimmed; empty when there is none. */
export function sectionOf(changelog: string, version: string): string {
  const lines = changelog.split('\n');
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) {
    return '';
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => line.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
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
  const releasable = JSON.parse(
    readFileSync(path.join(root, RELEASES_FILE), 'utf8'),
  ) as string[];
  if (!releasable.includes(folder)) {
    return `${releaseTag} names packages/${folder}, which ${RELEASES_FILE} doesn't list as releasable`;
  }
  const directory = path.join(root, 'packages', folder);
  const manifest = jsonOf(path.join(directory, 'package.json')) as Manifest;
  const name = String(manifest.name);
  if (
    !SHIPPED_EXTENSION_IDS.includes(`${String(manifest.publisher)}.${name}`)
  ) {
    return `${releaseTag} names packages/${folder}, which the release doesn't ship`;
  }
  if (manifest.version !== version) {
    return `${releaseTag} names version ${version}, but packages/${folder} is at ${String(manifest.version)}`;
  }
  const changelog = [
    path.posix.join('packages', folder, 'CHANGELOG.md'),
    path.posix.join('docs', folder, 'CHANGELOG.md'),
  ].find(file => existsSync(path.join(root, file)));
  if (changelog === undefined) {
    return `${releaseTag}: neither packages/${folder} nor docs/${folder} has a CHANGELOG.md`;
  }
  const notes = sectionOf(
    readFileSync(path.join(root, changelog), 'utf8'),
    version,
  );
  if (notes === '') {
    return `${releaseTag}: ${changelog} has no text under ## ${version}`;
  }
  return {
    folder,
    vsix: path.posix.join('dist', `${name}-${version}.vsix`),
    title: `${displayNameOf(directory, manifest)} ${version}`,
    notes,
  };
}

/** Why the commit checked out in `root` can't be released from: it is not on main, or git can't tell; none when it is. */
export function mainProblem(
  root: string,
  releaseTag: string,
): string | undefined {
  const ancestry = spawnSync(
    'git',
    ['merge-base', '--is-ancestor', 'HEAD', MAIN_REF],
    {cwd: root, encoding: 'utf8'},
  );
  if (ancestry.status === 0) {
    return undefined;
  }
  return ancestry.status === 1
    ? `${releaseTag}: its commit is not on main (${MAIN_REF})`
    : `${releaseTag}: git can't tell whether its commit is on main: ${ancestry.stderr.trim()}`;
}

/** The tag's step outputs, with its notes and title written beside its VSIX under `root`; or what is wrong with it. */
export function writeRelease(
  root: string,
  releaseTag: string,
): string[] | string {
  const release = releaseOf(root, releaseTag);
  if (typeof release === 'string') {
    return release;
  }
  const offMain = mainProblem(root, releaseTag);
  if (offMain !== undefined) {
    return offMain;
  }
  mkdirSync(path.join(root, path.dirname(NOTES_FILE)), {recursive: true});
  writeFileSync(path.join(root, NOTES_FILE), `${release.notes}\n`);
  writeFileSync(path.join(root, TITLE_FILE), release.title);
  return [
    `folder=${release.folder}`,
    `vsix=${release.vsix}`,
    `notes=${NOTES_FILE}`,
    `title=${TITLE_FILE}`,
  ];
}

if (isMainModule(import.meta.url)) {
  const outputs = writeRelease(REPOSITORY_ROOT, process.argv[2] ?? '');
  if (typeof outputs === 'string') {
    console.error(`release-tag: ${outputs}`);
    process.exitCode = 1;
  } else {
    console.log(outputs.join('\n'));
  }
}
