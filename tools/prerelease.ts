/**
 * @fileoverview prerelease: the version, the guards and the plan of the pre-releases that
 * `.github/workflows/prerelease.yml` publishes from a green main (ADR-0017).
 *
 * A pre-release takes an odd minor: the smallest above both the minor of the package's newest release tag
 * (`<folder>-v<x.y.z>`) and the minor of its manifest. Its patch is the UTC date and hour at the plan's start, so
 * `0.3.2026120306`. The plan builds only the commit the run pinned, main's head at its start, and only when that
 * commit's own push run of ci.yml ended with `ci-gate` success. It skips a package whose newest pre-release came from
 * that commit, or that already has one from the same UTC day; a dispatch with `replace` and a reason lifts the second
 * rule only. It refuses a version whose minor is even, whose patch is no date and hour, or that is not above Open VSX's
 * newest version of the package. The earlier pre-releases are read from prerelease.yml's earlier runs, with no state
 * file: each publish job is named `publish <folder> <version> from <sha>`, and one that succeeded published that version
 * from that commit.
 *
 *     node tools/prerelease.ts plan   the plan job: prints `packages=` and `refused=` (JSON) for the step's outputs,
 *                                     and the plan to stderr and the step's summary
 *     node tools/prerelease.ts pack   the build job: packs each planned package into dist/prerelease/ in pre-release
 *                                     mode, checks its manifest, and prints `hashes=` (JSON, sha256 by folder)
 *
 * The plan reads `GITHUB_REPOSITORY`, `GITHUB_RUN_ID`, `GH_TOKEN`, `PRERELEASE_SHA` (the pinned commit),
 * `PRERELEASE_REPLACE` and `PRERELEASE_REASON`; the pack reads `PRERELEASE_SHA` and `PRERELEASE_PACKAGES` (the plan's
 * `packages`).
 */

import {spawnSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  packageExtensions,
  PRERELEASE_OUTPUT,
  type VsceRunner,
} from './package-extensions.ts';
import {
  preReleaseProblems,
  sha256Of,
  vsixChannelFacts,
} from './prerelease-vsix.ts';
import {NEXT_RELEASE_HEADING} from './release-tag.ts';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/** A plain `major.minor.patch` version, by its three numbers. */
interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** A release tag of one package: its version, and the commit it names. */
export interface ReleaseTag {
  version: string;
  commit: string;
}

/** A package the plan builds: its folder, its extension's name and the version it publishes, and its newest release. */
export interface Planned {
  folder: string;
  name: string;
  version: string;
  release?: ReleaseTag;
}

/** An earlier pre-release, as an earlier run's successful publish job names it. */
export interface Publish {
  folder: string;
  version: string;
  commit: string;
}

/** The plan of one run: the packages it builds, the lines that say why others aren't, and the refusals. */
export interface Plan {
  packages: Planned[];
  notes: string[];
  refused: string[];
}

/** What the plan reads beyond the repository's own files. */
export interface PlanReaders {
  /** The parsed JSON of a GET of GitHub's REST API at `resource` (a path and a query). */
  github(resource: string): Promise<unknown>;
  /** Every version Open VSX holds of the extension `namespace.name`. */
  openVsxVersions(namespace: string, name: string): Promise<string[]>;
  /** The output of `git ls-remote --tags` for the release tags. */
  releaseTags(): string;
}

/** The run the plan belongs to. */
export interface PlanContext {
  repository: string;
  runId: string;
  commit: string;
  start: Date;
  replace: boolean;
  reason: string;
}

/** The workflow whose earlier runs hold the earlier pre-releases, and how many of its runs the plan reads at most. */
const WORKFLOW = 'prerelease.yml';
const RUNS_READ = 50;

/** The job of ci.yml whose success on the pinned commit's push run lets the plan build it. */
const GATE_JOB = 'ci-gate';

/** The name prerelease.yml gives each publish job: `publish <folder> <version> from <sha>`. */
const PUBLISH_JOB = /^publish (\S+) (\d+\.\d+\.\d+) from ([0-9a-f]{40})$/;

/** The package folders a release, and so a pre-release, may publish (tools/release-tag.ts reads the same file). */
const RELEASES_FILE = 'tools/release-packages.json';

/** How many versions one page of Open VSX's version list asks for. */
const VERSIONS_PAGE = 100;

