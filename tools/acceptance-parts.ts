/**
 * @fileoverview acceptance-parts: the parts every VSCodium run is made of, each about fifteen minutes of rows, from the
 * measured minutes in acceptance-parts.json. A launch longer than that is split by its test files, never inside one; the
 * rest are packed whole. Everything keeps the table's order, launches and files alike, so a launch or a file still runs
 * after the one before it unless a part ends between them; the launches the table keeps together never part. The
 * same table always gives the same parts.
 *
 *     node tools/acceptance-parts.ts --check [<log>...]    what the table lacks: a test file with no minutes; with
 *                                                          job logs, also an entry they measure at more than twice
 *                                                          its minutes (#4406)
 *     node tools/acceptance-parts.ts --matrix              every part, as the VSCodium job's matrix takes them
 *     node tools/acceptance-parts.ts --refresh <log>...    the table again from runs' job logs
 *
 * A run's log holds the minutes: `acceptance: file <suite>/<file> <seconds>` for each file of a plain launch, and the
 * stamps of the `acceptance: launch <label>` lines for each launch.
 */

import {createHash} from 'node:crypto';
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {format, resolveConfig} from 'prettier';
import {hostlessRun} from './acceptance-hostless.ts';
import {chosenLaunches} from './acceptance.ts';
import {type Launch, launchesOf, launchGroupOf} from './acceptance-launches.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';
import {drifted, PARTS_TABLE} from './acceptance-weights.ts';

export {PARTS_TABLE};

/** The measured minutes: per launch, a number for the whole launch, or the minutes of each of its test files. */
export interface PartsTable {
  /** The minutes of rows a part aims at. */
  targetMinutes: number;
  /** Per launch label, its minutes, or per test file of it, the file's minutes. */
  minutes: Record<string, number | Record<string, number>>;
  /** Per launch label, the test files whose minutes are an upper bound and not yet measured, each with its reason. */
  bounds?: Record<string, Record<string, string>>;
  /** Launches that run in one part, in the table's order: each needs what the one before it leaves on the host. */
  together?: string[][];
}

/** One job of a VSCodium run. */
export interface Part {
  /** What the job is called: its group and its place among the group's parts. */
  name: string;
  /** The launches it makes, as the run's `--launches` takes them. */
  launches: string;
  /** Its time limit: twice its measured minutes and ten more, at least thirty. */
  minutes: number;
}

/** The minutes a launch the table has not measured is counted as. */
export const UNMEASURED_LAUNCH_MINUTES = 5;

/** The time limit of a part of `minutes` measured minutes. */
export function limitOf(minutes: number): number {
  return Math.max(30, Math.ceil(minutes * 2 + 10));
}

/** One entry of a part, in the table's order: a whole launch, or some files of one, with their minutes. */
interface Entry {
  entry: string;
  label: string;
  group: string;
  minutes: number;
}

/**
 * `items` in their order, cut into runs of at most `limit` minutes, an item over it alone in its run; `keepWith` says
 * when an item must stay in the run of the one before it.
 */
export function runsOf<Item>(
  items: readonly Item[],
  minutesOf: (item: Item) => number,
  limit: number,
  keepWith: (item: Item, before: Item) => boolean = () => false,
): Array<{total: number; members: Item[]}> {
  const runs: Array<{total: number; members: Item[]}> = [];
  for (const item of items) {
    const current = runs.at(-1);
    const before = current?.members.at(-1);
    if (
      current !== undefined &&
      before !== undefined &&
      (current.total + minutesOf(item) <= limit || keepWith(item, before))
    ) {
      current.total += minutesOf(item);
      current.members.push(item);
    } else {
      runs.push({total: minutesOf(item), members: [item]});
    }
  }
  return runs;
}

/** The table's minutes of a launch's test file; undefined when the table measures that launch whole, or not at all. */
export function fileMinutesOf(
  table: PartsTable,
): (label: string, file: string) => number | undefined {
  return (label, file) => {
    const measured = table.minutes[label];
    return typeof measured === 'object' ? measured[file] : undefined;
  };
}

/**
 * The test files of a plain launch the table measures by file, in their order cut into runs of at most `limit`
 * minutes; none for any other launch. A file without minutes stops the planning, as `--check` does (#4406).
 */
