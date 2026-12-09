/**
 * @fileoverview What a Recovery Container window does once it is connected: it opens the repository's dev container
 * configuration as a preview, then the failed attempt's log beside it when one was left, and shows the recovery notice.
 */

import {
  type RecoveryNoticePorts,
  showRecoveryNotice,
} from './recovery-notice.ts';
import type {DevContainerVolume} from './volume-payload.ts';

/** Where a repository keeps its configuration, in the order they are looked for. */
const CONFIGURATION_FILES = [
  '.devcontainer/devcontainer.json',
  '.devcontainer.json',
] as const;

/** How often the remote is asked for the configuration while the window's file system is not ready, and the wait between asks. */
const OPEN_ATTEMPTS = 15;
const OPEN_WAIT_MILLISECONDS = 2000;

/** What the window needs besides the notice. */
export interface RecoveryWindowPorts extends RecoveryNoticePorts {
  /** Whether the file at `address` exists in the window's remote. */
  exists(address: string): Promise<boolean>;
  /** Resolves after `milliseconds`. */
  wait(milliseconds: number): Promise<void>;
  /** Opens the file at `address` in a preview tab. */
  openPreview(address: string): PromiseLike<unknown>;
  /** The failed attempt's log left for the volume `volumeName`, taken once; undefined when none was left. */
  takeLog(volumeName: string): string | undefined;
  /** Whether the file `file` of this machine exists. */
  logExists(file: string): PromiseLike<boolean>;
  /** Opens the log `file` in a second, unfocused group beside the configuration. */
  openLog(file: string): PromiseLike<unknown>;
}

/** The address of the repository's file `name` in the window of `authority`. */
function addressOf(
  authority: string,
  target: DevContainerVolume,
  name: string,
): string {
  return `vscode-remote://${authority}/workspaces/${encodeURIComponent(target.folder)}/${name}`;
}

/** Opens the configuration the repository has, the first of the two places; a repository with none is logged. */
async function openConfiguration(
  ports: RecoveryWindowPorts,
  authority: string,
  target: DevContainerVolume,
): Promise<void> {
  for (const name of CONFIGURATION_FILES) {
    const address = addressOf(authority, target, name);
    if (await ports.exists(address)) {
      await ports.openPreview(address);
      return;
    }
  }
  ports.logger.info('the repository has no configuration file to open');
}

/**
 * Opens the configuration once the window's file system answers: the editor connects it after the resolve settled, so
 * the first asks may fail. The last failure is logged, and the notice does not wait for it.
 */
async function openWhenReady(
  ports: RecoveryWindowPorts,
  authority: string,
  target: DevContainerVolume,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await openConfiguration(ports, authority, target);
      return;
    } catch (caught: unknown) {
      if (attempt === OPEN_ATTEMPTS) {
        ports.logger.warn(
          `the configuration could not be opened: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
        return;
      }
      await ports.wait(OPEN_WAIT_MILLISECONDS);
    }
  }
}

/** The log left for the window of `volumeName`, taken once; a handoff that cannot be read is logged and is none. */
function logLeftFor(
  ports: RecoveryWindowPorts,
  volumeName: string,
): string | undefined {
  try {
    return ports.takeLog(volumeName);
  } catch (caught: unknown) {
    ports.logger.warn(
      `the log of the attempt could not be read: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
    return undefined;
  }
}

/** Opens the log `logFile` beside the configuration when it exists; a failure is logged. */
async function openLogBeside(
  ports: RecoveryWindowPorts,
  logFile: string | undefined,
): Promise<void> {
  try {
    if (logFile !== undefined && (await ports.logExists(logFile))) {
      await ports.openLog(logFile);
    }
  } catch (caught: unknown) {
    ports.logger.warn(
      `the log of the attempt could not be opened: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }
}

/** Called once the recovery window of `target` is connected, and again after each reload. */
export async function recoveryWindowConnected(
  ports: RecoveryWindowPorts,
  authority: string,
  target: DevContainerVolume,
): Promise<void> {
  const logFile = logLeftFor(ports, target.volumeName);
  await Promise.all([
    openWhenReady(ports, authority, target).then(() =>
      openLogBeside(ports, logFile),
    ),
    showRecoveryNotice(ports, target.volumeName),
  ]);
}