/** The version `text` as its three numbers, or undefined when it isn't a plain `major.minor.patch`. */
export function parseVersion(text: string): Version | undefined {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  return parts === null
    ? undefined
    : {
        major: Number(parts[1]),
        minor: Number(parts[2]),
        patch: Number(parts[3]),
      };
}

/** Negative, zero or positive as `left` is below, equal to or above `right`. */
export function compareVersions(left: Version, right: Version): number {
  return (
    left.major - right.major ||
    left.minor - right.minor ||
    left.patch - right.patch
  );
}

/** The UTC date and hour of `start` as a patch number's digits: `YYYYMMDDHH`. */
export function datePatch(start: Date): string {
  return start.toISOString().slice(0, 13).replace(/[-T]/g, '');
}

/** Whether `patch` is a UTC date and hour, `YYYYMMDDHH`, of a day that exists. */
export function isDatePatch(patch: string): boolean {
  const parts = /^(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(patch);
  if (parts === null) {
    return false;
  }
  const [year, month, dayOfMonth, hour] = parts.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, dayOfMonth, hour));
  return (
    hour < 24 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === dayOfMonth
  );
}

/**
 * The pre-release version of a package whose manifest holds `manifestVersion` and whose release tags hold
 * `releaseVersions`, at `start`: the manifest's major, the smallest odd minor above both the newest release's minor and
 * the manifest's, and the date and hour. Throws for a version that isn't `major.minor.patch`, or a release whose major
 * is above the manifest's.
 */
export function prereleaseVersion(
  manifestVersion: string,
  releaseVersions: readonly string[],
  start: Date,
): string {
  const manifest = parseVersion(manifestVersion);
  if (manifest === undefined) {
    throw new Error(
      `the manifest's version ${manifestVersion} is not major.minor.patch`,
    );
  }
  let floor = manifest.minor;
  for (const text of releaseVersions) {
    const release = parseVersion(text);
    if (release === undefined) {
      throw new Error(`the release version ${text} is not major.minor.patch`);
    }
    if (release.major > manifest.major) {
      throw new Error(
        `the release ${text} has a higher major than the manifest's ${manifestVersion}`,
      );
    }
    if (release.major === manifest.major) {
      floor = Math.max(floor, release.minor);
    }
  }
  const minor = floor % 2 === 0 ? floor + 1 : floor + 2;
  return `${String(manifest.major)}.${String(minor)}.${datePatch(start)}`;
}

/** What is wrong with the pre-release version `version` beside the versions Open VSX holds, `published`; none if it's fine. */
export function versionProblems(
  version: string,
  published: readonly string[],
): string[] {
  const parsed = parseVersion(version);
  if (parsed === undefined) {
    return [`${version} is not major.minor.patch`];
  }
  const problems: string[] = [];
  if (parsed.minor % 2 === 0) {
    problems.push(`${version} has an even minor, which only releases take`);
  }
  const patch = version.split('.')[2] ?? '';
  if (!isDatePatch(patch)) {
    problems.push(
      `${version}'s patch ${patch} is not a UTC date and hour (YYYYMMDDHH)`,
    );
  }
  for (const text of published) {
    const other = parseVersion(text);
    if (other === undefined) {
      problems.push(
        `Open VSX holds ${text}, which is not major.minor.patch, so ${version} can't be placed above it`,
      );
    } else if (compareVersions(parsed, other) <= 0) {
      problems.push(`${version} is not above ${text}, which Open VSX holds`);
    }
  }
  return problems;
}

/** The release tags of `folder` in the `git ls-remote --tags` output `listing`, with the commits they name. */
export function releaseTagsOf(listing: string, folder: string): ReleaseTag[] {
  const named = new Map<string, string>();
  const peeled = new Map<string, string>();
  for (const line of listing.split('\n')) {
    const [commit, reference] = line.split('\t');
    const parts = /^refs\/tags\/(.+?)(\^\{\})?$/.exec(reference ?? '');
    if (commit === undefined || parts === null) {
      continue;
    }
    (parts[2] === undefined ? named : peeled).set(String(parts[1]), commit);
  }
  const shape = new RegExp(
    `^${folder.replace(/[^\w]/g, '\\$&')}-v(\\d+\\.\\d+\\.\\d+)$`,
  );
  return [...named]
    .map(([tagName, commit]) => ({
      tagName,
      commit,
      parts: shape.exec(tagName),
    }))
    .filter(entry => entry.parts !== null)
    .map(entry => ({
      version: String(entry.parts?.[1]),
      commit: peeled.get(entry.tagName) ?? entry.commit,
    }));
}