function fileRunsOf(
  launch: Launch,
  table: PartsTable,
  suiteFiles: (suite: string) => string[],
  limit: number,
): Array<{total: number; members: string[]}> | undefined {
  const measured = table.minutes[launch.label];
  if (typeof measured !== 'object' || launch.kind !== 'plain') {
    return undefined;
  }
  const fileMinutes: Readonly<Record<string, number>> = measured;
  return runsOf(
    launch.files ?? suiteFiles(launch.suite),
    file => {
      const minutes = fileMinutes[file];
      if (minutes === undefined) {
        throw new Error(unmeasuredLine(launch.label, launch.suite, file));
      }
      return minutes;
    },
    limit,
  );
}

/** The line that names a test file without minutes, and what its entry is. */
function unmeasuredLine(label: string, suite: string, file: string): string {
  return `tests/acceptance/${suite}/${file} has no minutes under minutes.${label} in tools/acceptance-parts.json: give it its measured minutes, or an upper bound with its reason under bounds.${label}`;
}

/**
 * What the table lacks, one line each: a test file of a plain launch the table measures by file with no minutes, a
 * bound on a file with no minutes to bound, and a bound with no reason (#4406).
 */
export function tableProblemsOf(
  launches: readonly Launch[],
  table: PartsTable,
  suiteFiles: (suite: string) => string[],
): string[] {
  const unmeasured = launches.flatMap(launch => {
    const measured = table.minutes[launch.label];
    if (typeof measured !== 'object' || launch.kind !== 'plain') {
      return [];
    }
    return (launch.files ?? suiteFiles(launch.suite))
      .filter(file => measured[file] === undefined)
      .map(file => unmeasuredLine(launch.label, launch.suite, file));
  });
  const bounds = Object.entries(table.bounds ?? {}).flatMap(([label, files]) =>
    Object.entries(files).flatMap(([file, reason]) => {
      const measured = table.minutes[label];
      return [
        ...(typeof measured === 'object' && measured[file] !== undefined
          ? []
          : [`bounds.${label} names ${file}, which has no minutes to bound`]),
        ...(reason.trim() === ''
          ? [`bounds.${label} gives ${file} no reason`]
          : []),
      ];
    }),
  );
  return [...unmeasured, ...bounds];
}

/** The entries of one launch: the whole launch, or its test files in their order cut into runs of the target. */
function entriesOf(
  launch: Launch,
  table: PartsTable,
  suiteFiles: (suite: string) => string[],
): Entry[] {
  const group = launchGroupOf(launch);
  const runs = fileRunsOf(launch, table, suiteFiles, table.targetMinutes);
  if (runs === undefined) {
    const measured = table.minutes[launch.label];
    return [
      {
        entry: launch.label,
        label: launch.label,
        group,
        minutes:
          typeof measured === 'object'
            ? Object.values(measured).reduce((total, value) => total + value, 0)
            : (measured ?? UNMEASURED_LAUNCH_MINUTES),
      },
    ];
  }
  return runs.length === 1
    ? [
        {
          entry: launch.label,
          label: launch.label,
          group,
          minutes: runs[0]?.total ?? 0,
        },
      ]
    : runs.map(stretch => ({
        entry: `${launch.label}:${stretch.members.join('+')}`,
        label: launch.label,
        group,
        minutes: stretch.total,
      }));
}

/** Whether a launch runs only with others in one part, as the table makes it: a launch the table keeps `together` with another. */
export function heldTogether(table: PartsTable): (launch: Launch) => boolean {
  return launch =>
    (table.together ?? []).some(labels => labels.includes(launch.label));
}

/**
 * Whether the parts leave a launch out: the genuine group's, which have a job of their own, and a launch with WSL
 * distros, the Windows SSH host or any other need of a Windows client, which runs in the platform workflow's Windows
 * job, and a launch with the macOS SSH host, which runs in its macOS job. A launch of the CLI-source editor is in: its parts are the CLI archives' ones (`fetch-cli-archives
 * --mark-parts`), whose job holds the archives' token in the step that fetches them.
 */
function leftOut(launch: Launch): boolean {
  return (
    launchGroupOf(launch) === 'genuine' ||
    launch.wslDistros === true ||
    launch.windowsHost === true ||
    launch.macHost === true ||
    launch.windowsClient === true
  );
}

/**
 * Every part of a VSCodium run, group by group in the table's order: each group's entries in their order, cut into parts
 * of at most the target, an entry over it alone in its part, and the launches the table keeps together in the same
 * part. Named-only launches are in, as their group's selection makes them,
 * unless the parts leave them out.
 */
