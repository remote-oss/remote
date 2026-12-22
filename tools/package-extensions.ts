/**
 * @fileoverview package-extensions: packages each bundled extension into a VSIX with `vsce package
 * --no-dependencies` (ADR-0002, decision 5) and fails when a VSIX would hold a `node_modules` file.
 *
 *     node tools/package-extensions.ts                  every extension whose bundle exists, and every code-less pack
 *     node tools/package-extensions.ts remote-ssh-edit  the named package folders
 *
 * Run `pnpm build` first. The VSIX files are written to `dist/` at the repository root.
 *
 * In pre-release mode (ADR-0017, `tools/prerelease.ts`) the package's manifest takes the pre-release's version and its
 * CHANGELOG the pre-release's heading for the packing only, vsce packs with `--pre-release`, and the VSIX is written to
 * `dist/prerelease/`; both files are put back as they were, whatever happens.
 */

import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  isMainModule,
  messageOf,
  packageFolders,
  REPOSITORY_ROOT,
  resolveBinary,
} from './repository.ts';
import {vsixProblems} from './vsix-rules.ts';

/** Runs vsce with the arguments in a package folder and returns its standard output; throws when it fails. */
export type VsceRunner = (vsceArguments: string[], folder: string) => string;

/** A pre-release's packing: the version it stamps, and its CHANGELOG as the pre-release ships it. */
export interface PreReleaseMode {
  version: string;
  changelog(text: string): string;
}

/** Where pre-release mode writes its VSIX files, relative to the repository. */
export const PRERELEASE_OUTPUT = path.join('dist', 'prerelease');

interface Manifest {
  name?: string;
  version?: string;
  main?: string;
  extensionPack?: string[];
  publisher?: string;
  license?: string;
  icon?: string;
  engines?: {vscode?: string};
  repository?: {url?: string; directory?: string};
}

/** Whether a manifest is a code-less pack: it lists an `extensionPack` and has no `main`, so there is no bundle to build. */
function isCodeless(manifest: Manifest): boolean {
  return manifest.main === undefined && manifest.extensionPack !== undefined;
}

/** The manifest of package folder `folder`, or nothing when it has none. */
function manifestOf(root: string, folder: string): Manifest | undefined {
  const file = path.join(root, 'packages', folder, 'package.json');
  // A package.json is a JSON object; the fields read here are checked where they are used.
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Manifest)
    : undefined;
}

/** The variable a release tag's run names its tag in, for the base URLs (`ci.yml`'s package step sets it). */
export const RELEASE_REF_VARIABLE = 'REMOTE_OSS_RELEASE_REF';

/** The git ref the base URLs name: the tag a release's run gives in `environment`, else `HEAD`. */
export function releaseReferenceOf(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const named = environment[RELEASE_REF_VARIABLE];
  return named === undefined || named === '' ? 'HEAD' : named;
}

/**
 * The vsce flags that make the README's relative links and images resolve from the package's own folder of the
 * repository at `reference`, as they do on GitHub. vsce reads `repository.url` only, so without them `../../docs/x.md`
 * resolves from the repository's `blob/HEAD` and names a page that does not exist. A release's VSIX names its tag, so
 * its links keep the files of that release. None for a manifest with no GitHub repository.
 */
export function baseUrlArguments(
  manifest: Manifest,
  reference = 'HEAD',
): string[] {
  const {url, directory} = manifest.repository ?? {};
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(
    url ?? '',
  );
  if (match === null || directory === undefined) {
    return [];
  }
  const base = `https://github.com/${match[1] ?? ''}`;
  return [
    '--baseContentUrl',
    `${base}/blob/${reference}/${directory}`,
    '--baseImagesUrl',
    `${base}/raw/${reference}/${directory}`,
  ];
}

