/**
 * @fileoverview Running a program and waiting for it: the result of a command, the runner type that rows replace with a
 * fake, the runner over `spawnSync` (a Windows batch file through `cmd.exe`), and the check that a command succeeded.
 * It imports nothing of the repository, so the acceptance suites can bundle it into the editor.
 */

import {spawnSync} from 'node:child_process';

/** The result of one command: its exit status, none when a signal killed it, its standard output and error, and whether its timeout killed it — a killed program's outputs hold what it wrote before the kill. */
export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

/** Runs a program and waits for it. */
export type CommandRunner = (
  program: string,
  programArguments: readonly string[],
  timeoutMilliseconds?: number,
) => CommandResult;

/** A program and its arguments as `spawnSync` takes them, and whether Node passes the arguments on as they are. */
export interface SpawnedCommand {
  file: string;
  fileArguments: readonly string[];
  verbatim: boolean;
}

/**
 * How a program is started on `platform`. On Windows a batch file (`.cmd`, `.bat`) runs only through `cmd.exe`, and
 * Node refuses to spawn one without a shell, so it is run as `cmd.exe /d /s /c "<command line>"` with every word in
 * double quotes, the line Node itself builds for a shell. A word holding `"` or `%` can't pass through `cmd.exe`
 * unchanged, and is refused. Every other program is started as it is.
 */
export function spawnedCommandOf(
  program: string,
  programArguments: readonly string[],
  platform: NodeJS.Platform,
): SpawnedCommand {
  if (platform !== 'win32' || !/\.(?:bat|cmd)$/i.test(program)) {
    return {file: program, fileArguments: programArguments, verbatim: false};
  }
  const words = [program, ...programArguments];
  const unsafe = words.find(word => /["%]/.test(word));
  if (unsafe !== undefined) {
    throw new Error(`cmd.exe can't pass ${unsafe} to ${program} unchanged`);
  }
  const line = words.map(word => `"${word}"`).join(' ');
  return {
    file: 'cmd.exe',
    fileArguments: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}

/** Runs a program and collects its exit status and output. */
export function runCommand(
  program: string,
  programArguments: readonly string[],
  timeoutMilliseconds?: number,
): CommandResult {
  const {file, fileArguments, verbatim} = spawnedCommandOf(
    program,
    programArguments,
    process.platform,
  );
  const result = spawnSync(file, fileArguments, {
    encoding: 'utf8',
    windowsVerbatimArguments: verbatim,
    // The child's stdin is the null device, never the parent's pipe or console: a program that reads stdin and finds
    // no end to it waits for a byte that never comes. stdout and stderr stay piped, to be read.
    stdio: ['ignore', 'pipe', 'pipe'],
    // A program that has not ended by then is killed, and its error says so: the answer is a failure, not a wait.
    ...(timeoutMilliseconds === undefined
      ? {}
      : {timeout: timeoutMilliseconds}),
  });
  // A program that did not start (not installed, not executable) has no output at all: its error is the answer.
  // A program the timeout killed is different: what it wrote before the kill is part of the answer, and the
  // timeout is named beside it, with the failure's status 1 as before. A program a signal killed answers with no
  // status at all: the absence is part of the answer, so a caller that reads an ending can tell it from an exit.
  const failure = result.error as NodeJS.ErrnoException | undefined;
  if (failure !== undefined && failure.code !== 'ETIMEDOUT') {
    return {status: 1, stdout: '', stderr: failure.message};
  }
  return {
    status: failure !== undefined ? 1 : result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(failure !== undefined ? {timedOut: true} : {}),
  };
}

/**
 * Runs a program and waits for it to succeed, giving its whole result; it throws with the command and its standard
 * error otherwise.
 */
export function checkedResult(
  command: CommandRunner,
  program: string,
  programArguments: readonly string[],
  timeoutMilliseconds?: number,
): CommandResult {
  const result =
    timeoutMilliseconds === undefined
      ? command(program, programArguments)
      : command(program, programArguments, timeoutMilliseconds);
  if (result.status !== 0) {
    throw new Error(
      `${program} ${programArguments.join(' ')} failed (${String(result.status)}): ${result.stderr.trim()}`,
    );
  }
  return result;
}

/** Runs a program and waits for it to succeed, giving its standard output; it throws as {@link checkedResult} does. */
export function checked(
  command: CommandRunner,
  program: string,
  programArguments: readonly string[],
  timeoutMilliseconds?: number,
): string {
  return checkedResult(command, program, programArguments, timeoutMilliseconds)
    .stdout;
}

/** Whether the Docker daemon answers and runs Linux containers: a Windows daemon on a hosted runner answers, and runs Windows ones. */
export function linuxDaemonAnswers(
  command: CommandRunner = runCommand,
): boolean {
  const asked = command('docker', ['info', '--format', '{{.OSType}}']);
  return asked.status === 0 && asked.stdout.trim() === 'linux';
}
