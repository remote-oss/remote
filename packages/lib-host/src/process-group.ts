/**
 * @fileoverview Ending what a client process started: on POSIX the client leads a process group, which gets SIGTERM and,
 * two seconds later, SIGKILL; on Windows the client's process tree is ended with `taskkill /T /F`.
 */

import {spawn, type SpawnOptions} from 'node:child_process';
import type {EventEmitter} from 'node:events';
import {sep} from 'node:path';
import {systemProgramPath} from './program-path.ts';

/** How long a process group has to end on SIGTERM before it gets SIGKILL. */
export const GROUP_GRACE_MILLISECONDS = 2000;

/** What ending a group does to the system, which a row replaces. */
export interface GroupSystem {
  /** Whether a client leads a process group of its own, which only a POSIX system has. */
  posix: boolean;
  /** Sends `signal` to the group `leader` leads; a group that is gone is no failure. */
  signalGroup(leader: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** Ends the process tree of `leader` and all it started. */
  killTree(leader: number): void;
  /** Runs `action` after `milliseconds` without keeping the process alive. */
  later(action: () => void, milliseconds: number): void;
}

/** What starts a program with its arguments and options, as `spawn` does. */
export type StartProgram = (
  program: string,
  argumentList: readonly string[],
  options: SpawnOptions,
) => EventEmitter;

/** Starts `taskkill`, by its absolute path under the system folder, for the process tree of `leader`, through `start`. */
export function startTaskkill(
  leader: number,
  start: StartProgram = spawn,
): EventEmitter {
  return start(
    systemProgramPath('taskkill.exe', process.env),
    ['/pid', String(leader), '/T', '/F'],
    {
      stdio: 'ignore',
      windowsHide: true,
    },
  );
}

/** Ends the client `leader` alone, which a tree kill that could not start falls back to; a client that is gone is no failure. */
export function killClientAlone(
  leader: number,
  kill: (processId: number) => unknown = processId => process.kill(processId),
): void {
  try {
    kill(leader);
  } catch {
    // The client is already gone.
  }
}

/**
 * The tree kill over `start`, which starts `taskkill` for a client: when it cannot start, `killAlone` ends the client
 * itself, as the tree kill would have.
 */
export function treeKillerOver(
  start: (leader: number) => EventEmitter,
  killAlone: (leader: number) => void,
): (leader: number) => void {
  return leader => {
    start(leader).once('error', () => {
      killAlone(leader);
    });
  };
}

/** The system of this Node.js process; the path separator tells the platform. */
export const NODE_GROUP_SYSTEM: GroupSystem = {
  posix: sep === '/',
  signalGroup: (leader, signal) => {
    try {
      process.kill(-leader, signal);
    } catch {
      // The group is already gone.
    }
  },
  killTree: treeKillerOver(startTaskkill, killClientAlone),
  later: (action, milliseconds) => {
    setTimeout(action, milliseconds).unref();
  },
};

/**
 * Ends every process `leader` started while it runs: its group on POSIX, which is what a client's own children
 * (ProxyCommand, ProxyJump) are in, and on Windows its process tree, `leader` included, which only a running parent can
 * give.
 */
export function endProcessGroup(
  leader: number | undefined,
  system: GroupSystem = NODE_GROUP_SYSTEM,
): void {
  if (leader === undefined) {
    return;
  }
  if (!system.posix) {
    system.killTree(leader);
    return;
  }
  system.signalGroup(leader, 'SIGTERM');
  // The SIGKILL is scheduled whether or not the group is still there: a signal to a gone group is no failure.
  system.later(() => {
    system.signalGroup(leader, 'SIGKILL');
  }, GROUP_GRACE_MILLISECONDS);
}

/**
 * Ends what `leader` left behind once it has exited: its group on POSIX, where a group's id stays reserved while any
 * member lives. On Windows it does nothing: an exited client's process id may be another process's now.
 */
export function reapProcessGroup(
  leader: number | undefined,
  system: GroupSystem = NODE_GROUP_SYSTEM,
): void {
  if (system.posix) {
    endProcessGroup(leader, system);
  }
}
