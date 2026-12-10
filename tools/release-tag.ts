/**
 * @fileoverview release-tag: the package a release tag names, the VSIX the tag's run packs for it, and its release
 * notes. A tag is `<folder>-v<version>`: a folder that `tools/release-packages.json` lists, whose extension the
 * release ships (`SHIPPED_EXTENSION_IDS`), and that manifest's version. So a tag can publish neither a package that no
 * release decision listed, nor a version its manifest doesn't hold. The workflows start a tag's run on `remote-*-v[0-9]*.[0-9]*.[0-9]*`
 * only. The notes are the `## <version>` section of the package's `CHANGELOG.md`, or of `docs/<folder>/CHANGELOG.md`
 * for a package that ships none (the pack), and the GitHub release's title is the display name and the version. A
 * CHANGELOG that still holds a `## Next release` section isn't ready for a release: the release's pull request renames
 * that section to the version (ADR-0017, decision 8). The
 * tag's commit must be on main as the run fetched it (`refs/remotes/origin/main`), or on the tag's own release branch
 * `release/<folder>-<version>` (#3459), which the run fetches when it exists.
 *
 *   node tools/release-tag.ts <tag>   writes the notes and the title to dist/release-notes.md and
 *                                     dist/release-title.txt, and prints `folder=`, `vsix=`, `notes=` and `title=`
 *                                     for the step's outputs; or fails naming what the tag gets wrong
 *   node tools/release-tag.ts --release-branch <tag>
 *                                     prints the tag's release branch, `release/<folder>-<version>`, for the run to
 *                                     fetch; or fails for a name of no release tag's shape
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

/** A tag: a package folder, `-v`, and a plain `major.minor.patch`, the only version form the galleries take. */
const TAG_SHAPE = /^(.+)-v(\d+\.\d+\.\d+)$/;

/** The heading of the CHANGELOG section that the pull requests after a release fill, until the next release names it. */
export const NEXT_RELEASE_HEADING = '## Next release';

/** The package folders a release tag may name: the release owner's decision, which a pull request changes. */
const RELEASES_FILE = 'tools/release-packages.json';

/** Where the tag's run leaves the release's notes and title, beside the VSIX, relative to the repository. */
const NOTES_FILE = 'dist/release-notes.md';
const TITLE_FILE = 'dist/release-title.txt';

/** Main as the tag's run fetches it: a release's commit is on it, or on the tag's own release branch (#3459). */
const MAIN_REF = 'refs/remotes/origin/main';

/** Where the tag's run fetches a release branch `release/<folder>-<version>` to, when the branch exists. */
const REMOTE_BRANCHES = 'refs/remotes/origin/';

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
function sectionOf(changelog: string, version: string): string {
  const lines = changelog.split('\n');
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) {
    return '';
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => line.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

/** The package a release tag names: its folder, the version the tag names, its folder's path and its manifest. */
export interface TaggedPackage {
  folder: string;
  version: string;
  directory: string;
  manifest: Manifest;
}

/**
 * The package `releaseTag` names in the repository at `root`, or what is wrong with the tag: its shape, a folder that
 * is no package, isn't releasable or doesn't ship, or a version its manifest doesn't hold. The CHANGELOG is not read:
 * tools/tag-scope.ts picks a tag run's parts from this alone, and `releaseOf` adds the notes.
 */
export function taggedPackageOf(
  root: string,
  releaseTag: string,
): TaggedPackage | string {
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
  if (
    !SHIPPED_EXTENSION_IDS.includes(
      `${String(manifest.publisher)}.${String(manifest.name)}`,
    )
  ) {
    return `${releaseTag} names packages/${folder}, which the release doesn't ship`;
  }
  if (manifest.version !== version) {
    return `${releaseTag} names version ${version}, but packages/${folder} is at ${String(manifest.version)}`;
  }
  return {folder, version, directory, manifest};
}

/**
 * The release `releaseTag` names in the repository at `root`, or what is wrong with it: the tag's package, then its
 * CHANGELOG, which has no `## Next release` section left and has text under `## <version>`.
 */
export function releaseOf(root: string, releaseTag: string): Release | string {
  const tagged = taggedPackageOf(root, releaseTag);
  if (typeof tagged === 'string') {
    return tagged;
  }
  const {folder, version, directory, manifest} = tagged;
  const name = String(manifest.name);
  const changelog = [
    path.posix.join('packages', folder, 'CHANGELOG.md'),
    path.posix.join('docs', folder, 'CHANGELOG.md'),
  ].find(file => existsSync(path.join(root, file)));
  if (changelog === undefined) {
    return `${releaseTag}: neither packages/${folder} nor docs/${folder} has a CHANGELOG.md`;
  }
  const changelogText = readFileSync(path.join(root, changelog), 'utf8');
  if (
    changelogText
      .split('\n')
      .some(line => line.trimEnd() === NEXT_RELEASE_HEADING)
  ) {
    return `${releaseTag}: ${changelog} still has a ${NEXT_RELEASE_HEADING} section; the release names it ## ${version}`;
  }
  const notes = sectionOf(changelogText, version);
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

/** The release branch of a tag, `release/<folder>-<version>`, or undefined for a name of no release tag's shape. */
export function releaseBranchOf(releaseTag: string): string | undefined {
  const parts = TAG_SHAPE.exec(releaseTag);
  return parts === null
    ? undefined
    : `release/${String(parts[1])}-${String(parts[2])}`;
}

/** Whether HEAD in `root` is an ancestor of `ref`: 0 when it is, 1 when it isn't, else git couldn't tell. */
function ancestryOf(root: string, ref: string) {
  return spawnSync('git', ['merge-base', '--is-ancestor', 'HEAD', ref], {
    cwd: root,
    encoding: 'utf8',
  });
}

/**
 * Why the commit checked out in `root` can't be released from, or none when it can: it is on main, or on the tag's own
 * release branch as the run fetched it; a commit on another release branch, or on neither, is refused, and so is one
 * whose ancestry git can't tell from main.
 */
export function mainProblem(
  root: string,
  releaseTag: string,
): string | undefined {
  const onMain = ancestryOf(root, MAIN_REF);
  if (onMain.status === 0) {
    return undefined;
  }
  if (onMain.status !== 1) {
    return `${releaseTag}: git can't tell whether its commit is on main: ${onMain.stderr.trim()}`;
  }
  const branch = releaseBranchOf(releaseTag);
  if (branch === undefined) {
    return `${releaseTag}: its commit is not on main (${MAIN_REF})`;
  }
  const branchRef = `${REMOTE_BRANCHES}${branch}`;
  return ancestryOf(root, branchRef).status === 0
    ? undefined
    : `${releaseTag}: its commit is on neither main (${MAIN_REF}) nor its release branch (${branchRef})`;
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

if (isMainModule(import.meta.url) && process.argv[2] === '--release-branch') {
  const branch = releaseBranchOf(process.argv[3] ?? '');
  if (branch === undefined) {
    console.error(`release-tag: ${String(process.argv[3])} is no release tag`);
    process.exitCode = 1;
  } else {
    console.log(branch);
  }
} else if (isMainModule(import.meta.url)) {
  const outputs = writeRelease(REPOSITORY_ROOT, process.argv[2] ?? '');
  if (typeof outputs === 'string') {
    console.error(`release-tag: ${outputs}`);
    process.exitCode = 1;
  } else {
    console.log(outputs.join('\n'));
  }
}