export function partsOfTable(
  launches: readonly Launch[],
  table: PartsTable,
  suiteFiles: (suite: string) => string[],
): Part[] {
  const entries = launches
    .filter(launch => !leftOut(launch))
    .flatMap(launch => entriesOf(launch, table, suiteFiles));
  const groups = [...new Set(entries.map(entry => entry.group))];
  const together = table.together ?? [];
  return groups.flatMap(group => {
    const ofGroup = entries.filter(entry => entry.group === group);
    const runs = runsOf(
      ofGroup,
      entry => entry.minutes,
      table.targetMinutes,
      (entry, before) =>
        together.some(
          labels =>
            labels.includes(entry.label) && labels.includes(before.label),
        ),
    );
    return runs.map((stretch, index) => ({
      name: `${group} ${String(index + 1)}/${String(runs.length)}`,
      launches: stretch.members.map(entry => entry.entry).join(','),
      minutes: limitOf(stretch.total),
    }));
  });
}

/**
 * The measured minutes of rows a platform job's part of a launch aims at. The Windows and macOS clients run the rows
 * two to four times slower than the table's Linux runs, a file up to seven times, and a platform job ends at 240
 * minutes (#2763); at 20, the jobs of run 47838168317 that ran past it are each at most 120 (#4706).
 */
export const PLATFORM_TARGET_MINUTES = 20;

/** The platform targets a run may ask for, in measured minutes: from a job of a few files to most of a launch. */
export const PLATFORM_TARGET_RANGE = {least: 10, most: 120} as const;

/**
 * The platform target that `text` asks for: the default when it is empty, else a whole number of minutes in
 * `PLATFORM_TARGET_RANGE`; any other text gives the error that says so.
 */
export function platformTargetOf(text: string): number | string {
  if (text === '') {
    return PLATFORM_TARGET_MINUTES;
  }
  const minutes = /^[0-9]+$/.test(text) ? Number(text) : Number.NaN;
  return minutes >= PLATFORM_TARGET_RANGE.least &&
    minutes <= PLATFORM_TARGET_RANGE.most
    ? minutes
    : `the platform target is a whole number of minutes from ${String(PLATFORM_TARGET_RANGE.least)} to ${String(PLATFORM_TARGET_RANGE.most)}, not '${text}'`;
}

/** One job of the platform workflow: what it is called, and the launches it makes, as the run's `--launches` takes them. */
export interface PlatformGroup {
  name: string;
  launches: string;
}

/**
 * The longest name a platform group keeps as written. The workflow puts the name into its job's concurrency group, and
 * GitHub creates no job of the matrix at all when one entry's group passes 400 characters (#3552).
 */
export const PLATFORM_GROUP_NAME_CHARACTERS = 100;

/**
 * The name of a platform group written as `group`: the text itself when it is short enough, else its first 60
 * characters, how many launches and files it names, and a hash of the whole text, so that no two groups of a run share
 * a name, and so a concurrency group.
 */
export function platformGroupNameOf(group: string): string {
  if (group.length <= PLATFORM_GROUP_NAME_CHARACTERS) {
    return group;
  }
  const entries = group.split(/[,+]/u).length;
  const hash = createHash('sha256').update(group).digest('hex').slice(0, 8);
  return `${group.slice(0, 60)}… (${String(entries)} entries, ${hash})`;
}

/**
 * The platform workflow's jobs for `text`, its groups separated by `;`, blanks dropped: a group that is one plain
 * launch the table measures by file, over `target` measured minutes, is a job per run of its files, each named by the
 * launch and its place; every other group is one job, named by platformGroupNameOf.
 */
export function platformGroupsOf(
  text: string,
  launches: readonly Launch[],
  table: PartsTable,
  suiteFiles: (suite: string) => string[],
  target: number = PLATFORM_TARGET_MINUTES,
): PlatformGroup[] {
  return text
    .split(';')
    .map(group => group.replace(/\s/gu, ''))
    .filter(group => group !== '')
    .flatMap(group => {
      const launch = launches.find(candidate => candidate.label === group);
      const runs =
        launch === undefined
          ? undefined
          : fileRunsOf(launch, table, suiteFiles, target);
      if (runs === undefined || runs.length === 1) {
        return [{name: platformGroupNameOf(group), launches: group}];
      }
      return runs.map((stretch, index) => ({
        name: `${group} ${String(index + 1)}/${String(runs.length)}`,
        launches: `${group}:${stretch.members.join('+')}`,
      }));
    });
}

