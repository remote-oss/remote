/**
 * @fileoverview The shutdown helper: a program of its own that every window of the editor instance shares. It keeps
 * the connections the windows tell it about and, ten seconds after the last connection to a container ends, stops the
 * container when no other connection uses it. The extension starts it detached, so it outlives the window that started
 * it; it loads nothing of the editor.
 */

import {execFile} from 'node:child_process';
import {helperParameters, nodeTimer, runHelper} from 'lib-helper';
import {helperLogLine, NODE_LOG_FILES} from '../shutdown/helper-log.ts';
import {runDockerOf} from '../shutdown/docker-run.ts';
import {createShutdownRegistry} from '../shutdown/registry.ts';
import {createShutdownHandler} from '../shutdown/shutdown-handler.ts';

/** Writes a line to the helper's own log file, which the window that started it named. */
const logLine = helperLogLine(
  String(helperParameters(process.env).options.logFile),
  NODE_LOG_FILES,
  Date.now,
);

runHelper(
  createShutdownHandler(
    createShutdownRegistry({
      runDocker: runDockerOf(execFile),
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
