/**
 * @fileoverview The folder of an external configuration, copied into the bootstrap container so that the CLI there
 * can be given its configuration file while the clone's own folder is its workspace: every file keeps its place
 * relative to the folder, and the place of the configuration file in the copy is given back.
 */

import {readdir, stat} from 'node:fs/promises';
import path, {posix} from 'node:path';
import type {ExternalConfiguration} from './external-configuration.ts';

/** The folder in the bootstrap container that holds the copy: outside `/workspaces`, so the clone's folder is untouched. */
export const EXTERNAL_COPY_ROOT = '/tmp/external-configuration';

/** A file of the folder: its path relative to the folder, with `/` for separators, where it is on the host, and whether it is executable. */
export interface CopiedFile {
  relative: string;
  localFile: string;
  executable: boolean;
}

/** What the copy needs of the host and of the bootstrap container. */
export interface ExternalCopyPorts {
  /** Every regular file under the folder `folder` of the host, in a stable order. */
  filesUnder(folder: string): Promise<CopiedFile[]>;
  /** Writes the bytes of `localFile` to `file` in the bootstrap container, making its folder, executable when asked. */
  place(file: string, localFile: string, executable: boolean): Promise<void>;
}

/**
 * Copies the folder of `external` (the folder above its `.devcontainer`) into the bootstrap container, and gives the
 * copy's configuration file, or the reason the copy failed.
 */
export async function copiedExternal(
  ports: ExternalCopyPorts,
  external: ExternalConfiguration,
): Promise<{file: string} | {detail: string}> {
  const folder = path.dirname(path.dirname(external.file));
  try {
    for (const file of await ports.filesUnder(folder)) {
      await ports.place(
        posix.join(EXTERNAL_COPY_ROOT, file.relative),
        file.localFile,
        file.executable,
      );
    }
  } catch (caught) {
    return {detail: caught instanceof Error ? caught.message : String(caught)};
  }
  return {
    file: posix.join(EXTERNAL_COPY_ROOT, '.devcontainer', 'devcontainer.json'),
  };
}

/** Every regular file under `folder` of the host, by its path relative to it, in the order of those paths. */
export async function hostFilesUnder(folder: string): Promise<CopiedFile[]> {
  const entries = await readdir(folder, {recursive: true, withFileTypes: true});
  const files = await Promise.all(
    entries
      .filter(entry => entry.isFile())
      .map(async entry => {
        const file = path.join(entry.parentPath, entry.name);
        return {
          relative: path.relative(folder, file).split(path.sep).join('/'),
          localFile: file,
          executable: ((await stat(file)).mode & 0o111) === 0,
        };
      }),
  );
  return files.sort((first, second) =>
    first.relative.localeCompare(second.relative),
  );
}
