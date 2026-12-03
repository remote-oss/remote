/**
 * @fileoverview The program that a login terminal runs on Windows in place of `ssh`: it runs `ssh` with the terminal's
 * own console, ignores the interrupt that Ctrl+C gives to every process of the console, writes the exit status of `ssh`
 * to the file it is given and exits 0, so that the editor shows no exit alert for the terminal process. It loads nothing
 * of the editor.
 */

import {constants} from 'node:os';

/** What the wrapper uses of the machine, so that a test can stand in for it. */
export interface LoginWrapperWorld {
  /** Ignores the interrupt, which ends `ssh` and not the wrapper. */
  ignoreInterrupt(): void;
  /** Runs `program` with the terminal's input and output, and tells how it ended: its code, or the signal that ended it. */
  start(
    program: string,
    programArguments: readonly string[],
    ended: (code: number | null, signal: string | null) => void,
    failed: () => void,
  ): void;
  writeStatus(file: string, status: number): void;
  exit(code: number): void;
}

/** The status told when the program could not be started, as the shells tell it. */
const NOT_STARTED = 127;

/** The status told when the program ended with neither a code nor a known signal. */
const UNKNOWN_ENDING = 255;

/** Runs `[file, program, ...arguments]`: the program, then its status in the file, then an exit of 0. */
export function runLoginWrapper(
  parameters: readonly string[],
  world: LoginWrapperWorld,
): void {
  const [file, program, ...programArguments] = parameters;
  if (file === undefined || program === undefined) {
    world.exit(2);
    return;
  }
  const statusFile = file;
  world.ignoreInterrupt();
  function finish(status: number): void {
    world.writeStatus(statusFile, status);
    world.exit(0);
  }
  world.start(
    program,
    programArguments,
    (code, signal) => {
      const signalNumber =
        signal === null
          ? undefined
          : (constants.signals as Record<string, number>)[signal];
      finish(
        code ??
          (signalNumber === undefined ? UNKNOWN_ENDING : 128 + signalNumber),
      );
    },
    () => {
      finish(NOT_STARTED);
    },
  );
}
