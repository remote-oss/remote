/**
 * @fileoverview What the killed-window rows need of the host's processes, which Linux answers from `/proc` and a signal
 * and Windows from its process table and `taskkill`: whether a process has ended, the table of parents, and the kill.
 */

import {statSync} from 'node:fs';

/** The two ways to look at a process: its `/proc` folder, and a signal 0 that kills nothing. */
export interface ProcessProbes {
  procExists(processId: number): boolean;
  signal(processId: number): void;
}

const HOST_PROBES: ProcessProbes = {
  procExists: processId => {
    try {
      statSync(`/proc/${String(processId)}`);
      return true;
    } catch {
      return false;
    }
  },
  signal: processId => {
    process.kill(processId, 0);
  },
};

/**
 * Whether the process `processId` has ended: on Windows and macOS when a signal 0 finds no such process (a
 * process that answers `EPERM` runs, only not as this user), elsewhere when its `/proc` folder is gone.
 */
export function processIsGone(
  processId: number,
  platform: string = process.platform,
  probes: ProcessProbes = HOST_PROBES,
): boolean {
  if (platform !== 'win32' && platform !== 'darwin') {
    return !probes.procExists(processId);
  }
  try {
    probes.signal(processId);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'EPERM';
  }
}

/** A program to run and its arguments. */
export interface Command {
  program: string;
  programArguments: string[];
}

/** The PowerShell that lists the host's processes on Windows as `<id> <parent id>` lines. */
const WINDOWS_TABLE =
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';

/** The command that lists the processes and their parents on Windows. */
export function processTableCommand(): Command {
  return {
    program: 'powershell.exe',
    programArguments: ['-NoProfile', '-Command', WINDOWS_TABLE],
  };
}

/**
 * The command that kills the process `processId` on Windows: `taskkill /PID <id> /F`, so that the processes it started
 * are left to the rest of the system, and with `tree` also `/T`, which ends the whole tree under it.
 */
export function killCommandOf(processId: number, tree = false): Command {
  return {
    program: 'taskkill',
    programArguments: [
      '/PID',
      String(processId),
      ...(tree ? ['/T'] : []),
      '/F',
    ],
  };
}

/** What a window's pid files say: no process recorded, one still running, or every recorded process ended. */
export type RecordedProcessState = 'none' | 'live' | 'ended';

/** The state of the processes a window recorded, `undefined` when it recorded none. */
export function recordedStateOf(
  recorded: ReadonlyArray<{live: boolean}> | undefined,
): RecordedProcessState {
  if (recorded === undefined) {
    return 'none';
  }
  return recorded.some(each => each.live) ? 'live' : 'ended';
}
