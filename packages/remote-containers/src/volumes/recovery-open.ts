/**
 * @fileoverview "Edit devcontainer.json in Recovery Container" from a failing window of a clone in a volume: the pick is
 * recorded and the recovery container's window opens. A recovery window that failed reloads instead, because core only
 * focuses a window when asked to open the folder it already shows.
 */

import type {Logger} from 'lib-log';
import {volumeWindowUriOf} from './clone-command.ts';
import {recoveryTargetOf} from './recovery-container.ts';
import {volumeTargetOf} from './volume-payload.ts';

/** The authority prefix of a dev container window. */
const AUTHORITY_PREFIX = 'dev-container+';

/** What opening the recovery container needs of the editor and the profile. */
export interface RecoveryOpenPorts {
  logger: Logger;
  /** The remote authority of the window the button was chosen in, if it has one. */
  remoteAuthority: string | undefined;
  /** Records that the user asked for the recovery of `volumeName`. */
  recordPick(volumeName: string): Promise<void>;
  /** Leaves the failed attempt's log `logFile` for the recovery window of `volumeName`. */
  keepLog(volumeName: string, logFile: string): Promise<void>;
  /** Opens `uri` in this window. */
  openFolder(uri: string): PromiseLike<unknown>;
  /** Reloads this window. */
  reloadWindow(): PromiseLike<unknown>;
}

/**
 * Opens the recovery container of the window's volume, or runs it again when the window is that recovery container, and
 * leaves it the log of the failed attempt when there is one; a log that could not be left is only logged.
 */
export async function openRecoveryContainer(
  ports: RecoveryOpenPorts,
  logFile: string | undefined,
): Promise<void> {
  const authority = ports.remoteAuthority ?? '';
  const volume = authority.startsWith(AUTHORITY_PREFIX)
    ? volumeTargetOf(authority.slice(AUTHORITY_PREFIX.length))
    : undefined;
  const recovery =
    volume === undefined ? undefined : recoveryTargetOf(volume, 'typed');
  if (volume === undefined || recovery === undefined) {
    ports.logger.error('the window is no clone in a volume to recover');
    return;
  }
  await ports.recordPick(recovery.volumeName);
  if (logFile !== undefined) {
    try {
      await ports.keepLog(recovery.volumeName, logFile);
    } catch (caught) {
      ports.logger.warn(
        `the log of the attempt could not be kept for the recovery window: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
  }
  if (volume.recovery === true) {
    ports.logger.info(
      `the recovery container of the volume ${recovery.volumeName} is set up again`,
    );
    await ports.reloadWindow();
    return;
  }
  await ports.openFolder(volumeWindowUriOf(recovery));
}
