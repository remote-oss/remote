/**
 * @fileoverview known-reds: the pull request gate's list of rows that are red on main, each owned by an open issue, and the verdict of a
 * launch against it.
 *
 * Each entry names the platform of the client its row is red on, and only an entry of the run's own platform names a
 * row of the run. On a pull request's run, and a merge queue's group's (#4718), a plain launch whose only failures are
 * test rows named on tools/known-reds.json for that launch passes, and every such row is printed with the message it
 * failed with and its issue. A failed hook, a launch whose run did not end, a launch with no outcome and a row not on
 * the list fail it as before. On every other event (the post-merge, nightly, platform and dispatched runs) the list
 * excuses nothing, so the launch's exit code stands; when the list has an entry for the run's platform, the verdict's
 * lines are still printed, each known red marked as reported only, so the job's summary tells a known red from a new
 * one.
 *
 * An entry leaves the list in the pull request that closes its issue: the closing-known-reds workflow
 * (tools/check-closing-known-reds.ts) fails a pull request that closes an issue whose entries stay, and an issue with
 * entries is closed by that pull request only, never by hand (decision 12e6ca7); one closed while its entries stay is
 * opened again by the known-reds-reopen workflow's scheduled run (decision 187083b).
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

/** The events whose runs the list judges: a pull request's, and a merge queue's group's. */
const JUDGED_EVENTS: ReadonlySet<string> = new Set([
  'pull_request',
  'merge_group',
]);

/** The variable that names the file a plain launch's mocha writes its outcome to. */
export const OUTCOME_VARIABLE = 'REMOTE_OSS_ACCEPTANCE_OUTCOME';

/**
 * The variable that names a folder outside the run's own, where each launch's record is kept for the nightly judge
 * (tools/nightly-judge.ts): its label, kind, exit code and outcome. The run folder holds keys and goes at the end.
 */
export const OUTCOMES_FOLDER_VARIABLE = 'REMOTE_OSS_OUTCOMES_FOLDER';

/** One row of a launch's run: its file (suite folder and name) and its title, as `it` gives it. */
export interface OutcomeRow {
  file: string;
  title: string;
}

/** A row or hook that failed, with what failed it. */
interface OutcomeFailure extends OutcomeRow {
  kind: 'test' | 'hook';
  message: string;
}

/** What a launch's mocha run ended with: whether it reached its end, and its failed and passed rows. */
export interface LaunchOutcome {
  ended: boolean;
  failures: OutcomeFailure[];
  passes: OutcomeRow[];
}

/** The platform of a run's client: the pull request gate runs on linux, the platform workflow on windows and macos. */
export type KnownRedPlatform = 'linux' | 'windows' | 'macos';

/** Every platform an entry may name. */
const PLATFORMS: readonly KnownRedPlatform[] = ['linux', 'windows', 'macos'];

/** One entry of the list: a row of a launch that is red on main, with the open issue that owns it. */
export interface KnownRed extends OutcomeRow {
  launch: string;
  /** The platform the row is red on; the same row is listed once per platform. */
  platform: KnownRedPlatform;
  card: number;
  owner: string;
  /** A run on main (post-merge or nightly) where the row was red. */
  evidence: number;
  /** The day the entry was added, YYYY-MM-DD. */
  added: string;
}

/** A launch's verdict: whether it passes, the known reds it excused, the reds that fail it, and listed rows now green. */
export interface Verdict {
  passes: boolean;
  /** Why the launch fails as a whole, when it is not its rows (no outcome, a run that did not end, a hook). */
  reason?: string;
  excused: Array<{entry: KnownRed; message: string}>;
  unlisted: OutcomeFailure[];
  nowGreen: KnownRed[];
}

/** The file the outcome of launch `label` is written to, in the run's folder. */
export function outcomeFileOf(runFolder: string, label: string): string {
  return path.join(runFolder, `${label}-outcome.json`);
}

/** The outcome in `file`, or nothing when the run wrote none or wrote something that is not one. */
export function readOutcome(file: string): LaunchOutcome | undefined {
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const value = JSON.parse(
      readFileSync(file, 'utf8'),
    ) as Partial<LaunchOutcome>;
    return typeof value.ended === 'boolean' &&
      Array.isArray(value.failures) &&
      Array.isArray(value.passes)
      ? {ended: value.ended, failures: value.failures, passes: value.passes}
      : undefined;
  } catch {
    return undefined;
  }
}

/** The file of the list, in `root`. */
export function knownRedsFileOf(root: string): string {
  return path.join(root, 'tools', 'known-reds.json');
}

/** The list `root` holds; a tree without one, as a test's, lists nothing. */
export function readKnownReds(root: string): KnownRed[] {
  const file = knownRedsFileOf(root);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as KnownRed[])
    : [];
}

/** The platform of a run on `hostPlatform`: Windows and macOS by their names, any other host as linux. */
export function platformOfHost(
  hostPlatform: NodeJS.Platform = process.platform,
): KnownRedPlatform {
  switch (hostPlatform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'macos';
    default:
      return 'linux';
  }
}

