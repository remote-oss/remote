/**
 * @fileoverview The copy of an attach file that one lifecycle run reads in the file's place: a file of its own below
 * the extension's global storage, created only where no file is, and removed once the run settles, however it ends.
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
  /** A name no other copy has. */
  unique(): string;
  logger: Logger;
}

/** The text a log line gives for a failure. */
function failureText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/**
 * Runs `lifecycleRun` with a copy of `text` in a file of its own, and removes the file once the run settles. When the
 * copy can't be written, the run gets none, and the failure is logged.
 */
export async function withRunCopy<T>(
  ports: RunCopyPorts,
  text: string,
  lifecycleRun: (file: string | undefined) => Promise<T>,
): Promise<T> {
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
