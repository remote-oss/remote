/**
 * @fileoverview tag-scope: what a release tag's ci run runs (#3442). A tag runs the VSCodium
 * parts with a launch in its package's own launch groups, and the host-variants and real-server jobs only where its
 * package can exercise them; the pack, and a package the map doesn't name, run every part and both jobs. The genuine
 * job runs for every tag, as before. Before the go, the tag's commit was proved in full, every part on its first
 * attempt (the train's gate, or the release branch's push run), so the tag's run proves its package's own launches
 * again in the release's run. A tag's parts don't depend on its CHANGELOG: a main whose CHANGELOGs still hold a
 * `## Next release` section has its parts too, and the checks job's release-tag step refuses such a tag's run.
 *
 *   node tools/tag-scope.ts --matrix <tag>   prints the tag's parts as the VSCodium job's matrix takes them, and on
 *                                            stderr its package, groups and parts; fails for a tag that names no
 *                                            releasable package at its manifest's version, and for a scoped package
 *                                            whose groups make no part
 *   node tools/tag-scope.ts --jobs <tag>     prints `host-variants=` and `real-server=` for the step's outputs
 */

import {readFileSync} from 'node:fs';
import {
  type Launch,
  type LaunchGroup,
  launchesOf,
  launchGroupOf,
} from './acceptance-launches.ts';
import {
  type Part,
  type PartsTable,
  PARTS_TABLE,
  partsOfTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {taggedPackageOf} from './release-tag.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** What a tag of one package runs: the launch groups of its parts (or every part), and the two tag-only jobs. */
export interface TagScope {
  groups: readonly LaunchGroup[] | 'all';
  hostVariants: boolean;
  realServer: boolean;
}

/** Every part and both jobs: the pack's scope, and that of a package the map doesn't name, so none gets less by omission. */
export const UNSCOPED: TagScope = {
  groups: 'all',
  hostVariants: true,
  realServer: true,
};

/**
 * The scope of each releasable package, by folder. The host-variants and real-server jobs test Remote - SSH's own
 * connection and its server's install on a host, so of the scoped packages only Remote - SSH runs them; the others'
 * launches don't connect over SSH that way, whatever libraries they share. The pack, and a package the map doesn't
 * name, run both with every part (#3442).
 */
export const TAG_SCOPES: ReadonlyMap<string, TagScope> = new Map([
  [
    'remote-ssh',
    {groups: ['ssh', 'hosts'], hostVariants: true, realServer: true},
  ],
  [
    'remote-ssh-edit',
    {groups: ['ssh', 'hosts'], hostVariants: false, realServer: false},
  ],
  [
    'remote-explorer',
    {groups: ['explorer'], hostVariants: false, realServer: false},
  ],
  [
    'remote-containers',
    {groups: ['containers'], hostVariants: false, realServer: false},
  ],
  ['remote-extensionpack', UNSCOPED],
]);

/** The scope of the package in `folder`: its entry in the map, or every part and both jobs. */
export function tagScopeOf(folder: string): TagScope {
  return TAG_SCOPES.get(folder) ?? UNSCOPED;
}

/**
 * The parts of `parts`, in their order, with a launch in the scope's groups (every part when it has none), or why
 * there are none: a scoped tag whose groups make no part would otherwise pass with no acceptance behind it.
 */
export function partsOfScope(
  parts: readonly Part[],
  launches: readonly Launch[],
  scope: TagScope,
): Part[] | string {
  const {groups} = scope;
  if (groups === 'all') {
    return [...parts];
  }
  const groupOfLabel = new Map(
    launches.map(launch => [launch.label, launchGroupOf(launch)]),
  );
  const kept = parts.filter(part =>
    part.launches.split(',').some(entry => {
      const label = entry.split(':')[0] ?? '';
      const group = groupOfLabel.get(label);
      if (group === undefined) {
        throw new Error(`the part ${part.name} names no launch ${label}`);
      }
      return groups.includes(group);
    }),
  );
  return kept.length === 0
    ? `the launch groups ${groups.join(', ')} make no part`
    : kept;
}

/** A tag's parts and the lines that say why, or why the tag can't run: it names no releasable package at its version, or its scope is empty. */
export function matrixOfTag(
  root: string,
  releaseTag: string,
): {parts: Part[]; lines: string[]} | string {
  const tagged = taggedPackageOf(root, releaseTag);
  if (typeof tagged === 'string') {
    return tagged;
  }
  const scope = tagScopeOf(tagged.folder);
  const launches = launchesOf(root);
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  const parts = partsOfScope(
    partsOfTable(launches, table, suiteFilesIn(root)),
    launches,
    scope,
  );
  if (typeof parts === 'string') {
    return `${releaseTag}: ${parts}`;
  }
  const groups =
    scope.groups === 'all' ? 'every part' : scope.groups.join(', ');
  return {
    parts,
    lines: [
      `${releaseTag}: packages/${tagged.folder} runs ${groups}: ${String(parts.length)} parts (#3442)`,
      ...parts.map(part => `- ${part.name}`),
    ],
  };
}

/** The step's outputs for a tag's two tag-only jobs, or why the tag can't run. */
export function jobsOfTag(root: string, releaseTag: string): string[] | string {
  const tagged = taggedPackageOf(root, releaseTag);
  if (typeof tagged === 'string') {
    return tagged;
  }
  const scope = tagScopeOf(tagged.folder);
  return [
    `host-variants=${String(scope.hostVariants)}`,
    `real-server=${String(scope.realServer)}`,
  ];
}

if (isMainModule(import.meta.url)) {
  const [mode, releaseTag] = process.argv.slice(2);
  const result =
    process.argv.length !== 4 || releaseTag === undefined
      ? undefined
      : mode === '--matrix'
        ? matrixOfTag(REPOSITORY_ROOT, releaseTag)
        : mode === '--jobs'
          ? jobsOfTag(REPOSITORY_ROOT, releaseTag)
          : undefined;
  if (result === undefined) {
    console.error('usage: node tools/tag-scope.ts --matrix | --jobs <tag>');
    process.exitCode = 2;
  } else if (typeof result === 'string') {
    console.error(`tag-scope: ${result}`);
    process.exitCode = 1;
  } else if (Array.isArray(result)) {
    console.log(result.join('\n'));
  } else {
    console.error(result.lines.join('\n'));
    console.log(JSON.stringify(result.parts));
  }
}
