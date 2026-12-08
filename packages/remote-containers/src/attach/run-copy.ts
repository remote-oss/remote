/**
 * @fileoverview The copy of an attach file that one lifecycle run reads in the file's place: a file of its own below
 * the extension's global storage, created only where no file is, and removed once the run settles, however it ends. A
 * host that dies mid-run leaves its copy behind, so each run first removes the copies a day old.
 */

import path from 'node:path';
import type {Logger} from 'lib-log';

/** What a copy needs from the file system. */
export interface RunCopyPorts {
  /** The folder the copies lie in. */
  folder: string;
  /** Makes `folder` and its parents; a folder that exists is kept. */
  makeFolder(folder: string): Promise<void>;
  /** Creates `file` holding `text`; fails when anything is there already. */
  createFile(file: string, text: string): Promise<void>;
  /** Removes `file`. */
  removeFile(file: string): Promise<void>;
  /** The names in `folder`; none when it does not exist. */
  listFiles(folder: string): Promise<string[]>;
  /** When `file` last changed, in milliseconds since the epoch. */
  changedAt(file: string): Promise<number>;
  /** The time now, in milliseconds since the epoch. */
  now(): number;
  /** A name no other copy has. */
  unique(): string;
  logger: Logger;
}

/**
 * How long a copy lies unchanged before a later run removes it: windows share the global storage, and a run lasts
 * minutes, so a copy of a live run in another window is never this old.
 */
export const STALE_COPY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The text a log line gives for a failure. */
function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** Removes the `.json` copies in the folder that last changed more than a day ago; a failure is logged and goes no further. */
async function sweepStaleCopies(ports: RunCopyPorts): Promise<void> {
  let names: string[];
  try {
    names = await ports.listFiles(ports.folder);
  } catch (caught) {
    ports.logger.warn(
      `the configuration copies in ${ports.folder} were not swept: ${failureText(caught)}`,
    );
    return;
  }
  for (const name of names.filter(entry => entry.endsWith('.json'))) {
    const file = path.join(ports.folder, name);
    try {
      if (
        (await ports.changedAt(file)) <
        ports.now() - STALE_COPY_MILLISECONDS
      ) {
        await ports.removeFile(file);
      }
    } catch (caught) {
      ports.logger.warn(
        `the configuration copy ${file} was not swept: ${failureText(caught)}`,
      );
    }
  }
}

/**
 * Runs `lifecycleRun` with a copy of `text` in a file of its own, and removes the file once the run settles; the
 * copies a day old are removed first. When the copy can't be written, the run gets none, and the failure is logged.
 */
export async function withRunCopy<T>(
  ports: RunCopyPorts,
  text: string,
  lifecycleRun: (file: string | undefined) => Promise<T>,
): Promise<T> {
  await sweepStaleCopies(ports);
  const file = path.join(ports.folder, `${ports.unique()}.json`);
  try {
    await ports.makeFolder(ports.folder);
    await ports.createFile(file, text);
  } catch (caught) {
    ports.logger.warn(
      `the configuration copy ${file} was not written: ${failureText(caught)}`,
    );
    return lifecycleRun(undefined);
  }
  try {
    return await lifecycleRun(file);
  } finally {
    await ports.removeFile(file).catch((caught: unknown) => {
      ports.logger.warn(
        `the configuration copy ${file} was not removed: ${failureText(caught)}`,
      );
    });
  }
}
