/**
 * @fileoverview The log files of the profile: which names are ours, where the sessions of the profile keep them, how
 * the pick of "Show All Logs..." orders and describes them and which of them "Show Previous Log" opens.
 */

import {readdir, stat} from 'node:fs/promises';
import path from 'node:path';

/** The two kinds of log file, which are also the labels of the pick. */
export type LogKind = 'remoteContainers' | 'shutdownMonitor';

/** A log file on disk. */
export interface LogFile {
  /** The full path. */
  path: string;
  kind: LogKind;
  /** The start named by the file's name, in milliseconds since the epoch. */
  start: number;
  /** The size in bytes. */
  size: number;
}

/** A file name of ours: its kind and the time it names, with the colons of the time written as hyphens. */
const LOG_NAME =
  /^(remoteContainers|shutdownMonitor)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)\.log$/u;

/** The kind and the start the file name `name` gives, or nothing when it is not a log file of ours. */
export function parseLogName(
  name: string,
): {kind: LogKind; start: number} | undefined {
  const found = LOG_NAME.exec(name);
  if (found === null) {
    return undefined;
  }
  const start = Date.parse(
    String(found[2]).replace(/T(\d{2})-(\d{2})-/u, 'T$1:$2:'),
  );
  return Number.isNaN(start) ? undefined : {kind: found[1] as LogKind, start};
}

/**
 * The log files of every session of the profile that still exist on disk. `logFolder` is the extension's log folder of
 * this activation, `<logs>/<session>/window<N>/exthost/<extension id>`; the sessions are the folders beside this one's.
 */
export async function discoverLogFiles(logFolder: string): Promise<LogFile[]> {
  const extension = path.basename(logFolder);
  const logs = path.resolve(logFolder, '..', '..', '..', '..');
  const found: LogFile[] = [];
  for (const session of await readdir(logs).catch(() => [])) {
    for (const window of await readdir(path.join(logs, session)).catch(
      () => [],
    )) {
      const folder = path.join(logs, session, window, 'exthost', extension);
      for (const name of await readdir(folder).catch(() => [])) {
        const parsed = parseLogName(name);
        const size =
          parsed === undefined
            ? undefined
            : await sizeOf(path.join(folder, name));
        if (parsed !== undefined && size !== undefined) {
          found.push({path: path.join(folder, name), size, ...parsed});
        }
      }
    }
  }
  return found;
}

/** The size of the file `file`, or nothing when it cannot be read. */
async function sizeOf(file: string): Promise<number | undefined> {
  return (await stat(file).catch(() => undefined))?.size;
}

/** The files, newest start first; a `remoteContainers` file comes before a `shutdownMonitor` file of the same start. */
export function newestFirst(files: readonly LogFile[]): LogFile[] {
  return [...files].sort(
    (first, second) =>
      second.start - first.start ||
      Number(first.kind === 'shutdownMonitor') -
        Number(second.kind === 'shutdownMonitor'),
  );
}

/** Two digits. */
function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** The start of the file in local time as `yyyy-MM-dd HH:mm:ss`, and its size in bytes with no digit grouping. */
export function describedFile(file: LogFile): string {
  const when = new Date(file.start);
  const date = `${String(when.getFullYear())}-${twoDigits(when.getMonth() + 1)}-${twoDigits(when.getDate())}`;
  const time = `${twoDigits(when.getHours())}:${twoDigits(when.getMinutes())}:${twoDigits(when.getSeconds())}`;
  return `${date} ${time} - ${String(file.size)} bytes`;
}

/**
 * The `remoteContainers` file "Show Previous Log" opens: the one with the newest start among those that are not
 * `current`, the file of this activation. A `shutdownMonitor` file is never chosen.
 */
export function previousLogOf(
  files: readonly LogFile[],
  current: string,
): LogFile | undefined {
  return newestFirst(files).find(
    file => file.kind === 'remoteContainers' && file.path !== current,
  );
}
