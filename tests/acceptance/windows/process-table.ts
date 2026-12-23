/**
 * @fileoverview The host's processes as the rows that look for the shutdown helper and the editor read them on
 * Windows, which has neither `pgrep` nor `/proc`: one read of the process table with each process's command line, and
 * what the rows ask of it. It imports nothing from the harness or the editor, so that the tools project can test it.
 */

import {execFileSync} from 'node:child_process';
import type {Command} from './process-control.ts';

/** A process of the host's table. */
export interface HostProcess {
  processId: string;
  parentId: string;
  commandLine: string;
  /** When the process began, as an ISO time in UTC; empty when the host gives none. */
  created: string;
}

/** The PowerShell that lists the host's processes on Windows as one JSON array of their ids, parents and command lines. */
const TABLE_SCRIPT =
  "ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine, @{Name='CreationDate'; Expression={if ($_.CreationDate) {$_.CreationDate.ToUniversalTime().ToString('o')} else {$null}}})";

/** The command that reads the host's process table with the command lines on Windows. */
export function hostProcessTableCommand(): Command {
  return {
    program: 'powershell.exe',
    programArguments: ['-NoProfile', '-Command', TABLE_SCRIPT],
  };
}

/** The command as a line, for a failed read to name it. */
export function lineOf(command: Command): string {
  return [command.program, ...command.programArguments].join(' ');
}

/** What `command` prints, read whole; a command that cannot start or that fails throws, naming it. */
export function commandOutput(command: Command): string {
  try {
    return execFileSync(command.program, command.programArguments, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (caught) {
    throw new Error(`\`${lineOf(command)}\` failed: ${String(caught)}`, {
      cause: caught,
    });
  }
}

/** What an entry of the table's JSON must hold. */
interface TableEntry {
  ProcessId: number;
  ParentProcessId: number;
  CommandLine: string | null;
  CreationDate: string | null;
}

function isEntry(value: unknown): value is TableEntry {
  const entry = value as Partial<TableEntry> | null;
  return (
    typeof entry === 'object' &&
    entry !== null &&
    Number.isInteger(entry.ProcessId) &&
    Number.isInteger(entry.ParentProcessId) &&
    (typeof entry.CommandLine === 'string' || entry.CommandLine === null) &&
    (typeof entry.CreationDate === 'string' || entry.CreationDate === null)
  );
}

/**
 * The processes of the table `output` that `command` printed. A table that is empty, is not JSON or has an entry
 * without a process id fails naming the command, never reads as no process: the host always runs some.
 */
export function parseProcessTable(
  output: string,
  command: Command,
): HostProcess[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new Error(
      `the process table of \`${lineOf(command)}\` is not JSON: ${JSON.stringify(output.slice(0, 200))}`,
    );
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isEntry)) {
    throw new Error(
      `the process table of \`${lineOf(command)}\` is not a list of processes: ${JSON.stringify(output.slice(0, 200))}`,
    );
  }
  return parsed.map(entry => ({
    processId: String(entry.ProcessId),
    parentId: String(entry.ParentProcessId),
    commandLine: entry.CommandLine ?? '',
    created: entry.CreationDate ?? '',
  }));
}

/**
 * The command that lists this machine's processes with their parents and command lines: the process table on Windows,
 * elsewhere `ps` over the processes `selection` picks, every process unless a row picks its own (athena's ruling on
 * #5197, Q5).
 */
export function clientProcessCommand(
  platform: NodeJS.Platform,
  selection: readonly string[] = ['-e'],
): Command {
  return platform === 'win32'
    ? hostProcessTableCommand()
    : {
        program: 'ps',
        programArguments: [...selection, '-o', 'pid=,ppid=,args='],
      };
}

/**
 * The processes of `output`, which `command` printed on `platform`: the table's JSON on Windows, which fails as
 * parseProcessTable fails, and elsewhere the `pid ppid args` lines of `ps`, which give no start time.
 */
export function clientProcessesOf(
  output: string,
  command: Command,
  platform: NodeJS.Platform,
): HostProcess[] {
  if (platform === 'win32') {
    return parseProcessTable(output, command);
  }
  return output.split('\n').flatMap(line => {
    const [, processId, parentId, commandLine] =
      /^\s*(\d+)\s+(\d+) (.*)$/u.exec(line) ?? [];
    return processId === undefined ||
      parentId === undefined ||
      commandLine === undefined
      ? []
      : [{processId, parentId, commandLine, created: ''}];
  });
}

