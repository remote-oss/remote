/**
 * @fileoverview A program run on this machine for a clone's check: its arguments as a list, never through a shell,
 * the editor's environment with the added variables, nothing on its standard streams, and its exit status.
 */

import {spawn} from 'node:child_process';
import {
  NODE_PROGRAM_LOOKUP,
  type ProgramLookup,
  configuredProgram,
} from 'lib-host';

/**
 * Runs `program` — an absolute path as given, or a bare name that `lookup` finds on the `PATH` of the editor's
 * environment with the added variables — with `programArguments`; gives its exit status, or `null` when the program
 * is relative or not found, ended on a signal or didn't start.
 */
export function runHostProgram(
  program: string,
  programArguments: readonly string[],
  environment: Readonly<Record<string, string>>,
  cancellation: AbortSignal,
  lookup: ProgramLookup = NODE_PROGRAM_LOOKUP,
): Promise<number | null> {
  const programEnvironment = {...process.env, ...environment};
  const choice = configuredProgram(program, programEnvironment, lookup);
  if (choice.kind !== 'program') {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    const child = spawn(choice.program, [...programArguments], {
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
