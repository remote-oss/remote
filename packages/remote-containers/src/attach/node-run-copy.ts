/**
 * @fileoverview The file system of the attach run copies on the host: the folder below the extension's
 * global storage, over Node's file system and random names.
 */

import {randomUUID} from 'node:crypto';
import {mkdir, readdir, rm, stat, writeFile} from 'node:fs/promises';
import type {Logger} from 'lib-log';
import type {RunCopyPorts} from './run-copy.ts';

/** The ports of the copies in `folder`: a file is created only where none is, and a folder that does not exist has none. */
export function nodeRunCopyPorts(folder: string, logger: Logger): RunCopyPorts {
  return {
    folder,
    makeFolder: async target => {
      await mkdir(target, {recursive: true});
    },
    createFile: (file, content) => writeFile(file, content, {flag: 'wx'}),
    removeFile: file => rm(file),
    listFiles: target =>
      readdir(target).catch((caught: unknown) => {
        if ((caught as NodeJS.ErrnoException).code === 'ENOENT') {
          return [];
        }
        throw caught;
      }),
    changedAt: async file => (await stat(file)).mtimeMs,
    now: Date.now,
    unique: randomUUID,
    logger,
  };
}