/**
 * The arguments of the command line `commandLine`, split as Windows splits one: at spaces and tabs outside double
 * quotes, which group a part and are dropped; backslashes are themselves except before a quote, where each pair is one
 * backslash and one left over makes the quote a character of the argument.
 */
export function commandArgumentsOf(commandLine: string): string[] {
  const found: string[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  let backslashes = 0;
  for (const character of commandLine) {
    if (character === '\\') {
      backslashes += 1;
      started = true;
    } else if (character === '"') {
      current += '\\'.repeat(Math.floor(backslashes / 2));
      if (backslashes % 2 === 1) {
        current += '"';
      } else {
        quoted = !quoted;
      }
      backslashes = 0;
      started = true;
    } else {
      current += '\\'.repeat(backslashes);
      backslashes = 0;
      if ((character === ' ' || character === '\t') && !quoted) {
        if (started) {
          found.push(current);
        }
        current = '';
        started = false;
      } else {
        current += character;
        started = true;
      }
    }
  }
  current += '\\'.repeat(backslashes);
  return started ? [...found, current] : found;
}

/** Whether `argument`, the first argument of a command, runs `program`: its last path part in either slash form, with or without `.exe`, in any case. */
export function runsProgram(argument: string, program: string): boolean {
  const name = argument.split(/[\\/]/u).pop() ?? '';
  return name.toLowerCase().replace(/\.exe$/u, '') === program;
}

/** `text` as a command line is compared: without quotes, in lower case, since Windows paths ignore case. */
function comparable(text: string): string {
  return text.replaceAll('"', '').toLowerCase();
}

/** The ids of the processes of `table` that run the shutdown helper's script. */
export function helperIdsIn(table: readonly HostProcess[]): string[] {
  return table
    .filter(each => each.commandLine.includes('shutdown-helper.js'))
    .map(each => each.processId);
}

/** The ids of the processes of `table` that are an editor's main process on the user data folder `userData`: its processes that are no helpers of the editor. */
export function editorMainIdsIn(
  table: readonly HostProcess[],
  userData: string,
): string[] {
  const wanted = comparable(`--user-data-dir=${userData}`);
  return table
    .filter(
      each =>
        comparable(each.commandLine).includes(wanted) &&
        !each.commandLine.includes('--type='),
    )
    .map(each => each.processId);
}

/** Whether `parent` can be the creator of `child`: it began no later than the child, or one of them has no date. */
function createdBefore(parent: HostProcess, child: HostProcess): boolean {
  return !(Date.parse(parent.created) > Date.parse(child.created));
}

/**
 * The ids from `processId` up through its parents to the first parent the table does not hold, `processId` first, and
 * the ids the walk stopped at because they are reused. A Windows process keeps the id of its creator after the creator
 * has ended, so the chain stops at a parent the table no longer holds; and at a parent that began after its child, which
 * is another process that the host gave the id of the creator.
 */
export function chainIn(
  table: readonly HostProcess[],
  processId: string,
): {chain: string[]; reused: string[]} {
  const chain: string[] = [];
  const reused: string[] = [];
  let found = table.find(each => each.processId === processId);
  while (found !== undefined && !chain.includes(found.processId)) {
    chain.push(found.processId);
    const child = found;
    found = table.find(each => each.processId === child.parentId);
    if (found !== undefined && !createdBefore(found, child)) {
      reused.push(found.processId);
      found = undefined;
    }
  }
  return {chain, reused};
}

/** What the processes `processIds` are in `table`, one line each: the id, the parent's id and the command line, or that the process is gone. */
export function describedIn(
  table: readonly HostProcess[],
  processIds: readonly string[],
): string {
  return processIds
    .map(processId => {
      const found = table.find(each => each.processId === processId);
      return found === undefined
        ? `${processId} gone`
        : `${processId} ${found.parentId} ${found.commandLine}`;
    })
    .join('; ');
}

/** Whether `caught` is the exit of `pgrep` that says no process matched (code 1), which is not a failed read. */
export function pgrepFoundNone(caught: unknown): boolean {
  return (caught as {code?: unknown} | null)?.code === 1;
}
