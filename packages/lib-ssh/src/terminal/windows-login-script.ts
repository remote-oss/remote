/**
 * @fileoverview What a login terminal runs on Windows in place of `ssh`: the editor's own executable as Node, on a fixed
 * script that runs `ssh` with the arguments it reads from a file, writes the exit status of `ssh` to another and exits
 * 0, so that the editor shows no exit alert for the terminal process. The arguments never pass through a shell or a
 * parser of ours: the file holds each of them followed by a NUL, which no Windows command line can carry, so that
 * nothing is escaped; the script requires the final NUL, splits the text at the NULs and hands the array to the
 * operating system's own process start, which quotes it as Windows programs split their command line. No PowerShell
 * runs, whose first start on a machine takes about two seconds.
 */

/**
 * The script, which the terminal is given the paths of its status file and its argument file after: it ignores the
 * console's Ctrl+C and Ctrl+Break, which reach `ssh` itself, so that it still waits and writes the status; it leaves
 * the variable that makes the editor run as Node out of the environment of `ssh`.
 */
export const LOGIN_TERMINAL_SCRIPT = `'use strict';
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const [statusFile, argvFile] = process.argv.slice(2);
process.on('SIGINT', () => undefined);
process.on('SIGBREAK', () => undefined);
function finish(status, error) {
  if (error !== undefined) {
    fs.writeFileSync(statusFile + '.error', error, 'utf8');
  }
  fs.writeFileSync(statusFile, String(status), 'ascii');
  process.exit(0);
}
try {
  const text = fs.readFileSync(argvFile, 'utf8');
  if (!text.endsWith('\\u0000')) {
    throw new Error('the argument file is empty or cut short');
  }
  const [program, ...rest] = text.slice(0, -1).split('\\u0000');
  const environment = {...process.env};
  for (const name of Object.keys(environment)) {
    if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') {
      delete environment[name];
    }
  }
  const child = spawn(program, rest, {stdio: 'inherit', env: environment});
  child.on('spawn', () => finish(0));
  child.on('error', error => finish(127, error.message));
  child.on('exit', code => finish(code === null ? 127 : code | 0));
} catch (error) {
  finish(127, error instanceof Error ? error.message : String(error));
}
`;

/** The text of the argument file for `items`, the program first: each one followed by a NUL; an item that holds a NUL is refused. */
export function argumentsFileText(items: readonly string[]): string {
  if (items.some(item => item.includes('\0'))) {
    throw new Error(
      'an argument of ssh holds a NUL, which a Windows command line cannot carry',
    );
  }
  return items.map(item => `${item}\0`).join('');
}

/**
 * The process a login terminal runs: the executable of the editor, as Node, on the script file with the status file
 * and the argument file after it, each as one argument of its own.
 */
export function windowsLoginTerminalCommand(
  scriptFile: string,
  statusFile: string,
  argvFile: string,
  executable: string = process.execPath,
): {
  shellPath: string;
  shellArgs: string[];
  environment: Readonly<Record<string, string>>;
} {
  return {
    shellPath: executable,
    shellArgs: [scriptFile, statusFile, argvFile],
    environment: {ELECTRON_RUN_AS_NODE: '1'},
  };
}
