/**
 * @fileoverview The Windows login wrapper run over a probe in place of ssh, for the rows that measure it: the argument
 * shapes ssh is run with, and what a probe program got of them and what status the wrapper left.
 */

import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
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

/** Runs the wrapper under `pwsh` over a probe in place of ssh, and gives the arguments the probe got and its status. */
export function runWrapper(
  shell: string,
  programArguments: string[],
  exitCode: number,
  constrained = false,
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
    const argvFile = path.join(folder, 'argv.json');
    const statusFile = path.join(folder, 'status');
    writeFileSync(
      argvFile,
      [process.execPath, probe, ...programArguments].map(item => `${item}\0`).join(''),
      'utf8',
    );
    const command = windowsWrapperCommand(argvFile, statusFile);
    const finished = spawnSync(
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
    );
    const received = contentOf(seen);
    return {
      received: received === null ? null : (JSON.parse(received) as string[]),
      status: contentOf(statusFile),
      error: contentOf(`${statusFile}.error`),
      exit: finished.status,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The status the wrapper leaves, and its own exit, over `command` run as the program with its arguments. */
export function runWrapperOver(
  shell: string,
  command: string[],
  constrained = false,
): {status: string | null; error: string | null; exit: number | null} {
  const folder = mkdtempSync(path.join(tmpdir(), 'wrapper-'));
  try {
    const argvFile = path.join(folder, 'argv.json');
    const statusFile = path.join(folder, 'status');
    writeFileSync(argvFile, command.map(item => `${item}\0`).join(''), 'utf8');
    const wrapped = windowsWrapperCommand(argvFile, statusFile);
    const finished = spawnSync(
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
        : wrapped.shellArgs,
      {encoding: 'utf8'},
    );
    return {
      status: contentOf(statusFile),
      error: contentOf(`${statusFile}.error`),
      exit: finished.status,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}