/** The newest of the release tags `tags`, or undefined when there are none. */
export function newestRelease(
  tags: readonly ReleaseTag[],
): ReleaseTag | undefined {
  let newest: ReleaseTag | undefined;
  for (const candidate of tags) {
    const version = parseVersion(candidate.version);
    const best =
      newest === undefined ? undefined : parseVersion(newest.version);
    if (
      version !== undefined &&
      (best === undefined || compareVersions(version, best) > 0)
    ) {
      newest = candidate;
    }
  }
  return newest;
}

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

/** The records of a GitHub list answer `answer` under `field`, or a thrown error when it holds none. */
function listOf<T>(answer: unknown, field: string): T[] {
  const records = (answer as Record<string, unknown> | null)?.[field];
  if (!Array.isArray(records)) {
    throw new Error(`GitHub's answer holds no ${field}`);
  }
  return records as T[];
}

/** A workflow run, by the fields the plan reads. */
interface Run {
  id: number;
  status: string;
}

/** A job of a run, by the fields the plan reads. */
interface Job {
  name: string;
  conclusion: string | null;
}

/** Every job of the latest attempt of the run `runId` in `repository`, page by page. */
async function jobsOf(
  readers: PlanReaders,
  repository: string,
  runId: number,
): Promise<Job[]> {
  const jobs: Job[] = [];
  for (let page = 1; ; page += 1) {
    const answer = await readers.github(
      `/repos/${repository}/actions/runs/${String(runId)}/jobs?filter=latest&per_page=100&page=${String(page)}`,
    );
    const pageJobs = listOf<Job>(answer, 'jobs');
    jobs.push(...pageJobs);
    const total = Number((answer as {total_count?: unknown}).total_count);
    if (pageJobs.length === 0 || !(jobs.length < total)) {
      return jobs;
    }
  }
}

/** Why the commit `commit` may not be built, by its own push run of ci.yml; none when its `ci-gate` succeeded. */
export async function gateProblem(
  readers: PlanReaders,
  repository: string,
  commit: string,
): Promise<string | undefined> {
  const runs = listOf<Run>(
    await readers.github(
      `/repos/${repository}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${commit}&per_page=10`,
    ),
    'workflow_runs',
  );
  const sha7 = commit.slice(0, 7);
  const [pushRun] = runs;
  if (pushRun === undefined) {
    return `main's head ${sha7} has no push run of ci.yml`;
  }
  if (pushRun.status !== 'completed') {
    return `main's head ${sha7}'s push run ${String(pushRun.id)} hasn't finished`;
  }
  const gate = (await jobsOf(readers, repository, pushRun.id)).find(
    eachJob => eachJob.name === GATE_JOB,
  );
  return gate?.conclusion === 'success'
    ? undefined
    : `main's head ${sha7}'s push run ${String(pushRun.id)} has ${GATE_JOB} ${gate?.conclusion ?? 'missing'}, not success`;
}

/**
 * The newest pre-release of each package that prerelease.yml's earlier runs published, read newest run first until each
 * of `folders` has one or the runs run out; the run `runId` itself is left out.
 */
export async function earlierPublishes(
  readers: PlanReaders,
  repository: string,
  runId: string,
  folders: readonly string[],
): Promise<Map<string, Publish>> {
  const runs = listOf<Run>(
    await readers.github(
      `/repos/${repository}/actions/workflows/${WORKFLOW}/runs?branch=main&per_page=${String(RUNS_READ)}`,
    ),
    'workflow_runs',
  );
  const newest = new Map<string, Publish>();
  for (const workflowRun of runs) {
    if (
      String(workflowRun.id) === runId ||
      folders.every(folder => newest.has(folder))
    ) {
      continue;
    }
    for (const publishJob of await jobsOf(
      readers,
      repository,
      workflowRun.id,
    )) {
      const parts = PUBLISH_JOB.exec(publishJob.name);
      const folder = String(parts?.[1]);
      if (
        parts !== null &&
        publishJob.conclusion === 'success' &&
        !newest.has(folder)
      ) {
        newest.set(folder, {
          folder,
          version: String(parts[2]),
          commit: String(parts[3]),
        });
      }
    }
  }
  return newest;
}

