/**
 * @fileoverview A program run on this machine for a clone's check: its arguments as a list, never through a shell,
 * the editor's environment with the added variables, nothing on its standard streams, and its exit status.
 */

import {spawn} from 'node:child_process';
import {NODE_PROGRAM_LOOKUP, type ProgramLookup, programOnPath} from 'lib-host';

/**
 * Runs `program`, which `lookup` finds on the `PATH` of the editor's environment with the added variables, with
 * `programArguments`; gives its exit status, or `null` when it ended on a signal or didn't start.
 */
export function runHostProgram(
  program: string,
  programArguments: readonly string[],
  environment: Readonly<Record<string, string>>,
  cancellation: AbortSignal,
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): Promise<number | null> {
  const programEnvironment = {...process.env, ...environment};
  const resolved = programOnPath(program, programEnvironment, lookup);
  if (resolved === undefined) {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const child = spawn(resolved, [...programArguments], {
      env: programEnvironment,
      stdio: 'ignore',
      signal: cancellation,
    });
    child.once('error', () => {
      resolve(null);
    });
    child.once('close', status => {
      resolve(status);
    });
  });
}
