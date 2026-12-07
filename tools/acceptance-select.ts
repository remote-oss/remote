/**
 * @fileoverview acceptance-select: the launches of the VSCodium run that a change can reach. The labels come from the
 * files the change touches and from each launch's own fields; nothing names a label by hand.
 */

import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import * as launchTable from './acceptance-launches.ts';
import {type Launch, launchesOf} from './acceptance-launches.ts';
import {
  heldTogether,
  PARTS_TABLE,
  type Part,
  partsOfTable,
  type PartsTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {
  LAUNCH_TABLE,
  labelsChangedSince,
  measuredPaths,
  NO_LAUNCH,
  type SourceGraph,
  sourceGraph,
  sourcesNaming,
  testReach,
  withDeletedAsImporters,
  SUITE_TEST,
  withHelpersAsTests,
} from './acceptance-reach.ts';
import {chosenLaunches} from './acceptance.ts';
import {isInside, isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** What the selection gives: the labels in the run's order, and per label the changed path that selected it. */
export interface Selection {
  labels: string[];
  reasons: string[];
}

/**
 * The labels of the launches one changed path can reach, or undefined when it reaches every launch. `measured` holds
 * the reach of paths measured beforehand (the launch table's changed entries and the packages' paths,
 * acceptance-reach.ts); a package's path that is not measured reaches every launch.
 */
function reachedBy(
  changed: string,
  launches: readonly Launch[],
  measured: ReadonlyMap<string, readonly string[]>,
): readonly string[] | undefined {
  const known = measured.get(changed);
  if (known !== undefined) {
    return known;
  }
  if (NO_LAUNCH.some(pattern => pattern.test(changed))) {
    return [];
  }
  // only a suite's own tests map to it: other files in a suite folder can be the harness several suites import
  // (tests/acceptance/windows/renderer.ts), so they reach every launch
  const suiteTest = /^tests\/acceptance\/([^/]+)\/(.*\.test\.ts)$/.exec(
    changed,
  );
  const bySuite = launches.filter(launch => launch.suite === suiteTest?.[1]);
  if (suiteTest === null || bySuite.length === 0) {
    return undefined;
  }
  // a suite run in parts by its files (containers-a and containers-b): a test reaches the parts that list it, and
  // every part when none does
  const testFile = path.basename(String(suiteTest[2]));
  const byFile = bySuite.filter(
    launch =>
      launch.kind !== 'plain' ||
      launch.files === undefined ||
      launch.files.includes(testFile),
  );
  return (byFile.length > 0 ? byFile : bySuite).map(launch => launch.label);
}

/**
 * The launches a change can reach, in the run's order: the union over its changed paths. A path the table does not
 * name reaches every launch, unless `measured` gives its reach; documentation and unit tests reach none.
 */
export function selectLaunches(
  changed: readonly string[],
  launches: readonly Launch[],
  measured: ReadonlyMap<string, readonly string[]> = new Map(),
): Selection {
  const reasons = new Map<string, string>();
  for (const file of changed) {
    for (const label of reachedBy(file, launches, measured) ??
      launches.map(launch => launch.label)) {
      if (!reasons.has(label)) {
        reasons.set(label, file);
      }
    }
  }
  const labels = launches
    .map(launch => launch.label)
    .filter(label => reasons.has(label));
  return {
    labels,
    reasons: labels.map(label => `${label}: ${String(reasons.get(label))}`),
  };
}

/** The value of the dispatch's `launches` input for a selection: `all`, `none`, or the labels joined by commas. */
export function launchesInput(
  selection: Selection,
  launches: readonly Launch[],
): string {
  if (selection.labels.length === 0) {
    return 'none';
  }
  return selection.labels.length === launches.length
    ? 'all'
    : selection.labels.join(',');
}

/**
 * The walk and the runner: a change to one of them runs every launch in a harness change's run (#3874, comment
 * 7496190756), since it decides what the graph and the bundles hold.
 */
export const WALK_AND_RUNNER: readonly string[] = [
  'tools/acceptance-reach.ts',
  'tools/acceptance-select.ts',
  'tools/acceptance.ts',
  'tools/acceptance-run.ts',
  'tests/acceptance/windows/harness.ts',
  'tests/acceptance/windows/renderer.ts',
];

/**
 * The release tooling, which keeps a run of every launch: the release lines of `.github/CODEOWNERS` under `tools/` (the
 * publisher, the pre-release tools, the packer, the publication check, the helper the publishing jobs load and the
 * sample forks' sync), then the release and tag tools.
 */
export const RELEASE_TOOLING: readonly RegExp[] = [
  /^tools\/publish\//,
  /^tools\/prerelease[^/]*\.ts$/,
  /^tools\/package-extensions\.ts$/,
  /^tools\/check-workflow-tokens\.ts$/,
  /^tools\/repository\.ts$/,
  /^tools\/sample-forks\//,
  /^tools\/publish-proof\.ts$/,
  /^tools\/release-[^/]+$/,
  /^tools\/tag-scope\.ts$/,
];

/** What one changed path reaches in a harness change's run: its labels (undefined: every launch) and reason. */
export interface HarnessReachOfFile {
  file: string;
  labels: readonly string[] | undefined;
  reason: string;
}

/** The reach of a harness file by the import graph, or every launch with the reason the graph can't narrow it. */
function harnessFileReach(
  file: string,
  launches: readonly Launch[],
  graph: SourceGraph | undefined,
  naming: (name: string) => string[],
): Omit<HarnessReachOfFile, 'file'> {
  if (graph === undefined) {
    return {labels: undefined, reason: "the workspace's graph can't be read"};
  }
  const base = path.posix.basename(file);
  const namers = [
    ...new Set([
      ...naming(base),
      ...naming(base.replace(/\.(ts|mts|cts|js|mjs|cjs)$/, '')),
    ]),
  ].sort();
  if (namers.length > 0) {
    return {
      labels: undefined,
      reason: `named as a string by ${namers.join(', ')}`,
    };
  }
  const reach = testReach(graph, file, launches);
  return reach === undefined
    ? {
        labels: undefined,
        reason:
          'unplaced: an importer outside tests/acceptance, no importer, or the acceptance package imported by its name',
      }
    : {
        labels: launches
          .map(launch => launch.label)
          .filter(label => reach.includes(label)),
        reason: 'the import graph',
      };
}

/**
 * The reach of each changed path in a harness change's run (#3874, comment 7496190756): every launch for a change to
 * the walk or the runner, a workflow or release tooling; for a source of the acceptance tests that is not a test and
 * that the selector sends to every launch, its reach by the import graph (testReach), unless the graph can't place it
 * or a source names it as a string; for any other path, the selector's own reach.
 */
export function harnessReach(
  changed: readonly string[],
  launches: readonly Launch[],
  measured: ReadonlyMap<string, readonly string[]>,
  graph: SourceGraph | undefined,
  naming: (name: string) => string[],
): HarnessReachOfFile[] {
  return changed.map(file => {
    if (WALK_AND_RUNNER.includes(file)) {
      return {file, labels: undefined, reason: 'the walk or the runner'};
    }
    if (file.startsWith('.github/')) {
      return {file, labels: undefined, reason: 'a workflow'};
    }
    if (RELEASE_TOOLING.some(pattern => pattern.test(file))) {
      return {file, labels: undefined, reason: 'release tooling'};
    }
    const selected = reachedBy(file, launches, measured);
    if (selected !== undefined) {
      return {file, labels: selected, reason: "the selector's plan"};
    }
    if (!isInside('tests/acceptance', file) || file.endsWith('.test.ts')) {
      return {
        file,
        labels: undefined,
        reason: 'the selector sends it to every launch',
      };
    }
    return {file, ...harnessFileReach(file, launches, graph, naming)};
  });
}

/**
 * The lines a harness change's run quotes: per changed path, its reach and reason, then the dispatch's `launches=` input
 * for the union, in the run's order.
 */
export function harnessReachLines(
  reaches: readonly HarnessReachOfFile[],
  launches: readonly Launch[],
): string[] {
  const every = reaches.some(reach => reach.labels === undefined);
  const reached = new Set(reaches.flatMap(reach => reach.labels ?? []));
  const labels = launches
    .map(launch => launch.label)
    .filter(label => every || reached.has(label));
  return [
    ...reaches.map(
      reach =>
        `${reach.file}: ${
          reach.labels === undefined
            ? 'every launch'
            : reach.labels.length === 0
              ? 'no launch'
              : reach.labels.join(',')
        } (${reach.reason})`,
    ),
    `launches=${launchesInput({labels, reasons: []}, launches)}`,
  ];
}

/** What a pull request's acceptance run does for its change: its parts, each a job of its own, run side by side. */
export interface PullRequestPlan {
  /** The parts; none when it runs nothing. */
  parts: Part[];
}

/**
 * The time limit of a part that runs some files of one launch: the longest file measured (49 minutes, containers-volume's
 * explore-volume.test.ts at 847c1d9d) and its launch's setup, on the slower of the two runners.
 */
export const FILE_PART_MINUTES = 120;

/** The most file parts a test-only change runs one file each; past it, each launch's files run as one part. */
export const FILE_PARTS = 20;

/**
 * The part a narrowed pull request runs beside its file parts, so a narrow selection still starts the editor: an
 * activation (`local`), a plain connect (`remote`) and a Reopen Folder Locally (`c101-reopen-locally`), about three
 * minutes of rows.
 */
export const SMOKE_PART: Part = {
  name: 'smoke',
  launches: 'local,remote,containers-shutdown:reopen-locally-lines.test.ts',
  minutes: 60,
};

/**
 * The parts of a test-only change: each changed test file of a plain launch's suite runs alone in every launch that runs
 * it, then the smoke part, which a change that only removes test files runs alone. Undefined when the change is not
 * test-only, when a test file belongs to a launch run in the editor, or when no launch runs it: its launches' parts run
 * then. Documentation and unit tests alone run nothing.
 */
export function narrowedParts(
  changed: readonly string[],
  launches: readonly Launch[],
  exists: (file: string) => boolean,
): Part[] | undefined {
  const byLaunch = new Map<string, string[]>();
  let touchesTests = false;
  for (const file of changed) {
    if (NO_LAUNCH.some(pattern => pattern.test(file))) {
      continue;
    }
    const suiteTest = SUITE_TEST.exec(file);
    const ofSuite = launches.filter(launch => launch.suite === suiteTest?.[1]);
    if (
      suiteTest === null ||
      ofSuite.length === 0 ||
      ofSuite.some(launch => launch.kind !== 'plain')
    ) {
      return undefined;
    }
    touchesTests = true;
    if (!exists(file)) {
      continue;
    }
    const testFile = String(suiteTest[2]);
    const running = ofSuite.filter(
      launch =>
        launch.kind === 'plain' &&
        (launch.files === undefined || launch.files.includes(testFile)),
    );
    if (running.length === 0) {
      return undefined;
    }
    for (const launch of running) {
      byLaunch.set(launch.label, [
        ...(byLaunch.get(launch.label) ?? []),
        testFile,
      ]);
    }
  }
  const entries = [...byLaunch].map(([label, files]) => ({label, files}));
  const count = entries.reduce((total, entry) => total + entry.files.length, 0);
  const parts = entries.flatMap(({label, files}) =>
    (count <= FILE_PARTS ? files.map(file => [file]) : [files]).map(group => {
      const launchesOfPart = `${label}:${group.join('+')}`;
      return {
        name: launchesOfPart,
        launches: launchesOfPart,
        minutes: FILE_PART_MINUTES,
      };
    }),
  );
  return touchesTests ? [...parts, SMOKE_PART] : [];
}

/** The parts of the run's table that make at least one launch of the selection, in the table's order. */
export function selectedParts(
  selection: Selection,
  launches: readonly Launch[],
  tableParts: readonly Part[],
): Part[] {
  const selected = new Set(selection.labels);
  return tableParts.filter(part => {
    const made = chosenLaunches(launches, part.launches.split(','));
    if (typeof made === 'string') {
      throw new Error(`the part ${part.name}: ${made}`);
    }
    return made.some(launch => selected.has(launch.label));
  });
}

/**
 * The plan of a pull request's acceptance run for its changed paths: the narrowed parts of a test-only change, unless
 * the full label asks for more; else every part of the table that makes a launch the change reaches, side by side. A
 * narrowed file of a launch that runs only with others (`held`) runs in the table's part of that launch instead, so it
 * keeps the launch before it.
 */
export function planOfChange(
  changed: readonly string[],
  launches: readonly Launch[],
  tableParts: readonly Part[],
  full: boolean,
  exists: (file: string) => boolean,
  measured: ReadonlyMap<string, readonly string[]> = new Map(),
  held: (launch: Launch) => boolean = () => false,
): PullRequestPlan {
  const narrowed = full ? undefined : narrowedParts(changed, launches, exists);
  if (narrowed === undefined) {
    return {
      parts: selectedParts(
        selectLaunches(changed, launches, measured),
        launches,
        tableParts,
      ),
    };
  }
  const heldLabels = launches
    .filter(launch => held(launch))
    .map(launch => launch.label);
  const kept = narrowed.filter(
    part => !heldLabels.includes(part.launches.split(':')[0] ?? ''),
  );
  const ofHeld = selectedParts(
    {
      labels: heldLabels.filter(label =>
        narrowed.some(part => part.launches.split(':')[0] === label),
      ),
      reasons: [],
    },
    launches,
    tableParts,
  );
  return {parts: [...ofHeld, ...kept]};
}

/**
 * The changed paths of `base`...`head` as the selection reads them, and the reach measured for the two tables and the
 * packages: each suite helper as the tests that stand for it, a changed launch table as the launches whose entries
 * differ, a changed parts table as the launches of the parts it makes otherwise, and a package's path as the launches
 * its package reaches (packageReach), read at the head. A path deleted since `base` stands for its importers there
 * (withDeletedAsImporters).
 */
export async function measuredChange(
  base: string,
  head: string,
  launches: readonly Launch[],
): Promise<{
  changed: string[];
  measured: Map<string, readonly string[]>;
}> {
  const changed = withHelpersAsTests(
    withDeletedAsImporters(changedFiles(base, head), base, REPOSITORY_ROOT),
    REPOSITORY_ROOT,
    new Set(launches.map(launch => launch.suite)),
  );
  const measured = measuredPaths(changed, base, launches, REPOSITORY_ROOT);
  const labels = changed.includes(LAUNCH_TABLE)
    ? await labelsChangedSince(base, launchTable, REPOSITORY_ROOT)
    : undefined;
  if (labels !== undefined) {
    measured.set(LAUNCH_TABLE, labels);
  }
  return {changed, measured};
}

/** The files a change touches: `git diff --name-only <base>...<head>`, from the merge base. */
function changedFiles(base: string, head: string): string[] {
  return execFileSync(
    'git',
    ['diff', '--no-renames', '--name-only', `${base}...${head}`],
    {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
  )
    .split('\n')
    .filter(line => line !== '');
}

/**
 * The plan of a pull request's acceptance run for `base`...`head` in this repository, as acceptance-launches.yml runs it:
 * the table's parts as `planOfChange` picks them. Each line of the selection's reasons goes to `report`.
 */
export async function repositoryPlan(
  base: string,
  head: string,
  full: boolean,
  report: (line: string) => void,
): Promise<PullRequestPlan> {
  const launches = launchesOf(REPOSITORY_ROOT);
  const {changed, measured} = await measuredChange(base, head, launches);
  for (const line of selectLaunches(changed, launches, measured).reasons) {
    report(`selected ${line}`);
  }
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  return planOfChange(
    changed,
    launches,
    partsOfTable(launches, table, suiteFilesIn(REPOSITORY_ROOT)),
    full,
    file => existsSync(path.join(REPOSITORY_ROOT, file)),
    measured,
    heldTogether(table),
  );
}

const SELECT_USAGE =
  'usage: node tools/acceptance-select.ts --base <sha> --head <sha> [--pull-request [--full] | --harness-reach]';

/**
 * What the program is asked for: the two commits, and whether it plans a pull request's run, with every part, or
 * prints a harness change's reach.
 */
export interface SelectRequest {
  base: string;
  head: string;
  forPullRequest: boolean;
  full: boolean;
  harness: boolean;
}

/** The request `commandArguments` make, or nothing when they are not the usage's. */
export function selectRequestOf(
  commandArguments: readonly string[],
): SelectRequest | undefined {
  const base = commandArguments[commandArguments.indexOf('--base') + 1];
  const head = commandArguments[commandArguments.indexOf('--head') + 1];
  const forPullRequest = commandArguments.includes('--pull-request');
  const full = commandArguments.includes('--full');
  const harness = commandArguments.includes('--harness-reach');
  const expected =
    4 + (forPullRequest ? 1 : 0) + (full ? 1 : 0) + (harness ? 1 : 0);
  if (
    commandArguments.length !== expected ||
    (full && !forPullRequest) ||
    (harness && forPullRequest) ||
    !commandArguments.includes('--base') ||
    !commandArguments.includes('--head') ||
    base === undefined ||
    head === undefined
  ) {
    return undefined;
  }
  return {base, head, forPullRequest, full, harness};
}

if (isMainModule(import.meta.url)) {
  const request = selectRequestOf(process.argv.slice(2));
  if (request === undefined) {
    console.error(SELECT_USAGE);
    process.exitCode = 2;
  } else if (request.forPullRequest) {
    console.log(
      JSON.stringify(
        await repositoryPlan(request.base, request.head, request.full, line => {
          console.error(line);
        }),
      ),
    );
  } else if (request.harness) {
    const launches = launchesOf(REPOSITORY_ROOT);
    const {changed, measured} = await measuredChange(
      request.base,
      request.head,
      launches,
    );
    for (const line of harnessReachLines(
      harnessReach(
        changed,
        launches,
        measured,
        sourceGraph(REPOSITORY_ROOT),
        name => sourcesNaming(REPOSITORY_ROOT, name),
      ),
      launches,
    )) {
      console.log(line);
    }
  } else {
    const launches = launchesOf(REPOSITORY_ROOT);
    const {changed, measured} = await measuredChange(
      request.base,
      request.head,
      launches,
    );
    const selection = selectLaunches(changed, launches, measured);
    for (const line of selection.reasons) {
      console.error(`selected ${line}`);
    }
    console.log(launchesInput(selection, launches));
  }
}
