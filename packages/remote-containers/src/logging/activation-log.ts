/**
 * @fileoverview The log of one extension-host activation: every line the Dev Containers log gets, from the first, in
 * a file `remoteContainers-<start>.log` of the extension's log folder, and what the log terminal
 * replays and streams from it.
 */

import {appendFile, mkdir} from 'node:fs/promises';
import path from 'node:path';
import {escapeControls, type LogLine, type Sink} from 'lib-log';

/**
 * The name of the file of the activation that started at `start` (milliseconds since the epoch): its ISO-8601 UTC
 * time with every `:` written `-`, the dot of the milliseconds and the `Z` kept.
 */
export function activationLogName(start: number): string {
  return `remoteContainers-${new Date(start).toISOString().replaceAll(':', '-')}.log`;
}

/** The level, the scope and the message of `line`, which the file and the terminal both show after their time. */
function bodyOf(line: LogLine): string {
  const scope = line.scope.join('.');
  return escapeControls(
    scope === ''
      ? `[${line.level}] ${line.message}`
      : `[${line.level}] ${scope}: ${line.message}`,
  );
}

/** The line as the terminal shows it: the milliseconds since `start`, then the body. */
export function elapsedLine(start: number, line: LogLine): string {
  return `[${String(line.time - start)} ms] ${bodyOf(line)}`;
}

/** The line as the file holds it: its ISO-8601 UTC time in brackets, then the body. */
export function fileLine(line: LogLine): string {
  return `[${new Date(line.time).toISOString()}] ${bodyOf(line)}`;
}

/** What a listener of the log is told of a line: its place among the activation's lines, from 0, and its text. */
type LineListener = (index: number, text: string) => void;

/** The log of an activation: a sink whose lines go to the file, in the order they were written. */
export interface ActivationLog extends Sink {
  /** The path of the file. */
  readonly file: string;
  /** The lines written so far as the terminal shows them, each ending in a line feed. */
  text(): Promise<string>;
  /** Resolves once every line written so far is in the file. */
  flushed(): Promise<void>;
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
  const shown: string[] = [];
  let pending: Promise<void> = mkdir(folder, {recursive: true}).then(
    () => undefined,
    () => undefined,
  );
  return {
    file,
    write: line => {
      const text = elapsedLine(start, line);
      const index = shown.length;
      shown.push(text);
      const fileText = fileLine(line);
      pending = pending.then(() =>
        appendFile(file, `${fileText}\n`).catch(() => undefined),
      );
      for (const listener of listeners) {
        listener(index, text);
      }
    },
    text: () => Promise.resolve(shown.map(text => `${text}\n`).join('')),
    flushed: () => pending,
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