/** Whether `outcomeRow` is the row `entry` names, in launch `label` of a run on `platform`. */
function names(
  entry: KnownRed,
  label: string,
  outcomeRow: OutcomeRow,
  platform: KnownRedPlatform,
): boolean {
  return (
    entry.launch === label &&
    entry.file === outcomeRow.file &&
    entry.title === outcomeRow.title &&
    entry.platform === platform
  );
}

/** The verdict of launch `label`, whose run on `platform` ended with `outcome`, against `knownReds`. */
export function verdictOf(
  label: string,
  outcome: LaunchOutcome | undefined,
  knownReds: readonly KnownRed[],
  platform: KnownRedPlatform,
): Verdict {
  const nowGreen =
    outcome === undefined
      ? []
      : knownReds.filter(entry =>
          outcome.passes.some(passed => names(entry, label, passed, platform)),
        );
  function failing(reason: string): Verdict {
    return {
      passes: false,
      reason,
      excused: [],
      unlisted: outcome?.failures ?? [],
      nowGreen,
    };
  }
  if (outcome === undefined) {
    return failing('the launch wrote no outcome');
  }
  if (!outcome.ended) {
    return failing('the launch did not reach the end of its run');
  }
  const hook = outcome.failures.find(failure => failure.kind === 'hook');
  if (hook !== undefined) {
    return failing(`a hook failed: ${hook.title}`);
  }
  const excused: Verdict['excused'] = [];
  const unlisted: OutcomeFailure[] = [];
  for (const failure of outcome.failures) {
    const entry = knownReds.find(each => names(each, label, failure, platform));
    if (entry === undefined) {
      unlisted.push(failure);
    } else {
      excused.push({entry, message: failure.message});
    }
  }
  return {passes: unlisted.length === 0, excused, unlisted, nowGreen};
}

/** What a known red's line adds on a run that is not a pull request's, where the list excuses nothing. */
const REPORTED_ONLY =
  " (reported only: this run is not a pull request's, so the red still fails it)";

/**
 * The lines the verdict of launch `label` prints: each excused row with its issue and message, and each listed row now
 * green. On a run whose list excuses nothing (`excusing` false), each excused row is marked as reported only.
 */
export function verdictLines(
  label: string,
  verdict: Verdict,
  excusing = true,
): string[] {
  return [
    ...verdict.excused.map(
      ({entry, message}) =>
        `acceptance: known red (#${String(entry.card)}, ${entry.owner}) in ${label}: ${entry.file}: ${entry.title}: ${message}${excusing ? '' : REPORTED_ONLY}`,
    ),
    ...verdict.nowGreen.map(
      entry =>
        `acceptance: now green, remove its entry from tools/known-reds.json (#${String(entry.card)}) in ${label}: ${entry.file}: ${entry.title}`,
    ),
    ...(verdict.reason === undefined
      ? []
      : [
          `acceptance: ${label} fails whatever the list says: ${verdict.reason}`,
        ]),
    ...verdict.unlisted.map(
      failure =>
        `acceptance: red and not a known red in ${label}: ${failure.file}: ${failure.title}`,
    ),
  ];
}

/**
 * The exit code a launch's run on `platform` counts with: on a pull request's run, a failed plain launch whose verdict
 * passes counts as passed; otherwise the code stands. The verdict is judged on every pull request's run, and on any
 * other run when the list has an entry for `platform`; its lines are reported whenever it is judged.
 */
export function judgedExitCode(
  exitCode: number,
  label: string,
  outcomeFile: string,
  knownReds: readonly KnownRed[],
  environment: Readonly<Record<string, string | undefined>>,
  report: (line: string) => void,
  platform: KnownRedPlatform,
): number {
  const excusing = JUDGED_EVENTS.has(String(environment.GITHUB_EVENT_NAME));
  if (!excusing && !knownReds.some(entry => entry.platform === platform)) {
    return exitCode;
  }
  const outcome = readOutcome(outcomeFile);
  const verdict = verdictOf(label, outcome, knownReds, platform);
  if (exitCode === 0) {
    for (const line of verdictLines(label, {
      passes: true,
      excused: [],
      unlisted: [],
      nowGreen: verdict.nowGreen,
    })) {
      report(line);
    }
    return 0;
  }
  for (const line of verdictLines(label, verdict, excusing)) {
    report(line);
  }
  // mocha exits with the number of its failures, at most 255: any other code is a failure the outcome does not hold
  return excusing &&
    verdict.passes &&
    verdict.excused.length > 0 &&
    exitCode === Math.min(outcome?.failures.length ?? 0, MOCHA_EXIT_LIMIT)
    ? 0
    : exitCode;
}

/** The highest exit code mocha gives: its number of failures, capped. */
const MOCHA_EXIT_LIMIT = 255;