/** The fields of a package's manifest that the plan reads. */
interface Manifest {
  name?: string;
  publisher?: string;
  version?: string;
}

/** Plans one package: what it builds, or why it doesn't; a refusal is a string array. */
async function planPackage(
  root: string,
  folder: string,
  context: PlanContext,
  readers: PlanReaders,
  earlier: Publish | undefined,
  tags: readonly ReleaseTag[],
): Promise<Planned | string | string[]> {
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'packages', folder, 'package.json'), 'utf8'),
  ) as Manifest;
  const name = String(manifest.name);
  let version: string;
  try {
    version = prereleaseVersion(
      String(manifest.version),
      tags.map(releaseTag => releaseTag.version),
      context.start,
    );
  } catch (error) {
    return [`${folder}: ${messageOf(error)}`];
  }
  if (earlier?.commit === context.commit) {
    return `${folder}: skipped, its newest pre-release ${earlier.version} came from this commit`;
  }
  const today = datePatch(context.start).slice(0, 8);
  if (
    earlier !== undefined &&
    earlier.version.split('.')[2]?.startsWith(today) === true &&
    !context.replace
  ) {
    return `${folder}: skipped, ${earlier.version} is today's pre-release already`;
  }
  let published: string[];
  try {
    published = await readers.openVsxVersions(String(manifest.publisher), name);
  } catch (error) {
    return [
      `${folder}: Open VSX's versions of ${String(manifest.publisher)}.${name} can't be read: ${messageOf(error)}`,
    ];
  }
  const problems = versionProblems(version, published);
  if (problems.length > 0) {
    return problems.map(problem => `${folder}: ${problem}`);
  }
  const release = newestRelease(tags);
  return {
    folder,
    name,
    version,
    ...(release === undefined ? {} : {release}),
  };
}

/** The plan of the run `context` for the repository at `root`: what it builds, why not, and what it refuses. */
export async function planOf(
  root: string,
  context: PlanContext,
  readers: PlanReaders,
): Promise<Plan> {
  const plan: Plan = {packages: [], notes: [], refused: []};
  if (context.replace && context.reason.trim() === '') {
    plan.refused.push('a replacement needs a reason');
    return plan;
  }
  if (context.replace) {
    plan.notes.push(`a replacement: ${context.reason.trim()}`);
  }
  const gate = await gateProblem(readers, context.repository, context.commit);
  if (gate !== undefined) {
    plan.notes.push(`no pre-release: ${gate}`);
    return plan;
  }
  const folders = JSON.parse(
    readFileSync(path.join(root, RELEASES_FILE), 'utf8'),
  ) as string[];
  const earlier = await earlierPublishes(
    readers,
    context.repository,
    context.runId,
    folders,
  );
  const listing = readers.releaseTags();
  for (const folder of folders) {
    const outcome = await planPackage(
      root,
      folder,
      context,
      readers,
      earlier.get(folder),
      releaseTagsOf(listing, folder),
    );
    if (typeof outcome === 'string') {
      plan.notes.push(outcome);
    } else if (Array.isArray(outcome)) {
      plan.refused.push(...outcome);
    } else {
      plan.packages.push(outcome);
      plan.notes.push(
        `${folder}: ${outcome.version} from ${context.commit.slice(0, 7)}`,
      );
    }
  }
  return plan;
}

