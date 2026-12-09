/**
 * @fileoverview prerelease-night: whether the pre-release plan may build a night's commit (ADR-0017, decision 2).
 *
 * A pre-release is built from the commit of the newest finished nightly, the scheduled run of ci.yml on main, by that
 * run's `head_sha`; never from main's head, since a push run on main runs the small set only (#4706). The run must be
 * this repository's own scheduled run of ci.yml on main, finished, in its first attempt (a rerun's green doesn't count),
 * and the newest such run. Its jobs are judged one by one, never by `ci-gate`, which fails on any red, a known one too:
 *
 * - A job that succeeded passes, and so does a skipped job the night doesn't need: its own condition skips it on the
 *   schedule, or a job it needs failed and refuses on its own. The night needs each job the nightly runs
 *   (tools/nightly-jobs.ts) and each part its plan gave, so a skip of one refuses; a part job whose plan gave it no part
 *   is skipped by design. Any job refuses at any other end: a failure, a cancellation, a timeout.
 * - A job of ci.yml that isn't in the run refuses (a job GitHub didn't create, as on #3552).
 * - A part of the VSCodium parts (`acceptance (vscodium, <part>)`) may fail in its launches step alone, and only with a
 *   red row in its own records. Its reds are then judged by the list.
 * - Each part the night's plan gave (the `night-plan` artifact) must have its job, and each launch of a part a record in
 *   that part's outcomes (`outcomes-<job>-<index>`).
 * - Every red of the night's records (tools/night-outcomes.ts) must be a row tools/known-reds.json lists for linux at
 *   the built commit. A launch red as a whole (no outcome, a run that didn't end, a hook, no failed row) refuses.
 * - Each entry a red matches is checked again now, as tools/check-known-reds.ts checks it: its issue open, its evidence
 *   a push or scheduled run of main.
 *
 * The plan job loads this file and what it imports, so each has code owners (.github/CODEOWNERS, ADR-0017 decision 9).
 */

import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {expiryProblems, type Lookups} from './check-known-reds.ts';
import {type KnownRed, readKnownReds} from './known-reds.ts';
import {
  NIGHT_PLATFORM,
  readRecords,
  type Red,
  redsOf,
} from './night-outcomes.ts';
import {NIGHTLY_JOBS} from './nightly-jobs.ts';

/** The nightly's workflow, as a run names it. */
const NIGHT_WORKFLOW = '.github/workflows/ci.yml';

/** The job that sums the others' results: it fails on a known red too, so the night is judged without it. */
const SUM_JOB = 'ci-gate';

/** The step of a VSCodium part that runs its launches: a part may fail here alone. */
export const LAUNCHES_STEP = "The part's launches";

/** The jobs whose matrix is the night's parts, by their keys in ci.yml. */
const PART_JOBS = [
  'acceptance-vscodium',
  'acceptance-vscodium-containers',
  'acceptance-vscodium-cli',
] as const;

/** The artifact of the night's plan, as vscodium-plan uploads it on a scheduled run. */
export const NIGHT_PLAN_ARTIFACT = 'night-plan';

/** The night's plan in the downloads folder, in its artifact's own folder. */
const NIGHT_PLAN_FILE = path.join(NIGHT_PLAN_ARTIFACT, 'night-plan.json');

/** A run of ci.yml, by the fields the gate reads. */
export interface NightRun {
  id: number;
  path: string;
  event: string;
  head_branch: string | null;
  head_sha: string;
  run_attempt: number;
  status: string;
  repository?: {full_name?: string} | null;
  head_repository?: {full_name?: string} | null;
}

/** A step of a job, by the fields the gate reads. */
interface NightStep {
  name: string;
  conclusion: string | null;
}

/** A job of a run, by the fields the gate reads. */
export interface NightJob {
  name: string;
  conclusion: string | null;
  steps?: NightStep[];
}

/** A part of the night's plan: its name, which its job's name holds, and its launches. */
interface NightPart {
  name: string;
  launches: string;
}

/** The night's plan: the parts of each part job, by the job's key. */
export type NightPlan = Partial<
  Record<(typeof PART_JOBS)[number], NightPart[]>
>;

/** What the gate reads beyond the built commit's files and the night's downloads. */
export interface NightReaders {
  /** The parsed JSON of a GET of GitHub's REST API at `resource` (a path and a query). */
  github(resource: string): Promise<unknown>;
  /** The issues and runs the list's entries name, read now. */
  knownRedLookups: Lookups;
}

