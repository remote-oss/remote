/**
 * @fileoverview launch-logs: keeps the files of an acceptance run's folder that say what each window did, for the
 * platform workflow's runs (#5035): each window's agent events (`<label>/agent/<window>.events.jsonl`), the main log
 * of each start of an editor (`main.log` below its logs folder), each launch's console output, its rows' results
 * among it (`<label>.console.txt`, #5806), and each window's Remote - SSH output channel, ssh's own lines among it
 * (`<n>-Remote - SSH.log` below the window's `output_logging_<time>` folder, #5817), and nothing else of the folder.
 * The console output is kept for a job whose own log never reaches GitHub. The channel holds no secret: the extension
 * masks the connection token and every answer to a prompt in it, as it does for a log a user shares.
 *
 * With LOGS_FOLDER_VARIABLE set, a run copies them before it removes its folder (tools/acceptance.ts). A run that its
 * job's time limit ends removes nothing, and this program copies them from the folders it left:
 *
 *   node tools/launch-logs.ts <folder>    copies the files of each folder the job's run left into <folder>
 */

import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
} from 'node:fs';
import path from 'node:path';
import {runFoldersOf} from './acceptance-helper-stop.ts';
import {acceptanceRunId, runFolderBase} from './acceptance-run.ts';
import {isMainModule, messageOf} from './repository.ts';

/** The variable that names the folder a run copies its agent events and main logs into. */
export const LOGS_FOLDER_VARIABLE = 'REMOTE_OSS_LOGS_FOLDER';

/** What a copy of a run folder's files did: the files it copied and those it could not, each with its reason. */
export interface KeptLogs {
  copied: string[];
  failed: string[];
}

/**
 * `file`, a path below a run folder, with each character upload-artifact refuses in a path (`"`, `:`, `<`, `>`, `|`,
 * `*`, `?`, CR and LF) written as `%` and its two hex digits, so a window named `${containerEnv:M}` has its events kept
 * as `${containerEnv%3AM}.events.jsonl` and the upload does not fail the job (#5328). Its separators are kept.
 */
export function uploadableName(file: string): string {
  return file.replace(
    /["*:<>?|\r\n]/gu,
    character =>
      `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );
}

/** The end of the name of a launch's console output in its run folder. */
const CONSOLE_SUFFIX = '.console.txt';

/**
 * The name of the file the editor writes a window's Remote - SSH output channel to: the channel's place among the
 * window's channels, then its name ([oss] src/vs/workbench/api/common/extHostOutput.ts).
 */
const SSH_CHANNEL_FILE = /^\d+-Remote - SSH\.log$/u;

/**
 * Whether a file of a run folder is kept: a window's agent events, an editor's main log, a launch's console output or
 * a window's Remote - SSH output channel.
 */
function keptFile(name: string): boolean {
  return (
    name === 'main.log' ||
    name.endsWith('.events.jsonl') ||
    name.endsWith(CONSOLE_SUFFIX) ||
    SSH_CHANNEL_FILE.test(name)
  );
}

/** The file of `runFolder` that holds the console output of the launch `label`, every attempt of it in turn. */
export function consoleFileOf(runFolder: string, label: string): string {
  return path.join(runFolder, `${label}${CONSOLE_SUFFIX}`);
}

/**
 * The echo of a launch's output as it arrives: each chunk goes to `write`, the job's log, and is appended to the
 * launch's console file in `runFolder`. A run with no folder keeps no file. A chunk the file cannot take is said once
 * through `report`, and the echo goes on writing to the job's log alone, so the launch's result stays its rows'.
 */
export function consoleEcho(
  runFolder: string,
  label: string,
  write: (chunk: string) => void = chunk => {
    process.stdout.write(chunk);
  },
  report: (line: string) => void = line => {
    console.log(line);
  },
): (chunk: string) => void {
  let file = runFolder === '' ? undefined : consoleFileOf(runFolder, label);
  return chunk => {
    write(chunk);
    if (file === undefined) {
      return;
    }
    try {
      appendFileSync(file, chunk);
    } catch (error) {
      report(
        `launch-logs: ${file} keeps no more of the launch's output: ${messageOf(error)}`,
      );
      file = undefined;
    }
  };
}

/**
 * Copies the agent events and main logs of `runFolder` into `<kept>/<the run folder's name>`, each at its path below the
 * run folder, as uploadableName writes it; each is named as the run wrote it. A file that cannot be copied is named
 * with its reason, and the others are still copied. A run folder that is gone copies nothing.
 */
export function keepRunLogs(runFolder: string, kept: string): KeptLogs {
  const outcome: KeptLogs = {copied: [], failed: []};
  if (!existsSync(runFolder)) {
    return outcome;
  }
  const files = readdirSync(runFolder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && keptFile(entry.name))
    .map(entry =>
      path.relative(runFolder, path.join(entry.parentPath, entry.name)),
    )
    .sort();
  for (const file of files) {
    const target = path.join(
      kept,
      path.basename(runFolder),
      uploadableName(file),
    );
    try {
      mkdirSync(path.dirname(target), {recursive: true});
      copyFileSync(path.join(runFolder, file), target);
      outcome.copied.push(file);
    } catch (error) {
      outcome.failed.push(`${file}: ${messageOf(error)}`);
    }
  }
  return outcome;
}

/**
 * Keeps the agent events and main logs of `runFolder` in `kept` when it names a folder, and prints how many it kept
 * and each it could not. It never throws, so the clean-up that follows still runs and the run's exit code stays its
 * rows'.
 */
export function reportRunLogs(
  runFolder: string,
  kept: string | undefined,
  report: (line: string) => void = line => {
    console.log(line);
  },
): void {
  if (kept === undefined || kept === '') {
    return;
  }
  let outcome: KeptLogs;
  try {
    outcome = keepRunLogs(runFolder, kept);
  } catch (error) {
    report(
      `launch-logs: nothing of ${runFolder} was kept: ${messageOf(error)}`,
    );
    return;
  }
  report(
    `launch-logs: kept ${String(outcome.copied.length)} files of ${runFolder} in ${kept}`,
  );
  for (const failure of outcome.failed) {
    report(`launch-logs: not kept: ${failure}`);
  }
}

/**
 * Keeps the agent events and main logs of each folder the run `runId` left under `base`, as a run its job's time
 * limit ended leaves its folder, in `kept`; prints what it kept, or that the run left no folder.
 */
export function keepLeftoverLogs(
  base: string,
  runId: string,
  kept: string,
  report: (line: string) => void = line => {
    console.log(line);
  },
): void {
  const folders = existsSync(base) ? runFoldersOf(base, runId) : [];
  if (folders.length === 0) {
    report(`launch-logs: run ${runId} left no folder in ${base}`);
  }
  for (const folder of folders) {
    reportRunLogs(folder, kept, report);
  }
}

if (isMainModule(import.meta.url)) {
  const kept = process.argv[2] ?? '';
  if (kept === '') {
    console.error('usage: node tools/launch-logs.ts <folder>');
    process.exitCode = 2;
  } else {
    keepLeftoverLogs(
      runFolderBase(),
      acceptanceRunId(process.env, process.pid),
      kept,
    );
  }
}