/**
 * What is wrong with the platform groups of `text`: each group whose launches, as a run's selection makes them (a
 * `<label>:<file>` entry, an `@<group>` and a `!` entry included), hold a hostless launch beside another launch. A
 * hostless launch's job has no engine for the host another launch's run makes, and each of them sets up its machine
 * its own way, so it needs a group of its own (#4465). None when every hostless launch has one; a group with an unknown
 * entry is the run's own error.
 */
export function hostlessGroupProblem(
  text: string,
  launches: readonly Launch[],
): string | undefined {
  const mixed = text
    .split(';')
    .map(group => group.replace(/\s/gu, ''))
    .filter(group => {
      const chosen = chosenLaunches(
        launches,
        group.split(',').filter(entry => entry !== ''),
      );
      return (
        typeof chosen !== 'string' &&
        chosen.length > 1 &&
        chosen.some(launch => hostlessRun([launch]))
      );
    });
  return mixed.length === 0
    ? undefined
    : `a hostless launch needs a group of its own: ${mixed.join('; ')}`;
}

/** The test files directly in a suite's folder, by name. */
export function suiteFilesIn(root: string): (suite: string) => string[] {
  return suite =>
    readdirSync(path.join(root, 'tests', 'acceptance', suite))
      .filter(file => file.endsWith('.test.ts'))
      .sort();
}

/** A stamped line of a job log: `<ISO time>Z <text>`, as GitHub's log and `gh run view --log` print it. */
const STAMPED = /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)Z (.*)$/;

/**
 * The table again from job logs: each plain launch whose run printed file lines gets its files' minutes, each other
 * launch its minutes from its `acceptance: launch` line to the next one or the end of the rows. Labels the logs do not
 * name keep what they had. A file the logs give seconds for loses its bound (#4406).
 */
export function refreshedTable(
  table: PartsTable,
  logs: readonly string[],
): PartsTable {
  const minutes: PartsTable['minutes'] = {...table.minutes};
  const measuredNow = new Set<string>();
  for (const logText of logs) {
    let current: {label: string; started: number} | undefined;
    const files: Record<string, Record<string, number>> = {};
    function finish(stamp: number): void {
      if (current === undefined) {
        return;
      }
      const ofFiles = files[current.label];
      const before = minutes[current.label];
      minutes[current.label] =
        ofFiles === undefined
          ? Math.round(((stamp - current.started) / 60000) * 10) / 10
          : {...(typeof before === 'object' ? before : {}), ...ofFiles};
    }
    for (const line of logText.split('\n')) {
      const stamped = STAMPED.exec(line);
      if (stamped === null) {
        continue;
      }
      const stamp = Date.parse(`${String(stamped[1])}Z`);
      const text = String(stamped[2]).trim();
      const launchLine = /^acceptance: launch (\S+)$/.exec(text);
      const fileLine = /^acceptance: file [^/]+\/(\S+) ([\d.]+)$/.exec(text);
      if (launchLine !== null) {
        finish(stamp);
        current = {label: String(launchLine[1]), started: stamp};
      } else if (fileLine !== null && current !== undefined) {
        measuredNow.add(`${current.label}/${String(fileLine[1])}`);
        files[current.label] = {
          ...files[current.label],
          [String(fileLine[1])]:
            Math.round((Number(fileLine[2]) / 60) * 10) / 10,
        };
      } else if (
        /^\[ELIFECYCLE\]|^##\[group\]Run pnpm acceptance:clean/.test(text)
      ) {
        finish(stamp);
        current = undefined;
      }
    }
  }
  if (table.bounds === undefined) {
    return {...table, minutes};
  }
  const bounds = Object.fromEntries(
    Object.entries(table.bounds)
      .map(
        ([label, files]) =>
          [
            label,
            Object.fromEntries(
              Object.entries(files).filter(
                ([file]) => !measuredNow.has(`${label}/${file}`),
              ),
            ),
          ] as const,
      )
      .filter(([, files]) => Object.keys(files).length > 0),
  );
  return {...table, minutes, bounds};
}

/** Minutes to one decimal, as the table holds them. */
function tenthsOf(minutes: number): number {
  return Math.round(minutes * 10) / 10;
}