function runVsce(vsceArguments: string[], folder: string): string {
  const result = spawnSync(
    process.execPath,
    [resolveBinary('@vscode/vsce/vsce'), ...vsceArguments],
    {cwd: folder, encoding: 'utf8'},
  );
  if (result.status !== 0) {
    throw new Error(
      `vsce ${vsceArguments[0] ?? ''} failed in ${folder}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/**
 * Packages the folder `folder` under `<root>/packages` and gives the VSIX's path relative to `root`. Throws for a
 * folder that does not exist, an unbuilt bundle, or a file list that holds `node_modules`.
 */
function packageFolder(
  root: string,
  folder: string,
  vsce: VsceRunner,
  reference: string,
  preRelease: PreReleaseMode | undefined,
): string {
  const directory = path.join(root, 'packages', folder);
  if (!existsSync(path.join(directory, 'package.json'))) {
    throw new Error(`no package folder packages/${folder}`);
  }
  const manifest = manifestOf(root, folder) ?? {};
  if (
    !isCodeless(manifest) &&
    (manifest.main === undefined ||
      !existsSync(path.join(directory, manifest.main)))
  ) {
    throw new Error(
      `packages/${folder}: no built ${manifest.main ?? 'main'}; run pnpm build`,
    );
  }
  const listed = vsce(['ls', '--no-dependencies'], directory)
    .split('\n')
    .filter(line => line !== '');
  const bundled = listed.filter(line =>
    line.split(/[\\/]/).includes('node_modules'),
  );
  if (bundled.length > 0) {
    throw new Error(
      `packages/${folder}: the VSIX would hold ${bundled.join(', ')}`,
    );
  }
  const problems = vsixProblems(folder, manifest, listed);
  if (problems.length > 0) {
    throw new Error(problems.join('\n'));
  }
  const version = preRelease?.version ?? manifest.version ?? '0.0.0';
  const output = path.join(
    root,
    preRelease === undefined ? 'dist' : PRERELEASE_OUTPUT,
    `${manifest.name ?? folder}-${version}.vsix`,
  );
  mkdirSync(path.dirname(output), {recursive: true});
  const rewrites: Array<{file: string; original: string; packed: string}> = [];
  if (preRelease !== undefined) {
    const manifestFile = path.join(directory, 'package.json');
    const manifestText = readFileSync(manifestFile, 'utf8');
    rewrites.push({
      file: manifestFile,
      original: manifestText,
      packed: `${JSON.stringify({...(JSON.parse(manifestText) as object), version}, null, 2)}\n`,
    });
    const changelogFile = path.join(directory, 'CHANGELOG.md');
    if (existsSync(changelogFile)) {
      const changelogText = readFileSync(changelogFile, 'utf8');
      rewrites.push({
        file: changelogFile,
        original: changelogText,
        packed: preRelease.changelog(changelogText),
      });
    }
  }
  try {
    for (const rewrite of rewrites) {
      writeFileSync(rewrite.file, rewrite.packed);
    }
    vsce(
      [
        'package',
        '--no-dependencies',
        ...(preRelease === undefined ? [] : ['--pre-release']),
        ...baseUrlArguments(manifest, reference),
        '--out',
        output,
      ],
      directory,
    );
  } finally {
    for (const rewrite of rewrites) {
      writeFileSync(rewrite.file, rewrite.original);
    }
  }
  return path.relative(root, output);
}

/**
 * Packages the named package folders under `<root>/packages`, or every folder whose manifest has a `main` that is
 * built or is a code-less pack, and returns one line per VSIX written. Throws for a folder that does not exist, an
 * unbuilt bundle, or a file list that holds `node_modules`. With `preRelease`, each is packed as that pre-release.
 */
export function packageExtensions(
  root: string,
  folders: string[],
  vsce: VsceRunner = runVsce,
  reference = 'HEAD',
  preRelease?: PreReleaseMode,
): string[] {
  const selected =
    folders.length > 0
      ? folders
      : packageFolders(root).filter(folder => {
          const manifest = manifestOf(root, folder) ?? {};
          return (
            (manifest.main !== undefined &&
              existsSync(path.join(root, 'packages', folder, 'dist'))) ||
            isCodeless(manifest)
          );
        });
  return selected.map(
    folder =>
      `${folder}: ${packageFolder(root, folder, vsce, reference, preRelease)}`,
  );
}

if (isMainModule(import.meta.url)) {
  try {
    // A release tag's run names its tag, so the VSIX's README links keep that release's files.
    for (const outcome of packageExtensions(
      REPOSITORY_ROOT,
      process.argv.slice(2),
      runVsce,
      releaseReferenceOf(process.env),
    )) {
      console.log(`package: ${outcome}`);
    }
  } catch (error) {
    console.error(`package: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
