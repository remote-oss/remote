/**
 * @fileoverview What the rows that watch a connect share: a reader that samples a window's surfaces until it is told to
 * stop, and the connecting toasts among the samples.
 */

import {existsSync, readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  containersLogStampedSince,
  devContainerFolder,
  editorLogsFolder,
  variable,
} from './harness.ts';
import {statusBarText, toastDetails, type ToastDetails} from './renderer.ts';

/** One reading of the window: when it was taken, the toasts, and the remote indicator's text. */
export interface Sample {
  takenAt: number;
  toasts: ToastDetails[];
  indicator: string;
  /** The core status-bar progress text (S085's surface), empty while core shows no progress. */
  progress: string;
}

/** Reads every 100 ms until `stop` is called; a reading that fails because the window reloads is skipped. */
export function sampled<Reading>(
  read: () => Promise<Reading>,
  pauseMilliseconds = 100,
): {
  stop(): Promise<Reading[]>;
} {
  const readings: Reading[] = [];
  const gate = {done: false};
  const loop = (async () => {
    while (!gate.done) {
      try {
        readings.push(await read());
      } catch {
        // The window is reloading.
      }
      await new Promise(resolve => setTimeout(resolve, pauseMilliseconds));
    }
  })();
  return {
    stop: async () => {
      gate.done = true;
      await loop;
      return readings;
    },
  };
}

/**
 * Samples window `name`'s toasts, remote indicator and core status-bar progress (S085's surface, the entry core adds
 * only while a window progress runs) every 100 ms until `stop` is called.
 */
export function sampling(name: string): {stop(): Promise<Sample[]>} {
  return sampled(async () => ({
    takenAt: Date.now(),
    toasts: await toastDetails(name),
    indicator: await statusBarText(name, 'status.host'),
    progress: await statusBarText(name, 'status.progress'),
  }));
}

/** The connecting toasts of every sample, in order. */
export function connectingOf(samples: readonly Sample[]): ToastDetails[] {
  return samples.flatMap(sample =>
    sample.toasts.filter(toast => toast.message.startsWith('Connecting')),
  );
}

/** A folder that builds a Dockerfile with a slow step, so the connect lasts long enough to be sampled. */
export function slowBuildFolder(
  folderName: string,
  title: string,
  step = 'sleep 5',
): string {
  const folder = devContainerFolder(folderName, {
    name: title,
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
  });
  writeFileSync(
    path.join(folder, '.devcontainer', 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN ${step}; echo ${folderName}-${String(Date.now())}\n`,
  );
  return folder;
}

/** The log files the Dev Containers extension has written so far, one for each activation, below the editor's logs. */
export function activationLogFiles(): string[] {
  const logs = editorLogsFolder();
  return existsSync(logs)
    ? readdirSync(logs, {recursive: true, encoding: 'utf8'}).filter(file =>
        path.basename(file).startsWith('remoteContainers-'),
      )
    : [];
}

/**
 * When the resolve began among the lines of the Dev Containers log after the first `mark` of them (a count taken
 * earlier), from its `Resolving Remote` line; NaN when none has one. The harness cannot read a window while it reloads,
 * so a pause is counted from this time.
 */
export function resolveStartedSince(mark: number): number {
  const found = containersLogStampedSince(mark)
    .map(line => /^(\S+) \[info\] Resolving Remote$/.exec(line)?.[1])
    .find(each => each !== undefined);
  return Date.parse(found ?? '');
}