/**
 * The judge of a run's launches on `platform`: each plain launch's exit code judged against the repository's list,
 * with the verdict's lines printed and, on a GitHub job, added to the job's summary. Other launches keep their code.
 * With OUTCOMES_FOLDER_VARIABLE set, every launch's record goes to that folder as `<label>.json`, its code as it ran.
 */
export function knownRedsJudge(
  root: string,
  runFolder: string,
  environment: Readonly<Record<string, string | undefined>>,
  platform: KnownRedPlatform = platformOfHost(),
): (
  exitCode: number,
  launch: {kind?: string | undefined; label: string},
) => number {
  const knownReds = readKnownReds(root);
  const summary = environment.GITHUB_STEP_SUMMARY;
  function report(line: string): void {
    console.log(line);
    if (summary !== undefined && summary !== '') {
      appendFileSync(summary, `${line}\n`);
    }
  }
  const kept = environment[OUTCOMES_FOLDER_VARIABLE];
  return (exitCode, launch) => {
    const outcomeFile = outcomeFileOf(runFolder, launch.label);
    if (kept !== undefined && kept !== '') {
      mkdirSync(kept, {recursive: true});
      writeFileSync(
        path.join(kept, `${launch.label}.json`),
        JSON.stringify({
          label: launch.label,
          kind: launch.kind,
          exitCode,
          outcome: readOutcome(outcomeFile),
        }),
      );
    }
    return launch.kind === 'plain'
      ? judgedExitCode(
          exitCode,
          launch.label,
          outcomeFile,
          knownReds,
          environment,
          report,
          platform,
        )
      : exitCode;
  };
}

/** The fields an entry must have, with the kind of each. */
const FIELDS: ReadonlyArray<[keyof KnownRed, 'string' | 'number']> = [
  ['launch', 'string'],
  ['file', 'string'],
  ['title', 'string'],
  ['platform', 'string'],
  ['card', 'number'],
  ['owner', 'string'],
  ['evidence', 'number'],
  ['added', 'string'],
];

/**
 * What is wrong with the list: an entry without a field or with one of the wrong kind, a platform that is not one, a
 * launch that is not a plain launch, a file its launch's suite folder does not have, a title that is no row of that
 * file, a date that is not one, and an entry listed twice for one platform. `suites` maps each plain launch's label to
 * its suite folder.
 */
export function listProblems(
  root: string,
  knownReds: readonly unknown[],
  suites: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  knownReds.forEach((value, index) => {
    const entry = value as Partial<KnownRed>;
    const place = `entry ${String(index + 1)}`;
    const missing = FIELDS.filter(
      ([field, kind]) => typeof entry[field] !== kind,
    ).map(([field]) => field);
    if (missing.length > 0) {
      problems.push(`${place}: missing or mistyped: ${missing.join(', ')}`);
      return;
    }
    const known = entry as KnownRed;
    if (!PLATFORMS.includes(known.platform)) {
      problems.push(`${place}: platform is not linux, windows or macos`);
    }
    if (!Number.isInteger(known.card) || known.card <= 0) {
      problems.push(`${place}: the card is not an issue number`);
    }
    if (!Number.isInteger(known.evidence) || known.evidence <= 0) {
      problems.push(`${place}: the evidence is not a run id`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(known.added)) {
      problems.push(`${place}: added is not a YYYY-MM-DD date`);
    }
    const suite = suites.get(known.launch);
    if (suite === undefined) {
      problems.push(`${place}: ${known.launch} is not a plain launch`);
    } else {
      const source = path.join(
        root,
        'tests',
        'acceptance',
        suite,
        path.basename(known.file),
      );
      if (
        path.basename(path.dirname(known.file)) !== suite ||
        !existsSync(source)
      ) {
        problems.push(
          `${place}: ${known.file} is not a file of ${known.launch}'s suite ${suite}`,
        );
      } else {
        const rows = rowTitlesOf(readFileSync(source, 'utf8')).filter(
          title => title === known.title,
        ).length;
        if (rows === 0) {
          problems.push(
            `${place}: no row of ${known.file} is titled ${known.title}`,
          );
        } else if (rows > 1) {
          problems.push(
            `${place}: ${String(rows)} rows of ${known.file} are titled ${known.title}, so the entry cannot name one`,
          );
        }
      }
    }
    const key = `${known.launch}\u0000${known.file}\u0000${known.title}\u0000${known.platform}`;
    if (seen.has(key)) {
      problems.push(`${place}: listed twice`);
    }
    seen.add(key);
  });
  return problems;
}

/** The titles of the rows `it` declares in `source`, each written as one string literal, in order and repeats kept. */
export function rowTitlesOf(source: string): string[] {
  const titles: string[] = [];
  for (const match of source.matchAll(
    /\bit\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\$]|\\.)*)`)\s*,/g,
  )) {
    const literal = match[1] ?? match[2] ?? match[3] ?? '';
    titles.push(literal.replace(/\\(.)/g, '$1'));
  }
  return titles;
}
