/**
 * @fileoverview The shutdown helper's `docker` runs: each is bounded, so that a `docker` that hangs ends, and the
 * pending work that waits on it, which bounds the helper's end, ends with it.
 */

import type {execFile} from 'node:child_process';
import {inheritedEnvironment} from 'lib-helper';
import type {EngineCoordinates} from './protocol.ts';

/** What a `docker` run gave: its exit status, undefined when it could not start or was killed, and its standard output. */
export interface DockerResult {
  status: number | undefined;
  stdout: string;
  /** Set when the run was killed because it took longer than its bound; its status is then undefined. */
  timedOut?: true;
}

/** The longest one `docker` run may take: `docker stop`'s ten seconds of grace, and a margin. */
export const DOCKER_TIMEOUT_MILLISECONDS = 30_000;

/**
 * The registry's `docker` runs through `execute`, with the engine's environment added to the helper's. The result is
 * never a rejection; a run the timeout killed says so.
 */
export function runDockerOf(
  execute: typeof execFile,
  timeoutMilliseconds = DOCKER_TIMEOUT_MILLISECONDS,
): (
  engine: EngineCoordinates,
  argv: readonly string[],
) => Promise<DockerResult> {
  return (engine, argv) =>
    new Promise<DockerResult>(resolve => {
      execute(
        engine.dockerPath,
        [...argv],
        {
          env: {...inheritedEnvironment(process.env), ...engine.environment},
          timeout: timeoutMilliseconds,
          killSignal: 'SIGKILL',
        },
        (failure, stdout) => {
          if (failure?.killed === true) {
            resolve({status: undefined, stdout, timedOut: true});
            return;
          }
          resolve({
            status:
              failure === null
                ? 0
                : typeof failure.code === 'number'
                  ? failure.code
                  : undefined,
            stdout,
          });
        },
      );
    });
}
