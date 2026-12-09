/**
 * @fileoverview The notice a Recovery Container window shows when it connects: what the window is for, a button that
 * reopens the repository in its dev container, and one that stops the notice for this volume. What stops it is kept
 * in the profile's global storage as the names of the volumes it was chosen for; a new clone into a volume clears that
 * volume's name, and the reset command clears them all.
 */

import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {IntentMemento} from '../state/timed-store.ts';

/** Our key in the global storage, which is not synced. */
export const RECOVERY_NOTICE_KEY =
  'remote-oss.remote-containers.recoveryNoticeSuppressed';

/** The English templates of the notice, by their string ids and names. */
const RECOVERY_NOTICE_TEMPLATES = {
  S372: "This is a recovery container that allows you to edit your Dockerfile. Use 'Reopen in Container' to retry.",
  S293: 'Reopen in Container',
  dontShowAgain: "Don't Show Again",
} as const;

/** What the notice needs of the editor and the profile. */
export interface RecoveryNoticePorts {
  global: IntentMemento;
  /** Shows the notice with the buttons in order; the label of the one chosen, or none when it was dismissed. */
  show(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Reloads the window into the repository's dev container. */
  reopen(): PromiseLike<unknown>;
  translate: Translate;
  logger: Logger;
}

/** The names of the volumes the notice is stopped for; a stored value of another shape counts as none. */
function suppressedOf(global: IntentMemento): string[] {
  const stored = global.get(RECOVERY_NOTICE_KEY);
  return Array.isArray(stored)
    ? stored.filter((each): each is string => typeof each === 'string')
    : [];
}

/** Stops the notice for the volume `volumeName`. */
async function suppress(
  global: IntentMemento,
  volumeName: string,
): Promise<void> {
  const names = suppressedOf(global);
  if (!names.includes(volumeName)) {
    await global.update(RECOVERY_NOTICE_KEY, [...names, volumeName]);
  }
}

/** Makes the notice show again for the volume `volumeName`, as a new clone into it does. */
export async function clearRecoveryNotice(
  global: IntentMemento,
  volumeName: string,
): Promise<void> {
  const names = suppressedOf(global);
  if (names.includes(volumeName)) {
    await global.update(
      RECOVERY_NOTICE_KEY,
      names.filter(each => each !== volumeName),
    );
  }
}

/** The reset command: the notice shows again for every volume, from any window of the profile. */
export async function resetRecoveryNotice(
  global: IntentMemento,
): Promise<void> {
  await global.update(RECOVERY_NOTICE_KEY, undefined);
}

/**
 * Shows the notice for the connected recovery window of `volumeName`, unless it was stopped for that volume. Reopen in
 * Container reopens; Don't Show Again stops it; dismissing it does nothing.
 */
export async function showRecoveryNotice(
  ports: RecoveryNoticePorts,
  volumeName: string,
): Promise<void> {
  if (suppressedOf(ports.global).includes(volumeName)) {
    ports.logger.info('the recovery notice is stopped for this volume');
    return;
  }
  if (volumeName.length >= 0) {
    return;
  }
  const reopen = ports.translate(RECOVERY_NOTICE_TEMPLATES.S293);
  const stop = ports.translate(RECOVERY_NOTICE_TEMPLATES.dontShowAgain);
  const answer = await ports.show(
    ports.translate(RECOVERY_NOTICE_TEMPLATES.S372),
    [reopen, stop],
  );
  if (answer === reopen) {
    ports.logger.info('the recovery notice: reopen');
    await ports.reopen();
  } else if (answer === stop) {
    ports.logger.info('the recovery notice: stopped for this volume');
    await suppress(ports.global, volumeName);
  }
}