/** An entry's minutes in all: a launch's own, or the sum of its files'. */
function totalOf(entry: number | Readonly<Record<string, number>>): number {
  return typeof entry === 'number'
    ? entry
    : tenthsOf(
        Object.values(entry).reduce((total, minutes) => total + minutes, 0),
      );
}

/** The line that names an entry job logs measure as drift. */
function driftLine(where: string, stated: number, measured: number): string {
  return `${where} in tools/acceptance-parts.json is ${String(stated)} minutes, and the logs measure ${String(measured)}, more than twice its entry: refresh it from the same logs (--refresh)`;
}

/**
 * Each entry job logs measure as drift, one line each: a test file of a launch the table measures by file, against
 * its own minutes, and any other launch the logs time, against its minutes in all. A file the table lacks is left to
 * `tableProblemsOf` (#4406).
 */
export function driftOf(table: PartsTable, logs: readonly string[]): string[] {
  return Object.entries(refreshedTable(table, logs).minutes).flatMap(
    ([label, measured]) => {
      const stated = table.minutes[label];
      if (stated === undefined || measured === stated) {
        return [];
      }
      if (typeof stated === 'object' && typeof measured === 'object') {
        return Object.entries(measured).flatMap(([file, minutes]) => {
          const entry = stated[file];
          return entry !== undefined && drifted(entry, minutes)
            ? [driftLine(`minutes.${label}["${file}"]`, entry, minutes)]
            : [];
        });
      }
      return drifted(totalOf(stated), totalOf(measured))
        ? [driftLine(`minutes.${label}`, totalOf(stated), totalOf(measured))]
        : [];
    },
  );
}

const USAGE =
  'usage: node tools/acceptance-parts.ts --check [<job log>...] | --matrix | --platform-groups <groups> [<target minutes>] | --refresh <job log>...';

/** Prints what the table lacks, and says whether it lacks anything; a run that plans parts from such a table fails. */
function refused(table: PartsTable): boolean {
  const problems = tableProblemsOf(
    launchesOf(REPOSITORY_ROOT),
    table,
    suiteFilesIn(REPOSITORY_ROOT),
  );
  for (const problem of problems) {
    console.error(`acceptance-parts: ${problem}`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
  return problems.length > 0;
}

if (isMainModule(import.meta.url)) {
  const commandArguments = process.argv.slice(2);
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  if (commandArguments[0] === '--check') {
    const lacking = refused(table);
    const drift = driftOf(
      table,
      commandArguments.slice(1).map(logFile => readFileSync(logFile, 'utf8')),
    );
    for (const line of drift) {
      console.error(`acceptance-parts: ${line}`);
    }
    if (lacking || drift.length > 0) {
      process.exitCode = 1;
    }
  } else if (
    commandArguments.length === 1 &&
    commandArguments[0] === '--matrix'
  ) {
    if (!refused(table)) {
      console.log(
        JSON.stringify(
          partsOfTable(
            launchesOf(REPOSITORY_ROOT),
            table,
            suiteFilesIn(REPOSITORY_ROOT),
          ),
        ),
      );
    }
  } else if (
    (commandArguments.length === 2 || commandArguments.length === 3) &&
    commandArguments[0] === '--platform-groups'
  ) {
    const target = platformTargetOf(commandArguments[2] ?? '');
    const hostless = hostlessGroupProblem(
      String(commandArguments[1]),
      launchesOf(REPOSITORY_ROOT),
    );
    if (typeof target === 'string') {
      console.error(`acceptance-parts: ${target}`);
      process.exitCode = 2;
    } else if (hostless !== undefined) {
      console.error(`acceptance-parts: ${hostless}`);
      process.exitCode = 1;
    } else if (!refused(table)) {
      console.log(
        JSON.stringify(
          platformGroupsOf(
            String(commandArguments[1]),
            launchesOf(REPOSITORY_ROOT),
            table,
            suiteFilesIn(REPOSITORY_ROOT),
            target,
          ),
        ),
      );
    }
  } else if (
    commandArguments.length > 1 &&
    commandArguments[0] === '--refresh'
  ) {
    const refreshed = refreshedTable(
      table,
      commandArguments.slice(1).map(file => readFileSync(file, 'utf8')),
    );
    writeFileSync(
      PARTS_TABLE,
      await format(JSON.stringify(refreshed), {
        ...(await resolveConfig(PARTS_TABLE)),
        filepath: PARTS_TABLE,
      }),
    );
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}
