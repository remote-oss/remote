/**
 * @fileoverview The log of one extension-host activation: every line the Dev Containers log gets, from the first, in
 * a file `remoteContainers-<start>.log` of the extension's log folder (F-0104 BR-3, BR-4), and what the log terminal
 * replays and streams from it.
 */

import {appendFile, mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {escapeControls, type LogLine, type Sink} from 'lib-log';

/**
 * The name of the file of the activation that started at `start` (milliseconds since the epoch): its ISO-8601 UTC
 * time with every `:` written `-`, the dot of the milliseconds and the `Z` kept.
 */
export function activationLogName(start: number): string {
  return `remoteContainers-${new Date(start).toISOString().replaceAll(':', '-')}.log`;
}

/** The line as the file and the terminal show it: the milliseconds since `start`, the level, the scope and the message. */
export function elapsedLine(start: number, line: LogLine): string {
  const head = `[${String(line.time - start)} ms] [${line.level}] `;
  const scope = line.scope.join('.');
  return escapeControls(
    scope === ''
      ? `${head}${line.message}`
      : `${head}${scope}: ${line.message}`,
  );
}

/** What a listener of the log is told of a line: its place among the activation's lines, from 0, and its text. */
export type LineListener = (index: number, text: string) => void;

/** The log of an activation: a sink whose lines go to the file, in the order they were written. */
export interface ActivationLog extends Sink {
  /** The path of the file. */
  readonly file: string;
  /** The text of the file once every line written so far is in it. */
  text(): Promise<string>;
  /** Calls `listener` with each line written from now on; the result stops it. */
  onLine(listener: LineListener): {dispose(): void};
}

/**
 * The log of the activation that started at `start`, in `folder`. A line that cannot be written to the file is lost
 * to it: the log has nowhere to report that.
 */
export function createActivationLog(
  folder: string,
  start: number,
): ActivationLog {
  const file = path.join(folder, activationLogName(start));
  const listeners = new Set<LineListener>();
  let written = 0;
  let pending: Promise<void> = mkdir(folder, {recursive: true}).then(
    () => undefined,
    () => undefined,
  );
  return {
    file,
    write: line => {
      const text = elapsedLine(start, line);
      const index = written;
      written += 1;
      pending = pending.then(() =>
        appendFile(file, `${text}\n`).catch(() => undefined),
      );
      for (const listener of listeners) {
        listener(index, text);
      }
    },
    text: async () => {
      await pending;
      return readFile(file, 'utf8').catch(() => '');
    },
    onLine: listener => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
  };
}
