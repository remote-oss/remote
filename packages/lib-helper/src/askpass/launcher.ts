/**
 * @fileoverview The launcher `ssh` runs as its askpass: `ssh` can only run a program, so a small script starts the
 * bundled askpass program on the editor's own runtime. It is written for the user alone, mode 0700.
 */

import {chmod, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {posixQuote} from 'lib-host';
import {launcherPath} from './paths.ts';

/** `text` as a batch file argument in double quotes: a percent sign doubled, so that the interpreter does not expand it. */
function batchQuoted(text: string): string {
  return `"${text.replaceAll('%', '%%')}"`;
}

/**
 * The script text: the editor's executable runs the askpass program as Node.js and passes `ssh`'s arguments on. On
 * Windows it is a batch file, which is the form a Windows program that starts `SSH_ASKPASS` can run; elsewhere a
 * shell script.
 */
export function launcherText(
  platform: string,
  runtime: string,
  program: string,
): string {
  if (platform === 'win32') {
    return [
      '@echo off',
      'set ELECTRON_RUN_AS_NODE=1',
      `${batchQuoted(runtime)} ${batchQuoted(program)} %*`,
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    `ELECTRON_RUN_AS_NODE=1 exec ${posixQuote(runtime)} ${posixQuote(program)} "$@"`,
    '',
  ].join('\n');
}

/** The file access the launcher needs. */
export interface LauncherFiles {
  /**
   * Writes an executable file that only the user can read, write or run, in a folder that only the user can enter;
   * the folder is created as needed and its mode is set again when it exists. A folder that is not the user's cannot
   * be set and is refused with the system's error.
   */
  writeExecutable(file: string, text: string): Promise<void>;
}

/** The launcher files of this machine. */
export const nodeLauncherFiles: LauncherFiles = {
  writeExecutable: async (file, text) => {
    const folder = path.dirname(file);
    await mkdir(folder, {recursive: true, mode: 0o700});
    await chmod(folder, 0o700);
    await writeFile(file, text, {mode: 0o700});
    // The mode of a file that already existed is not changed by writing it.
    await chmod(file, 0o700);
  },
};

/** Writes the launcher into the runtime folder and returns its path. */
export async function installLauncher(
  files: LauncherFiles,
  platform: string,
  runtimeFolder: string,
  runtime: string,
  program: string,
): Promise<string> {
  const text = launcherText(platform, runtime, program);
  const file = launcherPath(platform, runtimeFolder, text);
  await files.writeExecutable(file, text);
  return file;
}
