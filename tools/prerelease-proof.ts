/**
 * @fileoverview prerelease-proof: the dry run of a pre-release (ADR-0017's check), on every ci run. One package packed
 * in pre-release mode carries the pre-release property and its computed version (which also makes publish.yml's
 * release check refuse it); that check passes the package's release VSIX; and the interim publisher uploads the
 * pre-release VSIX as it is to a stand-in registry on this machine (`tools/publish-proof.ts`), so what a registry
 * receives is the checked VSIX.
 *
 *     node tools/prerelease-proof.ts    after `pnpm package` and `npm ci --ignore-scripts` in tools/publish
 */

import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {PRERELEASE_OUTPUT, type VsceRunner} from './package-extensions.ts';
import {packPlanned} from './prerelease-pack.ts';
import {prereleaseVersion} from './prerelease.ts';
import {releaseProblems, vsixChannelFacts} from './prerelease-vsix.ts';
import {PUBLISHER, uploadProblems} from './publish-proof.ts';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/** The package the proof packs: the smallest extension with a bundle, as publish-proof's. */
const PROOF_FOLDER = 'remote-explorer';

/**
 * What is wrong with the pre-release of `folder` in the repository at `root`, packed from `commit` at `start` and
 * uploaded by the publisher `publisher`, beside the release VSIX `pnpm package` wrote; none when the dry run passes.
 */
export async function proofProblems(
  root: string,
  folder: string,
  commit: string,
  start: Date,
  publisher: readonly string[],
  vsce?: VsceRunner,
): Promise<string[]> {
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'packages', folder, 'package.json'), 'utf8'),
  ) as {name?: string; version?: string};
  const name = String(manifest.name);
  const releaseVsix = path.join(
    root,
    'dist',
    `${name}-${String(manifest.version)}.vsix`,
  );
  let preReleaseVsix: string;
  let problems: string[];
  try {
    const version = prereleaseVersion(String(manifest.version), [], start);
    packPlanned(root, commit, [{folder, name, version}], vsce);
    preReleaseVsix = path.join(
      root,
      PRERELEASE_OUTPUT,
      `${name}-${version}.vsix`,
    );
    problems = releaseProblems(vsixChannelFacts(releaseVsix)).map(
      problem => `${path.relative(root, releaseVsix)}: ${problem}`,
    );
  } catch (error) {
    return [messageOf(error)];
  }
  return [...problems, ...(await uploadProblems(publisher, preReleaseVsix))];
}

if (isMainModule(import.meta.url)) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  });
  const problems = await proofProblems(
    REPOSITORY_ROOT,
    PROOF_FOLDER,
    head.stdout.trim(),
    new Date(),
    [path.join(REPOSITORY_ROOT, PUBLISHER)],
  );
  for (const problem of problems) {
    console.error(`prerelease-proof: ${problem}`);
  }
  if (problems.length === 0) {
    console.log(
      `prerelease-proof: packages/${PROOF_FOLDER} packs as a pre-release with its version and the property, its release VSIX passes publish.yml's check, and ${PUBLISHER} uploads the pre-release as it is`,
    );
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