/** The night the plan builds: the repository, the run, the commit it pinned, and the folders it reads. */
export interface NightContext {
  repository: string;
  /** The run id of the night, as the plan job pinned it. */
  night: string;
  /** The night's `head_sha`, as the plan job pinned and checked out it. */
  commit: string;
  /** The built commit's tree. */
  root: string;
  /** Where the plan job downloaded the night's `night-plan` and `outcomes-*` artifacts, one folder each. */
  downloads: string;
}

/** The job name GitHub gives the part `part` of a part job. */
export function partJobName(part: string): string {
  return `acceptance (vscodium, ${part})`;
}

/** The folder of the outcomes of the part at `index` of the part job `jobKey`, under `downloads`. */
function partOutcomesOf(
  downloads: string,
  jobKey: string,
  index: number,
): string {
  return path.join(downloads, `outcomes-${jobKey}-${String(index)}`);
}

/** Why the run `nightRun` is no night of `repository` whose commit `commit` the plan may build: none when it is one. */
export function provenanceProblems(
  nightRun: NightRun,
  repository: string,
  commit: string,
): string[] {
  const name = `run ${String(nightRun.id)}`;
  return [
    ...(nightRun.path === NIGHT_WORKFLOW
      ? []
      : [`${name} is a run of ${nightRun.path}, not ${NIGHT_WORKFLOW}`]),
    ...(nightRun.event === 'schedule'
      ? []
      : [`${name} is a ${nightRun.event} run, not a scheduled one`]),
    ...(nightRun.head_branch === 'main'
      ? []
      : [`${name} ran on ${String(nightRun.head_branch)}, not main`]),
    ...(nightRun.repository?.full_name === repository
      ? []
      : [
          `${name} ran in ${String(nightRun.repository?.full_name)}, not ${repository}`,
        ]),
    ...(nightRun.head_repository?.full_name === repository
      ? []
      : [
          `${name} ran the code of ${String(nightRun.head_repository?.full_name)}, not ${repository}`,
        ]),
    ...(nightRun.run_attempt === 1
      ? []
      : [
          `${name} is in its attempt ${String(nightRun.run_attempt)}; only a first attempt counts`,
        ]),
    ...(nightRun.status === 'completed'
      ? []
      : [`${name} is ${nightRun.status}, not finished`]),
    ...(nightRun.head_sha === commit
      ? []
      : [
          `${name} ran ${nightRun.head_sha.slice(0, 7)}, not the pinned ${commit.slice(0, 7)}`,
        ]),
  ];
}

