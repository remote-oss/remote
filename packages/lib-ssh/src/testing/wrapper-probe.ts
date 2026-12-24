/**
 * @fileoverview The Windows login wrapper run over a probe in place of ssh, for the rows that measure it: the argument
 * shapes ssh is run with, and what a probe program got of them and what status the wrapper left.
 */

import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  argumentsFileText,
  windowsWrapperCommand,
  windowsWrapperScript,
} from '../terminal/windows-wrapper.ts';

/** The line that puts the session in Constrained Language mode before the script, as a locked-down client does. */
const CONSTRAINED =
  "$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'";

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

/** Runs the wrapper over the files, as is or in Constrained Language mode, and gives its own exit status. */
function spawnWrapper(
  shell: string,
  argvFile: string,
  statusFile: string,
  constrained: boolean,
): number | null {
  const command = windowsWrapperCommand(argvFile, statusFile);
  return spawnSync(
    shell,
    constrained
      ? [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(
            `${CONSTRAINED}\n${windowsWrapperScript(argvFile, statusFile)}`,
            'utf16le',
          ).toString('base64'),
        ]
      : command.shellArgs,
    {encoding: 'utf8'},
  ).status;
}

/**
 * Runs the wrapper under `pwsh` over a probe in place of ssh, and gives the arguments the probe got and its status;
 * `damaged` turns the text of the argument file into another, as a file cut short or emptied.
 */
export function runWrapper(
  shell: string,
  programArguments: string[],
  exitCode: number,
  constrained = false,
  damaged: (text: string) => string = text => text,
): {
  received: string[] | null;
  status: string | null;
  error: string | null;
  exit: number | null;
} {
  const folder = mkdtempSync(path.join(tmpdir(), 'wrapper-'));
  try {
    const probe = path.join(folder, 'probe.js');
    const seen = path.join(folder, 'seen.json');
    writeFileSync(
      probe,
      `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2))); process.exit(${String(exitCode)});`,
    );
    const argvFile = path.join(folder, 'argv.nul');
    const statusFile = path.join(folder, 'status');
    writeFileSync(
      argvFile,
      damaged(
        argumentsFileText([process.execPath, probe, ...programArguments]),
      ),
      'utf8',
    );
    const exit = spawnWrapper(shell, argvFile, statusFile, constrained);
    const received = contentOf(seen);
    return {
      received: received === null ? null : (JSON.parse(received) as string[]),
      status: contentOf(statusFile),
      error: contentOf(`${statusFile}.error`),
      exit,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The status and the error the wrapper wrote, and its own exit, over `command` as the program with its arguments. */
export function runWrapperOver(
  shell: string,
  command: string[],
  constrained = false,
): {status: string | null; error: string | null; exit: number | null} {
  const folder = mkdtempSync(path.join(tmpdir(), 'wrapper-'));
  try {
    const argvFile = path.join(folder, 'argv.nul');
    const statusFile = path.join(folder, 'status');
    writeFileSync(argvFile, argumentsFileText(command), 'utf8');
    const exit = spawnWrapper(shell, argvFile, statusFile, constrained);
    return {
      status: contentOf(statusFile),
      error: contentOf(`${statusFile}.error`),
      exit,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}