/** A GitHub reader for the API at `apiUrl` with the token `token`. */
export function githubReader(
  apiUrl: string,
  token: string,
): PlanReaders['github'] {
  return async resource => {
    const response = await fetch(`${apiUrl}${resource}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!response.ok) {
      throw new Error(
        `GitHub answered ${String(response.status)} to ${resource}`,
      );
    }
    return response.json();
  };
}

/** An Open VSX reader for the registry at `registryUrl`: every version of an extension, page by page. */
export function openVsxReader(
  registryUrl: string,
): PlanReaders['openVsxVersions'] {
  return async (namespace, name) => {
    const versions: string[] = [];
    for (let offset = 0; ; offset += VERSIONS_PAGE) {
      const resource = `/api/${namespace}/${name}/versions?size=${String(VERSIONS_PAGE)}&offset=${String(offset)}`;
      const response = await fetch(`${registryUrl}${resource}`);
      if (!response.ok) {
        throw new Error(
          `Open VSX answered ${String(response.status)} to ${resource}`,
        );
      }
      const answer = (await response.json()) as {
        totalSize?: unknown;
        versions?: unknown;
      };
      const page = Object.keys(answer.versions ?? {});
      versions.push(...page);
      if (page.length === 0 || !(versions.length < Number(answer.totalSize))) {
        return versions;
      }
    }
  };
}

/** The release tags of the repository at `root`'s `origin`, as `git ls-remote --tags` lists them. */
function lsRemoteTags(root: string): string {
  const listed = spawnSync(
    'git',
    ['ls-remote', '--tags', 'origin', 'refs/tags/remote-*'],
    {cwd: root, encoding: 'utf8'},
  );
  if (listed.status !== 0) {
    throw new Error(`git ls-remote --tags failed: ${listed.stderr.trim()}`);
  }
  return listed.stdout;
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

/**
 * The readers a plan uses on a runner: GitHub's API with the token `GH_TOKEN` and Open VSX's, each at its public URL
 * unless `GITHUB_API_URL` or `OPEN_VSX_URL` names another, and the release tags of the origin of the repository at
 * `root`.
 */
export function defaultReaders(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
): PlanReaders {
  return {
    github: githubReader(
      environment.GITHUB_API_URL ?? 'https://api.github.com',
      String(environment.GH_TOKEN),
    ),
    openVsxVersions: openVsxReader(
      environment.OPEN_VSX_URL ?? 'https://open-vsx.org',
    ),
    releaseTags: () => lsRemoteTags(root),
  };
}

/** The streams and files a command writes to: its outputs, its log, and the step's summary file if any. */
export interface CommandOut {
  output(line: string): void;
  note(line: string): void;
  summary?: string;
}

/** Writes `line` to the log and, when there is one, to the step's summary. */
function report(streams: CommandOut, line: string): void {
  streams.note(line);
  if (streams.summary !== undefined) {
    appendFileSync(streams.summary, `- ${line}\n`);
  }
}

/**
 * Runs the command `command` (`plan` or `pack`) for the repository at `root` with the environment `environment`, and
 * gives its exit code.
 */
export async function runCommand(
  command: string | undefined,
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  streams: CommandOut,
  readers?: PlanReaders,
): Promise<number> {
  const commit = environment.PRERELEASE_SHA ?? '';
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    report(
      streams,
      `PRERELEASE_SHA is ${commit === '' ? 'unset' : commit}, not a full commit sha`,
    );
    return 1;
  }
  try {
    if (command === 'plan') {
      const plan = await planOf(
        root,
        {
          repository: String(environment.GITHUB_REPOSITORY),
          runId: String(environment.GITHUB_RUN_ID),
          commit,
          start: new Date(),
          replace: environment.PRERELEASE_REPLACE === 'true',
          reason: environment.PRERELEASE_REASON ?? '',
        },
        readers ?? defaultReaders(root, environment),
      );
      for (const line of [
        ...plan.notes,
        ...plan.refused.map(problem => `refused: ${problem}`),
      ]) {
        report(streams, line);
      }
      streams.output(`packages=${JSON.stringify(plan.packages)}`);
      streams.output(`refused=${JSON.stringify(plan.refused)}`);
      return 0;
    }
    if (command === 'pack') {
      const packages = JSON.parse(
        environment.PRERELEASE_PACKAGES ?? '[]',
      ) as Planned[];
      const hashes = packPlanned(root, commit, packages);
      for (const [folder, hash] of Object.entries(hashes)) {
        report(streams, `${folder}: sha256 ${hash}`);
      }
      streams.output(`hashes=${JSON.stringify(hashes)}`);
      return 0;
    }
  } catch (error) {
    report(streams, messageOf(error));
    return 1;
  }
  report(streams, `usage: prerelease.ts plan | pack (not ${String(command)})`);
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await runCommand(
    process.argv[2],
    REPOSITORY_ROOT,
    process.env,
    {
      output: line => {
        console.log(line);
      },
      note: line => {
        console.error(`prerelease: ${line}`);
      },
      ...(process.env.GITHUB_STEP_SUMMARY === undefined
        ? {}
        : {summary: process.env.GITHUB_STEP_SUMMARY}),
    },
  );
}
