/**
 * @fileoverview prerelease-pack: the build job of `.github/workflows/prerelease.yml` (ADR-0017). It packs each package
 * the plan (tools/prerelease.ts) gave into dist/prerelease/ in pre-release mode, with the version stamped into the
 * build's own copy of its manifest and its CHANGELOG's `## Next release` section named after the pre-release, checks
 * each VSIX's own manifest, and prints the sha256 of each as `hashes=` (JSON, by folder) for the step's outputs. The
 * publish jobs check the VSIX against that hash; the plan, which decides what is published, is apart from this file.
 *
 *     node tools/prerelease-pack.ts    reads `PRERELEASE_SHA` (the pinned commit) and `PRERELEASE_PACKAGES` (the plan's
 *                                      `packages`)
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  packageExtensions,
  PRERELEASE_OUTPUT,
  type VsceRunner,
} from './package-extensions.ts';
import {
  type CommandOut,
  type Planned,
  type ReleaseTag,
  report,
} from './prerelease.ts';
import {
  preReleaseProblems,
  sha256Of,
  vsixChannelFacts,
} from './prerelease-vsix.ts';
import {NEXT_RELEASE_HEADING} from './release-tag.ts';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/**
 * The CHANGELOG `changelog` as the pre-release `version` of `commit` ships it: its `## Next release` heading becomes
 * `## <version> (pre-release, from <sha7>)`. Right after a release there is no such section, so the heading goes above
 * the newest release's section, with "No changes since <release>." when `commit` is that release's own.
 */
export function prereleaseChangelog(
  changelog: string,
  version: string,
  commit: string,
  release?: ReleaseTag,
): string {
  const heading = `## ${version} (pre-release, from ${commit.slice(0, 7)})`;
  const lines = changelog.split('\n');
  const next = lines.findIndex(line => line.trimEnd() === NEXT_RELEASE_HEADING);
  if (next >= 0) {
    lines[next] = heading;
    return lines.join('\n');
  }
  const section =
    release?.commit === commit
      ? [heading, '', `No changes since ${release.version}.`, '']
      : [heading, ''];
  const first = lines.findIndex(line => line.startsWith('## '));
  lines.splice(first < 0 ? lines.length : first, 0, ...section);
  return lines.join('\n');
}

/**
 * Packs each of the planned packages `packages` of the commit `commit` in pre-release mode into dist/prerelease/,
 * checks each VSIX's manifest, and gives their sha256 by folder; throws for a VSIX the check refuses.
 */
export function packPlanned(
  root: string,
  commit: string,
  packages: readonly Planned[],
  vsce?: VsceRunner,
): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const planned of packages) {
    packageExtensions(root, [planned.folder], vsce, commit, {
      version: planned.version,
      changelog: text =>
        prereleaseChangelog(text, planned.version, commit, planned.release),
    });
    const vsix = path.join(
      root,
      PRERELEASE_OUTPUT,
      `${planned.name}-${planned.version}.vsix`,
    );
    const problems = preReleaseProblems(
      vsixChannelFacts(vsix),
      planned.version,
    );
    if (problems.length > 0) {
      throw new Error(
        problems.map(problem => `${planned.folder}: ${problem}`).join('\n'),
      );
    }
    hashes[planned.folder] = sha256Of(readFileSync(vsix));
  }
  return hashes;
}

/** Packs the plan's packages of the commit `PRERELEASE_SHA` for the repository at `root`, and gives the exit code. */
export function runPack(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  streams: CommandOut,
): number {
  const commit = environment.PRERELEASE_SHA ?? '';
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    report(
      streams,
      `PRERELEASE_SHA is ${commit === '' ? 'unset' : commit}, not a full commit sha`,
    );
    return 1;
  }
  try {
    const packages = JSON.parse(
      environment.PRERELEASE_PACKAGES ?? '[]',
    ) as Planned[];
    const hashes = packPlanned(root, commit, packages);
    for (const [folder, hash] of Object.entries(hashes)) {
      report(streams, `${folder}: sha256 ${hash}`);
    }
    streams.output(`hashes=${JSON.stringify(hashes)}`);
    return 0;
  } catch (error) {
    report(streams, messageOf(error));
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runPack(REPOSITORY_ROOT, process.env, {
    output: line => {
      console.log(line);
    },
    note: line => {
      console.error(`prerelease-pack: ${line}`);
    },
    ...(process.env.GITHUB_STEP_SUMMARY === undefined
      ? {}
      : {summary: process.env.GITHUB_STEP_SUMMARY}),
  });
}
