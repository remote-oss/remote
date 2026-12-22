/**
 * @fileoverview The shutdown helper's log: a file of its own in the extension's global storage, since the helper runs
 * detached with no standard streams. Each line carries its time; a file that reached its bound is kept beside the new
 * one, so the log never grows past two bounds.
 */

import {appendFileSync, renameSync, statSync} from 'node:fs';
import path from 'node:path';
import {escapeControls} from 'lib-log';

/** The log file's name, in the extension's global storage. */
const HELPER_LOG_NAME = 'shutdown-helper.log';

/** The size from which the log starts again, the earlier one kept with the suffix `.1`. */
export const HELPER_LOG_BYTES = 1_048_576;

/** The log file of the shutdown helper for the extension's global storage at `storageFolder`. */
export function helperLogFileOf(storageFolder: string): string {
  return path.join(storageFolder, HELPER_LOG_NAME);
}

/** What writing the log needs of the file system. */
export interface LogFiles {
  /** The file's size in bytes; none when it doesn't exist. */
  size(file: string): number | undefined;
  append(file: string, text: string): void;
  rename(source: string, target: string): void;
}

/** The log's files on the host. */
export const NODE_LOG_FILES: LogFiles = {
  size: file => {
    try {
      return statSync(file).size;
    } catch {
      return undefined;
    }
  },
  append: (file, text) => {
    appendFileSync(file, text);
  },
  rename: (source, target) => {
    renameSync(source, target);
  },
};

/**
 * The helper's `logLine` over `file`: each line with the time `clock` gives, its controls and line ends escaped, so one
 * entry is one line. A write that fails is dropped, since the helper has nowhere else to say so; a failed append is
 * tried once more at once, since another reader may hold the file for a moment.
 */
export function helperLogLine(
  file: string,
  files: LogFiles,
  clock: () => number,
): (line: string) => void {
  return line => {
    const text = `${new Date(clock()).toISOString()} ${escapeControls(line).replaceAll('\n', '\\n')}\n`;
    try {
      if ((files.size(file) ?? 0) >= HELPER_LOG_BYTES) {
        files.rename(file, `${file}.1`);
      }
      try {
        files.append(file, text);
      } catch {
        // The first failure can be a momentary sharing violation; one more try at once.
        files.append(file, text);
      }
    } catch {
      // Nothing to tell: the log is the helper's only way to speak.
    }
  };
}
