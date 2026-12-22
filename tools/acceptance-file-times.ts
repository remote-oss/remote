/**
 * @fileoverview acceptance-file-times: mocha's default reporter that also prints, when the run ends, how long each test
 * file took, from the start of its first suite to the end of its last, hooks included:
 *
 *     acceptance: file <suite folder>/<file> <seconds>
 *
 * Each failed row or hook also prints `acceptance: failed <suite folder>/<file>: <title>: <message>` as it fails, so the
 * reason survives a part cut at its time limit before the summary. The plain launches run with it, so a run's log holds
 * the minutes the parts table is made from. When
 * REMOTE_OSS_ACCEPTANCE_OUTCOME names a file, it also writes the run's outcome there at its end: each failed row or hook
 * with its message, each passed row, and that the run ended (tools/known-reds.ts reads it). On a GitHub runner, a file
 * whose time is drift against its entry in tools/acceptance-parts.json (more than twice it) also gets a warning
 * annotation, never a failure, so the drift shows in the same run (#4406).
 */

import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import Mocha from 'mocha';
import type {PartsTable} from './acceptance-parts.ts';
import {drifted, PARTS_TABLE} from './acceptance-weights.ts';
import {
  OUTCOME_VARIABLE,
  type LaunchOutcome,
  type OutcomeRow,
} from './known-reds.ts';

const {
  constants: {
    EVENT_RUN_END,
    EVENT_SUITE_BEGIN,
    EVENT_SUITE_END,
    EVENT_TEST_FAIL,
    EVENT_TEST_PASS,
  },
} = Mocha.Runner;

/** The row `runnable` is, by its file (suite folder and name) and its own title. */
export function outcomeRowOf(runnable: Mocha.Runnable): OutcomeRow {
  const file = runnable.file ?? '';
  return {
    file: `${path.basename(path.dirname(file))}/${path.basename(file)}`,
    title: runnable.title,
  };
}

/** What failed a runnable, whole: an error's message, a string as it is, anything else as JSON. */
function textOf(failure: unknown): string {
  return failure instanceof Error
    ? failure.message
    : typeof failure === 'string'
      ? failure
      : JSON.stringify(failure);
}

/** The first line of what failed `runnable`. */
function firstLineOf(failure: unknown): string {
  return textOf(failure).split('\n')[0] ?? '';
}

/**
 * The line a failed row or hook prints at once, before the run goes on: its file, its title and its whole message, so a
 * part cut at its time limit before mocha's summary still says why each of its rows failed (#2901).
 */
export function failedLine(runnable: Mocha.Runnable, failure: unknown): string {
  const {file, title} = outcomeRowOf(runnable);
  return `acceptance: failed ${file}: ${title}: ${textOf(failure)}`;
}

/** The variable that names the launch whose rows the run is, for its entry in the parts table. */
export const LAUNCH_VARIABLE = 'REMOTE_OSS_ACCEPTANCE_LAUNCH';

/** Seconds as the parts table's minutes, to one decimal. */
function minutesOf(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

/** The warning annotation of a file or launch whose `measured` minutes are drift against its entry of `stated`. */
function warningOf(what: string, measured: number, stated: number): string {
  return `::warning title=acceptance-parts weight::${what} took ${String(measured)} minutes against its entry of ${String(stated)} in tools/acceptance-parts.json, more than twice: refresh it (#4406)`;
}

/**
 * The warning annotations of a run's file times against the launch's entry in the parts table: one for each file whose
 * minutes are drift against its own entry, or one for the launch when the table gives it a single entry and the files
 * add up to drift against it. None off a GitHub runner, without the launch's name, or for a file without an entry
 * (#4406).
 */
export function driftWarningsOf(
  environment: Readonly<Record<string, string | undefined>>,
  table: PartsTable,
  seconds: ReadonlyMap<string, number>,
): string[] {
  const label = environment[LAUNCH_VARIABLE];
  if (
    environment.GITHUB_ACTIONS !== 'true' ||
    label === undefined ||
    label === ''
  ) {
    return [];
  }
  const entry = table.minutes[label];
  if (typeof entry === 'number') {
    const measured = minutesOf(
      [...seconds.values()].reduce((total, value) => total + value, 0),
    );
    return drifted(entry, measured) ? [warningOf(label, measured, entry)] : [];
  }
  return [...seconds].flatMap(([file, total]) => {
    const name = path.basename(file);
    const stated = entry?.[name];
    const measured = minutesOf(total);
    return stated !== undefined && drifted(stated, measured)
      ? [warningOf(`${label}/${name}`, measured, stated)]
      : [];
  });
}

/** The parts table, or none when it cannot be read: a warning is never worth a failed run. */
function partsTable(): PartsTable | undefined {
  try {
    return JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  } catch {
    return undefined;
  }
}

/** The line of one file: its suite folder and name, and its seconds to one decimal. */
export function fileTimeLine(file: string, seconds: number): string {
  return `acceptance: file ${path.basename(path.dirname(file))}/${path.basename(file)} ${seconds.toFixed(1)}`;
}

/** Mocha's default report, and the time of each file of the run's top-level suites. */
class FileTimes extends Mocha.reporters.Spec {
  /** Reports `runner`'s run as the default reporter does, and keeps each file's time for the end. */
  constructor(runner: Mocha.Runner, options?: Mocha.MochaOptions) {
    super(runner, options);
    const started = new Map<string, number>();
    const seconds = new Map<string, number>();
    runner.on(EVENT_SUITE_BEGIN, (suite: Mocha.Suite) => {
      if (suite.file !== undefined && suite.parent?.root === true) {
        started.set(suite.file, performance.now());
      }
    });
    runner.on(EVENT_SUITE_END, (suite: Mocha.Suite) => {
      const begun =
        suite.file === undefined ? undefined : started.get(suite.file);
      if (
        suite.file !== undefined &&
        begun !== undefined &&
        suite.parent?.root === true
      ) {
        seconds.set(
          suite.file,
          (seconds.get(suite.file) ?? 0) + (performance.now() - begun) / 1000,
        );
      }
    });
    const outcome: LaunchOutcome = {ended: false, failures: [], passes: []};
    runner.on(EVENT_TEST_PASS, (test: Mocha.Test) => {
      outcome.passes.push(outcomeRowOf(test));
    });
    runner.on(EVENT_TEST_FAIL, (runnable: Mocha.Runnable, failure: unknown) => {
      console.log(failedLine(runnable, failure));
      outcome.failures.push({
        ...outcomeRowOf(runnable),
        kind:
          (runnable as Mocha.Hook | Mocha.Test).type === 'hook'
            ? 'hook'
            : 'test',
        message: firstLineOf(failure),
      });
    });
    runner.once(EVENT_RUN_END, () => {
      for (const [file, total] of seconds) {
        console.log(fileTimeLine(file, total));
      }
      const table =
        process.env.GITHUB_ACTIONS === 'true' ? partsTable() : undefined;
      for (const warning of table === undefined
        ? []
        : driftWarningsOf(process.env, table, seconds)) {
        console.log(warning);
      }
      const outcomeFile = process.env[OUTCOME_VARIABLE];
      if (outcomeFile !== undefined && outcomeFile !== '') {
        writeFileSync(outcomeFile, JSON.stringify({...outcome, ended: true}));
      }
    });
  }
}

// Mocha takes a reporter as the module's value: `require` of this module gives the class.
export {FileTimes as 'module.exports'};
