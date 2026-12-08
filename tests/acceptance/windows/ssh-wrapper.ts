/**
 * @fileoverview The `ssh` that the run puts first on a `docker`'s `PATH` so that it reads the run's own `ssh_config`: a
 * shell script on Linux and macOS, and on Windows a `ssh.cmd`, since a program lookup there finds no executable named
 * `ssh` without an extension. The `PATH` that holds it is joined with the platform's delimiter.
 */

import {existsSync} from 'node:fs';
import path from 'node:path';

/** The file name the wrapper has in its folder on `platform`. */
export function wrapperName(platform: string = process.platform): string {
  return platform === 'win32' ? 'ssh.cmd' : 'ssh';
}

/** The wrapper's text: `real` run with `config` as its configuration file, and with the arguments it was given. */
export function wrapperText(
  real: string,
  config: string,
  platform: string = process.platform,
): string {
  return platform === 'win32'
    ? `@echo off\r\n"${real}" -F "${config}" %*\r\n`
    : `#!/bin/sh\nexec '${real}' -F '${config}' "$@"\n`;
}

/**
 * The text of a wrapper that asks its askpass program first and runs `real` only when the answer is `password`: any other
 * answer fails as a refused password does, with status 255.
 */
export function askingWrapperText(
  real: string,
  config: string,
  password: string,
  platform: string = process.platform,
): string {
  if (platform === 'win32') {
    return [
      '@echo off',
      'set "answer="',
      'for /f "usebackq delims=" %%a in (`""%SSH_ASKPASS%" """`) do set "answer=%%a"',
      `if not "%answer%"=="${password}" goto refused`,
      `"${real}" -F "${config}" %*`,
      'exit /b %errorlevel%',
      ':refused',
      'echo Permission denied (password). 1>&2',
      'exit /b 255',
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    'answer=$("$SSH_ASKPASS" "")',
    `if [ "$answer" = '${password}' ]; then`,
    `  exec '${real}' -F '${config}' "$@"`,
    'fi',
    "echo 'Permission denied (password).' >&2",
    'exit 255',
    '',
  ].join('\n');
}

/** `searchPath` with `folder` put first, joined by the delimiter of `platform`. */
export function pathWithFirst(
  folder: string,
  searchPath: string,
  platform: string = process.platform,
): string {
  return `${folder}${platform === 'win32' ? ';' : ':'}${searchPath}`;
}

/**
 * Where `program` is on `searchPath`, outside `runFolder`, so that it is never the run's own wrapper: a file named
 * `program`, and on Windows `program.exe`; none when there is none.
 */
export function programOnPath(
  program: string,
  searchPath: string,
  runFolder: string,
  platform: string = process.platform,
  exists: (file: string) => boolean = existsSync,
): string | undefined {
  const name = platform === 'win32' ? `${program}.exe` : program;
  return searchPath
    .split(platform === 'win32' ? ';' : ':')
    .filter(entry => entry !== '' && !entry.startsWith(runFolder))
    .map(entry =>
      (platform === 'win32' ? path.win32 : path.posix).join(entry, name),
    )
    .find(candidate => exists(candidate));
}
