/**
 * @fileoverview The Windows login terminal's script run over a probe in place of ssh, for the rows that measure it: the
 * argument shapes ssh is run with, and what a probe program got of them and of the environment, and what status the
 * script left.
 */

import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  argumentsFileText,
  LOGIN_TERMINAL_SCRIPT,
  windowsLoginTerminalCommand,
} from '../terminal/windows-login-script.ts';

/** The argument shapes ssh is run with, and the awkward ones a ProxyCommand or a path brings. */
export const WRAPPER_SHAPES: ReadonlyArray<[string, string[]]> = [
  [
    'the connect of a window',
    [
      '-F',
      '/tmp/a b/config',
      '-T',
      '-v',
      '-D',
      '127.0.0.1:1234',
      '--',
      'host',
      'sh -c \'eval "$(dd bs=1 count=12 2>/dev/null)"\'',
    ],
  ],
  ['a ProxyCommand with %h and %p', ['-o', 'ProxyCommand=ssh -W %h:%p jump']],
  [
    'a Windows path with spaces',
    ['-o', 'ProxyCommand=C:\\Program Files\\x\\nc.exe %h %p'],
  ],
  [
    'quotes and trailing backslashes',
    [
      'say "hi"',
      'trailing\\',
      'trailing space\\ ',
      'two\\\\',
      '"',
      '""',
      'a\\"b',
    ],
  ],
  ['empty and blank arguments', ['', 'x', '', ' ']],
  ['an empty last argument', ['x', '']],
  ['line breaks inside arguments', ['one\ntwo', 'a\r\nb', 'x']],
  ['non-ASCII text', ['ключ', '日本語', 'é à ü', 'emoji 😀']],
  ['equals signs', ['=', 'a=b', '-o=', '--x=y z']],
  [
    'characters the shells treat as theirs',
    ["it's", "a'b'c", '$HOME', '`tick', '$(x)', '%PATH%', '^&|<>'],
  ],
  ['plain options', ['-T', '-p', '22']],
];

/** The text of `file`, or nothing when it cannot be read. */
function contentOf(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** What the script left and what the process it ran saw. */
export interface WrapperRun {
  received: string[] | null;
  /** The names, in any case, of the editor's run-as-Node variable in the environment the program had. */
  variables: string[] | null;
  status: string | null;
  error: string | null;
  exit: number | null;
}

/** The files of one run of the script, in a folder of its own. */
export interface WrapperFiles {
  folder: string;
  script: string;
  argv: string;
  status: string;
  seen: string;
  /** The program that records its arguments and the variable, then exits with `exitCode`. */
  probe: string;
}

/** The files of a run, in a folder whose name starts with `folderName`, with the script and the probe written. */
export function wrapperFiles(
  exitCode: number,
  folderName = 'wrapper-',
): WrapperFiles {
  const folder = mkdtempSync(path.join(tmpdir(), folderName));
  const files = {
    folder,
    script: path.join(folder, 'login-terminal.cjs'),
    argv: path.join(folder, 'argv.nul'),
    status: path.join(folder, 'status'),
    seen: path.join(folder, 'seen.json'),
    probe: path.join(folder, 'probe.js'),
  };
  writeFileSync(files.script, LOGIN_TERMINAL_SCRIPT, 'utf8');
  writeFileSync(
    files.probe,
    `const names = Object.keys(process.env).filter(name => name.toUpperCase() === 'ELECTRON_RUN_AS_NODE');
require('node:fs').writeFileSync(${JSON.stringify(files.seen)}, JSON.stringify({argv: process.argv.slice(2), variables: names}));
setTimeout(() => process.exit(${String(exitCode)}), Number(process.env['PROBE_WAIT'] ?? 0));`,
  );
  return files;
}

/** Runs the script as the terminal's command says, the editor's executable being this process's own Node, and gives its exit. */
export function spawnWrapper(files: WrapperFiles): number | null {
  const command = windowsLoginTerminalCommand(
    files.script,
    files.status,
    files.argv,
  );
  return spawnSync(command.shellPath, command.shellArgs, {
    encoding: 'utf8',
    env: {...process.env, ...command.environment},
  }).status;
}

/** What a run left: what the probe saw, the status, the error and the exit of the script. */
export function runLeft(files: WrapperFiles, exit: number | null): WrapperRun {
  const seen = contentOf(files.seen);
  const parsed =
    seen === null
      ? null
      : (JSON.parse(seen) as {argv: string[]; variables: string[]});
  return {
    received: parsed?.argv ?? null,
    variables: parsed?.variables ?? null,
    status: contentOf(files.status),
    error: contentOf(`${files.status}.error`),
    exit,
  };
}

/**
 * Runs the script over a probe in place of ssh, and gives the arguments the probe got and its status; `damaged` turns
 * the text of the argument file into another, as a file cut short or emptied.
 */
export function runWrapper(
  programArguments: string[],
  exitCode: number,
  damaged: (text: string) => string = text => text,
  folderName = 'wrapper-',
): WrapperRun {
  const files = wrapperFiles(exitCode, folderName);
  try {
    writeFileSync(
      files.argv,
      damaged(
        argumentsFileText([process.execPath, files.probe, ...programArguments]),
      ),
      'utf8',
    );
    return runLeft(files, spawnWrapper(files));
  } finally {
    rmSync(files.folder, {recursive: true, force: true});
  }
}

/** The status and the error the script wrote, and its own exit, over `command` as the program with its arguments. */
export function runWrapperOver(command: string[]): {
  status: string | null;
  error: string | null;
  exit: number | null;
} {
  const files = wrapperFiles(0);
  try {
    writeFileSync(files.argv, argumentsFileText(command), 'utf8');
    const {status, error, exit} = runLeft(files, spawnWrapper(files));
    return {status, error, exit};
  } finally {
    rmSync(files.folder, {recursive: true, force: true});
  }
}
