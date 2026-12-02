/**
 * @fileoverview The shutdown helper: a program of its own that every window of the editor instance shares. It keeps
 * the connections the windows tell it about and, ten seconds after the last connection to a container ends, stops the
 * container when no other connection uses it. The extension starts it detached, so it outlives the window that started
 * it; it loads nothing of the editor.
 */

import {execFile} from 'node:child_process';
import {
  helperParameters,
  inheritedEnvironment,
  nodeTimer,
  runHelper,
} from 'lib-helper';
import {helperLogLine, NODE_LOG_FILES} from '../shutdown/helper-log.ts';
import {
  createShutdownRegistry,
  type DockerResult,
} from '../shutdown/registry.ts';
import type {EngineCoordinates} from '../shutdown/protocol.ts';
import {createShutdownHandler} from '../shutdown/shutdown-handler.ts';

/** Writes a line to the helper's own log file, which the window that started it named. */
const logLine = helperLogLine(
  String(helperParameters(process.env).options.logFile),
  NODE_LOG_FILES,
  Date.now,
);

/** Runs the engine's `docker` with its environment added to the helper's; the result is never a rejection. */
function runDocker(
  engine: EngineCoordinates,
  argv: readonly string[],
): Promise<DockerResult> {
  return new Promise(resolve => {
    execFile(
      engine.dockerPath,
      [...argv],
      {env: {...inheritedEnvironment(process.env), ...engine.environment}},
      (failure, stdout) => {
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

runHelper(
  createShutdownHandler(
    createShutdownRegistry({
      runDocker,
      setTimer: nodeTimer,
      logLine,
      logDecision: logLine,
    }),
  ),
  logLine,
  process.platform,
  logLine,
)
  .then(() => {
    // The helper has ended by its policy or a stop; the editor's runtime may still hold handles that keep it up.
    process.exit(0);
  })
  .catch((caught: unknown) => {
    logLine(
      `the shutdown helper stopped: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
    process.exitCode = 1;
  });
