/**
 * @fileoverview The record that a volume was made and filled by the New Dev Container command, which the connect and
 * the resolve after the reload need to open it as it is: a payload names a volume, a folder and nothing else, and no
 * shape of a payload may switch on a path that skips a check. The command writes the record, keyed by the payload,
 * before the reload. It lasts as long as the volume holds the template: a resolve keeps it, so that Reload Window and
 * a recent entry open the volume again, and clears it when it finds the folder missing or empty. It lives in the
 * extension's own `globalState`, never synced.
 */

import {
  type IntentMemento,
  peekTimedEntry,
  storeTimedEntry,
  takeTimedEntry,
} from '../state/timed-store.ts';

/** The extension's own key in `globalState`; never synced. */
const TEMPLATE_VOLUMES_KEY = 'remote-oss.remote-containers.templateVolumes';

/** How long a record lives: until a resolve finds nothing in the volume's folder. */
const TEMPLATE_VOLUME_MILLISECONDS = Number.POSITIVE_INFINITY;

/** The shape a stored record has. */
function isRecord(value: unknown): value is true {
  return value === true;
}

/** Records that the volume of `payload` was made by the command. */
export function storeTemplateVolume(
  memento: IntentMemento,
  payload: string,
  now: number,
): Promise<void> {
  return storeTimedEntry(
    memento,
    TEMPLATE_VOLUMES_KEY,
    payload,
    true,
    now,
    TEMPLATE_VOLUME_MILLISECONDS,
  );
}

/** Whether the volume of `payload` was made by the command, by a record that is still live. */
export function templateVolumeRecorded(
  memento: IntentMemento,
  payload: string,
  now: number,
): boolean {
  return (
    peekTimedEntry(
      memento,
      TEMPLATE_VOLUMES_KEY,
      payload,
      now,
      isRecord,
      TEMPLATE_VOLUME_MILLISECONDS,
    ) !== undefined
  );
}

/** Clears the record of `payload`, once its resolve found the folder missing or empty. */
export async function clearTemplateVolume(
  memento: IntentMemento,
  payload: string,
  now: number,
): Promise<void> {
  await takeTimedEntry(
    memento,
    TEMPLATE_VOLUMES_KEY,
    payload,
    now,
    isRecord,
    TEMPLATE_VOLUME_MILLISECONDS,
  );
}
