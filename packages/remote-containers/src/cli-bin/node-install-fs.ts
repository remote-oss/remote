/**
 * @fileoverview What the install command asks of the machine's disk and programs, over `node:fs` and `node:child_process`.
 */

import {execFile} from 'node:child_process';
import {
  access,
  constants,
  lstat,
  readlink,
  stat,
  symlink,
  unlink,
} from 'node:fs/promises';
import type {CandidatePorts, EntryKind} from './candidate-search.ts';
import type {PathProgram} from './windows-path.ts';

/** What a path is on disk, following links; a dangling link is missing. */
async function kindOf(entry: string): Promise<EntryKind> {
  try {
    return (await stat(entry)).isDirectory() ? 'folder' : 'other';
  } catch {
    return 'missing';
  }
}

/** The searches of the candidate folders over the disk. */
export const nodeCandidatePorts: CandidatePorts = {
  kindOf,
  writable: async folder => {
    try {
      await access(folder, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
};

/** The links and entries of the command over the disk. */
export const nodeLinkPorts = {
  exists: async (entry: string): Promise<boolean> =>
    (await kindOf(entry)) !== 'missing',
  linkTarget: async (entry: string): Promise<string | undefined> => {
    try {
      return await readlink(entry);
    } catch {
      return undefined;
    }
  },
  makeLink: (target: string, entry: string): Promise<void> =>
    symlink(target, entry),
  removeLink: async (entry: string): Promise<void> => {
    if ((await lstat(entry)).isSymbolicLink()) {
      await unlink(entry);
    }
  },
};

/** Runs `program` with `argv` and `environment` added to this process's, and gives how it ended, or none when it did not start. */
export function runPathProgram(
  ...[program, argv, environment]: Parameters<PathProgram>
): ReturnType<PathProgram> {
  return new Promise(resolve => {
    execFile(
      program,
      [...argv],
      {
        env: {...process.env, ...environment},
        windowsHide: true,
        timeout: 60_000,
      },
      (failure, stdout, stderr) => {
        if (failure !== null && typeof failure.code !== 'number') {
          resolve(undefined);
          return;
        }
        resolve({
          status: typeof failure?.code === 'number' ? failure.code : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}