/** The text of a name template with each `${{ … }}` as any text: a job's name as the run shows it, expanded or not. */
function templatePattern(template: string): RegExp {
  const body = template
    .split(/\$\{\{[\s\S]*?\}\}/)
    .map(literal => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.+');
  return new RegExp(`^${body}$`);
}

/**
 * The jobs of a workflow's text `text`, each by its key and the pattern of the names its jobs take in a run: its `name`
 * with each expression as any text, or its key when it has none. The workflow is read by its lines, as prettier writes
 * it: the keys at two spaces under `jobs:`, a job's own fields at four.
 */
export function jobNamesOf(
  text: string,
): Array<{jobKey: string; names: RegExp}> {
  const lines = text.split('\n');
  const start = lines.indexOf('jobs:');
  const jobs: Array<{jobKey: string; names: RegExp}> = [];
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (/^\S/.test(line)) {
      break;
    }
    const jobKey = /^ {2}([\w-]+):\s*$/.exec(line)?.[1];
    const name = /^ {4}name:\s*(.+?)\s*$/.exec(line)?.[1];
    const current = jobs.at(-1);
    if (jobKey !== undefined) {
      jobs.push({jobKey, names: templatePattern(jobKey)});
    } else if (name !== undefined && current !== undefined) {
      current.names = templatePattern(name.replace(/^(['"])(.*)\1$/, '$2'));
    }
  }
  return jobs;
}

/** The launch labels of a part's launches: each entry's label, before a `:` that names some of its files. */
export function launchLabelsOf(launches: string): string[] {
  return launches
    .split(',')
    .map(entry => entry.split(':')[0]?.trim() ?? '')
    .filter(label => label !== '');
}

/** The night's plan in `downloads`, or nothing when the night left none or one that isn't a plan. */
export function readNightPlan(downloads: string): NightPlan | undefined {
  const file = path.join(downloads, NIGHT_PLAN_FILE);
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const plan = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    return PART_JOBS.every(jobKey => Array.isArray(plan[jobKey]))
      ? plan
      : undefined;
  } catch {
    return undefined;
  }
}

/** The names of the failed steps of `job`. */
function failedSteps(eachJob: NightJob): string[] {
  return (eachJob.steps ?? [])
    .filter(step => step.conclusion === 'failure')
    .map(step => step.name);
}

/**
 * Why the jobs `jobs` of the night, whose workflow text is `workflow` and whose plan is `plan`, keep its commit from a
 * pre-release, with its downloads in `downloads`: a job that ended but in success or a skip (the sum job aside), a part
 * that failed beyond its launches or with no red row of its own, a job of the workflow or a planned part that isn't in
 * the run, and a planned launch that left no record.
 */
export function jobProblems(
  jobs: readonly NightJob[],
  workflow: string,
  plan: NightPlan | undefined,
  downloads: string,
): string[] {
  const problems: string[] = [];
  if (plan === undefined) {
    problems.push('the night left no plan of its parts (night-plan)');
  }
  const parts = new Map<string, string>();
  for (const jobKey of PART_JOBS) {
    (plan?.[jobKey] ?? []).forEach((part, index) => {
      parts.set(
        partJobName(part.name),
        partOutcomesOf(downloads, jobKey, index),
      );
    });
  }
  const keyed = jobNamesOf(workflow);
  for (const eachJob of jobs) {
    const outcomes = parts.get(eachJob.name);
    const jobKey = String(
      keyed.find(({names}) => names.test(eachJob.name))?.jobKey,
    );
    const needed =
      outcomes !== undefined ||
      (NIGHTLY_JOBS.includes(jobKey) &&
        !PART_JOBS.some(partJob => partJob === jobKey));
    if (eachJob.conclusion === 'skipped' && needed) {
      problems.push(`${eachJob.name} was skipped, though the night needs it`);
      continue;
    }
    if (
      eachJob.name === SUM_JOB ||
      eachJob.conclusion === 'success' ||
      eachJob.conclusion === 'skipped'
    ) {
      continue;
    }
    if (outcomes === undefined || eachJob.conclusion !== 'failure') {
      problems.push(
        `${eachJob.name} ended ${eachJob.conclusion ?? 'unfinished'}`,
      );
      continue;
    }
    const failed = failedSteps(eachJob);
    if (failed.length !== 1 || failed[0] !== LAUNCHES_STEP) {
      problems.push(
        `${eachJob.name} failed in ${failed.join(', ') || 'no step'}, not in its launches alone`,
      );
    } else if (
      !redsOf(existsSync(outcomes) ? readRecords(outcomes) : []).some(
        eachRed => eachRed.file !== undefined,
      )
    ) {
      problems.push(`${eachJob.name} failed with no red row in its records`);
    }
  }
  const names = jobs.map(eachJob => eachJob.name);
  for (const {jobKey, names: pattern} of keyed) {
    if (!names.some(name => pattern.test(name))) {
      problems.push(`ci.yml's job ${jobKey} isn't in the run`);
    }
  }
  for (const jobKey of PART_JOBS) {
    (plan?.[jobKey] ?? []).forEach((part, index) => {
      const name = partJobName(part.name);
      if (!names.includes(name)) {
        problems.push(`the planned part ${part.name} has no job in the run`);
        return;
      }
      const outcomes = partOutcomesOf(downloads, jobKey, index);
      const recorded = new Set(
        (existsSync(outcomes) ? readRecords(outcomes) : []).map(
          record => record.label,
        ),
      );
      for (const label of launchLabelsOf(part.launches)) {
        if (!recorded.has(label)) {
          problems.push(`${name}: the launch ${label} left no record`);
        }
      }
    });
  }
  return problems;
}

/** Whether `entry` names its row's issue and owner and its evidence's run, as the list's own check requires. */
function entryIsWhole(entry: KnownRed): boolean {
  return (
    Number.isInteger(entry.card) &&
    entry.card > 0 &&
    typeof entry.owner === 'string' &&
    entry.owner !== '' &&
    Number.isInteger(entry.evidence) &&
    entry.evidence > 0
  );
}

/**
 * Why the reds `reds` keep the night's commit from a pre-release, against the list `knownReds`: a launch red as a whole,
 * and a red row that no whole entry of the night's platform lists; with the entries the reds matched, each once.
 */
export function redProblems(
  reds: readonly Red[],
  knownReds: readonly KnownRed[],
): {problems: string[]; matched: KnownRed[]} {
  const listed = knownReds.filter(
    entry => entry.platform === NIGHT_PLATFORM && entryIsWhole(entry),
  );
  const problems: string[] = [];
  const matched = new Set<KnownRed>();
  for (const eachRed of reds) {
    if (eachRed.file === undefined || eachRed.title === undefined) {
      problems.push(`${eachRed.launch}: ${eachRed.message}`);
      continue;
    }
    const entry = listed.find(
      candidate =>
        candidate.launch === eachRed.launch &&
        candidate.file === eachRed.file &&
        candidate.title === eachRed.title,
    );
    if (entry === undefined) {
      problems.push(
        `${eachRed.launch}: ${eachRed.file}: ${eachRed.title} is red, and no ${NIGHT_PLATFORM} entry of tools/known-reds.json lists it`,
      );
    } else {
      matched.add(entry);
    }
  }
  return {problems, matched: [...matched]};
}

/** The records of a GitHub list answer `answer` under `field`, or a thrown error when it holds none. */
export function listOf<T>(answer: unknown, field: string): T[] {
  const records = (answer as Record<string, unknown> | null)?.[field];
  if (!Array.isArray(records)) {
    throw new Error(`GitHub's answer holds no ${field}`);
  }
  return records as T[];
}

/**
 * Every record under `field` of the GitHub listing at the route `listing`, which may have a query, read through
 * `readers` page by page until a page is empty or the records reach the total, with the total GitHub gave.
 */
export async function everyRecord(
  readers: Pick<NightReaders, 'github'>,
  listing: string,
  field: string,
): Promise<{records: unknown[]; total: number}> {
  const records: unknown[] = [];
  for (let page = 1; ; page += 1) {
    const answer = await readers.github(
      `${listing}${listing.includes('?') ? '&' : '?'}per_page=100&page=${String(page)}`,
    );
    const pageRecords = listOf<unknown>(answer, field);
    records.push(...pageRecords);
    const total = Number((answer as {total_count?: unknown}).total_count);
    if (pageRecords.length === 0 || !(records.length < total)) {
      return {records, total};
    }
  }
}

/** Every job of the GitHub jobs listing at the route `listing`, which may have a query, read through `readers` page by page. */
export async function everyJob<T>(
  readers: Pick<NightReaders, 'github'>,
  listing: string,
): Promise<T[]> {
  return (await everyRecord(readers, listing, 'jobs')).records as T[];
}

/** The newest finished scheduled run of ci.yml on main in `repository`, if there is one. */
async function newestNight(
  readers: Pick<NightReaders, 'github'>,
  repository: string,
): Promise<NightRun | undefined> {
  const [newest] = listOf<NightRun>(
    await readers.github(
      `/repos/${repository}/actions/workflows/ci.yml/runs?event=schedule&branch=main&status=completed&per_page=1`,
    ),
    'workflow_runs',
  );
  return newest;
}

/** Why the plan may not build the night `context`: none when its commit may be built. */
export async function nightProblems(
  readers: NightReaders,
  context: NightContext,
): Promise<string[]> {
  if (!/^\d+$/.test(context.night)) {
    return [`the night's run is ${context.night || 'unset'}, not a run id`];
  }
  const nightRun = (await readers.github(
    `/repos/${context.repository}/actions/runs/${context.night}`,
  )) as NightRun;
  const newest = await newestNight(readers, context.repository);
  const provenance = [
    ...provenanceProblems(nightRun, context.repository, context.commit),
    ...(newest?.id === nightRun.id
      ? []
      : [
          `run ${context.night} isn't the newest finished nightly; ${newest === undefined ? 'there is none' : `run ${String(newest.id)} is`}`,
        ]),
  ];
  if (provenance.length > 0) {
    return provenance;
  }
  const workflowFile = path.join(context.root, NIGHT_WORKFLOW);
  const problems = jobProblems(
    await everyJob<NightJob>(
      readers,
      `/repos/${context.repository}/actions/runs/${String(nightRun.id)}/attempts/1/jobs`,
    ),
    existsSync(workflowFile) ? readFileSync(workflowFile, 'utf8') : '',
    readNightPlan(context.downloads),
    context.downloads,
  );
  const judged = redProblems(
    redsOf(existsSync(context.downloads) ? readRecords(context.downloads) : []),
    readKnownReds(context.root),
  );
  return [
    ...problems,
    ...judged.problems,
    ...(judged.matched.length === 0
      ? []
      : await expiryProblems(
          judged.matched,
          readers.knownRedLookups,
          context.repository,
        )),
  ];
}
