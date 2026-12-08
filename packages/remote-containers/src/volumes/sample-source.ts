/**
 * @fileoverview The record that a sample's address was picked from our table, which the resolve after the reload needs
 * to ask no clone warning for it: the command writes the exact address before it reloads the window, and the
 * resolve takes it once, when it is about to clone that very address. The record lives in the extension's own
 * `globalState`, never synced, for five minutes; nothing in a window's authority can stand for it.
 */

import {
  storeTimedEntry,
  takeTimedEntry,
  type IntentMemento,
} from '../state/timed-store.ts';

/** The extension's own key in `globalState`; never synced. */
const SAMPLE_SOURCES_KEY = 'remote-oss.remote-containers.pickedSampleSources';

/** The shape a stored record has. */
function isRecord(value: unknown): value is true {
  return value === true;
}

/** Records that the address `url` was picked from the table of samples. */
export function storeSampleSource(
  memento: IntentMemento,
  url: string,
  now: number,
): Promise<void> {
  return storeTimedEntry(memento, SAMPLE_SOURCES_KEY, url, true, now);
}

/** Takes the record of `url` once: whether the address was picked from the table, and is no longer recorded. */
export async function takeSampleSource(
  memento: IntentMemento,
  url: string,
  now: number,
): Promise<boolean> {
  return (
    (await takeTimedEntry(memento, SAMPLE_SOURCES_KEY, url, now, isRecord)) !==
    undefined
  );
}
