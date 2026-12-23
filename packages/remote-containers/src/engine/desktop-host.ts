/**
 * @fileoverview Docker Desktop on this host over `child_process`, with no shell: whether it is installed, whether its
 * process is listed, how it is started in the background, and the waits between the re-checks. The programs and paths
 * come from the table of `docker-desktop.ts` alone.
 */

import {execFile, spawn} from 'node:child_process';
import {access} from 'node:fs/promises';
import {
  type DesktopData,
  desktopDataOf,
  type Installation,
} from './docker-desktop.ts';
import type {DesktopPorts} from './check-and-start.ts';
import type {Timing} from './start-ports.ts';

/** The real waits and clock of every provider's start: a wait ends after its time, or at once when the cancellation ends. */
export const SYSTEM_TIMING: Timing = {
  wait: (milliseconds, cancellation) =>
    new Promise(resolve => {
      const timer = setTimeout(resolve, milliseconds);
      cancellation.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        {once: true},
      );
    }),
  now: Date.now,
};

/** The ports of `platform`'s Docker Desktop; none for a host with no automatic start. */
export function desktopPortsOf(platform: string): DesktopPorts | undefined {
  const data = desktopDataOf(platform);
  return data === undefined ? undefined : desktopPortsOver(data);
}

/** Whether `program` run with `parameters` exits with 0 and prints `text`. */
function lists(
  program: string,
  parameters: readonly string[],
  text: string,
): Promise<boolean> {
  return new Promise(resolve => {
    execFile(program, [...parameters], {windowsHide: true}, (error, stdout) => {
      resolve(error === null && stdout.includes(text));
    });
  });
}

/** Whether the application of `installation` is installed. */
function isInstalled(installation: Installation): Promise<boolean> {
  return installation.kind === 'file'
    ? access(installation.path).then(
        () => true,
        () => false,
      )
    : lists(installation.program, installation.parameters, installation.text);
}

/** The ports over `data`'s programs and paths. */
export function desktopPortsOver(data: DesktopData): DesktopPorts {
  return {
    data,
    installed: () => isInstalled(data.installation),
    running: () =>
      lists(
        data.listing.program,
        data.listing.parameters,
        data.listing.processName,
      ),
    start: () => startDetached(data.start.program, data.start.parameters),
    ...SYSTEM_TIMING,
  };
}

/** Starts `program` detached, with no shell and no window, and resolves once it has started or has failed to: a program that cannot be started is no failure of a step, since the re-checks run anyway. */
export function startDetached(
  program: string,
  parameters: readonly string[],
): Promise<void> {
  return new Promise(resolve => {
    const child = spawn(program, [...parameters], {
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', () => {
      resolve();
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** Runs `program` with `parameters` to its end, with no shell and no window; its standard output when it exits with 0, and none otherwise. */
export function runCaptured(
  program: string,
  parameters: readonly string[],
  cancellation: AbortSignal,
): Promise<string | undefined> {
  return new Promise(resolve => {
    execFile(
      program,
      [...parameters],
      {windowsHide: true, signal: cancellation, timeout: 15_000},
      (error, stdout) => {
        resolve(error === null ? stdout : undefined);
      },
    );
  });
}
