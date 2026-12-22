/**
 * @fileoverview The process port on Node.js: a child process with piped standard streams, started with exactly the
 * environment it is given, and on POSIX as the leader of its own process group, which ends with it. A client that is to
 * outlive the extension host is detached on every platform.
 */

import {
  spawn,
  type SpawnOptionsWithStdioTuple,
  type StdioPipe,
} from 'node:child_process';
import {
  endProcessGroup,
  type GroupSystem,
  NODE_GROUP_SYSTEM,
  reapProcessGroup,
  STDIO_DRAIN_MILLISECONDS,
} from 'lib-host';
import type {
  ProcessHandle,
  ProcessSpawner,
  ProcessSpecification,
} from './ports.ts';

/**
 * The spawner over `system`, which ends the groups and trees of the clients it starts. A start rejects with the
 * system's error, which carries a code, when the client cannot start.
 */
export function createNodeProcessSpawner(system: GroupSystem): ProcessSpawner {
  return (specification: ProcessSpecification) =>
    spawnClient(specification, system);
}

/** The options a client is spawned with under `system`. */
export function spawnOptionsOf(
  specification: ProcessSpecification,
  system: GroupSystem,
): SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe> {
  return {
    env: {...specification.environment},
    ...(specification.cwd === undefined ? {} : {cwd: specification.cwd}),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    // On POSIX the client leads its own process group, so ending the group ends what it started. A process that is to
    // outlive the extension host is detached on Windows too, where a child that is not is held by a job that ends it
    // with the host.
    detached: system.posix || specification.outlivesHost === true,
  };
}

function spawnClient(
  specification: ProcessSpecification,
  system: GroupSystem,
): Promise<ProcessHandle> {
  return new Promise<ProcessHandle>((resolve, reject) => {
    const child = spawn(
      specification.program,
      [...specification.programArguments],
      spawnOptionsOf(specification, system),
    );
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    // The system's error carries its code and message, which is what a StartError is.
    child.once('error', reject);
    child.once('spawn', () => {
      // A write to a closed pipe is reported through the process's exit, not as an unhandled error.
      child.stdin.on('error', () => undefined);
      const exitListeners: Array<(status: number | undefined) => void> = [];
      let exited = false;
      let drain: NodeJS.Timeout | undefined;
      function releaseStreams(): void {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      }
      function settle(status: number | null): void {
        clearTimeout(drain);
        if (exited) {
          return;
        }
        exited = true;
        for (const listener of exitListeners) {
          listener(status ?? undefined);
        }
      }
      child.once('exit', (status: number | null) => {
        reapProcessGroup(child.pid, system);
        drain = setTimeout(() => {
          settle(status);
          releaseStreams();
        }, STDIO_DRAIN_MILLISECONDS);
      });
      child.once('close', settle);
      resolve({
        ...(child.pid === undefined ? {} : {processId: child.pid}),
        onOutput: listener => child.stdout.on('data', listener),
        onError: listener => child.stderr.on('data', listener),
        onExit: listener => {
          exitListeners.push(listener);
        },
        write: data =>
          new Promise<void>(resolve => {
            // The callback runs once the data is flushed or the pipe has failed; a failure shows in the exit.
            child.stdin.write(data, () => {
              resolve();
            });
          }),
        endInput: () => child.stdin.end(),
        kill: () => {
          // A Windows client is ended by the tree kill while it runs, which a kill before it would defeat.
          if (system.posix) {
            child.kill();
          }
          endProcessGroup(child.pid, system);
          releaseStreams();
        },
      });
    });
  });
}

/** Starts a client process on Node.js. */
export const nodeProcessSpawner = createNodeProcessSpawner(NODE_GROUP_SYSTEM);
