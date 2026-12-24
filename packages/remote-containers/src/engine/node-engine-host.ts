/**
 * @fileoverview The Docker CLI over `child_process.spawn`, with no shell: the only module that starts a `docker`
 * process.
 */

import {
  type ChildProcessByStdio,
  spawn as spawnProcess,
} from 'node:child_process';
import {tmpdir} from 'node:os';
import type {Readable, Writable} from 'node:stream';
import {spawnDirectoryOf} from 'lib-host';
import type {
  EngineHost,
  EngineOptions,
  EngineProcess,
  EngineSpawn,
} from './engine-host.ts';
import {spawnedEngineHost} from './engine-runs.ts';

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

/** The process as the port shows it. */
function processOf(child: Child): EngineProcess {
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    exited: new Promise(resolve => {
      child.once('close', (code: number | null) => {
        resolve(code ?? undefined);
      });
    }),
    kill: () => {
      child.kill('SIGTERM');
    },
  };
}

/**
 * The `docker` at `dockerPath` over `child_process.spawn` (`start`), which runs it without a shell. A program the
 * platform refuses to start that way, such as a `.cmd` file on Windows, for which Node throws EINVAL at once, fails the
 * spawn as a missing program's start does. A run that names a working directory starts in it, except on Windows, in a
 * folder it cannot be started in (a segment ending in a dot or a space, or a path too long), where it starts in
 * `temporary`.
 */
export function nodeEngineHost(
  dockerPath: string,
  start: typeof spawnProcess = spawnProcess,
  platform: NodeJS.Platform = process.platform,
  temporary: string = tmpdir(),
): EngineHost {
  function spawn(
    argv: readonly string[],
    options: EngineOptions,
  ): Promise<EngineSpawn> {
    return new Promise(resolve => {
      let child: Child;
      try {
        child = start(dockerPath, [...argv], {
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {...process.env, ...options.environment},
          ...(options.workingDirectory === undefined
            ? {}
            : {
                cwd:
                  spawnDirectoryOf(
                    options.workingDirectory,
                    platform,
                    temporary,
                  ).cwd ?? options.workingDirectory,
              }),
        });
      } catch (refused) {
        resolve({kind: 'failed', detail: (refused as Error).message});
        return;
      }
      child.once('error', error => {
        resolve({kind: 'failed', detail: error.message});
      });
      child.once('spawn', () => {
        function terminate(): void {
          child.kill('SIGTERM');
        }
        if (options.cancellation.aborted) {
          terminate();
        }
        options.cancellation.addEventListener('abort', terminate, {
          once: true,
        });
        resolve({kind: 'spawned', process: processOf(child)});
      });
    });
  }

  return spawnedEngineHost(spawn);
}
