/**
 * @fileoverview The two steps around the declared forwards that keep `requireLocalPort` from core while they open: the
 * clearing before them and the restoring after them, through a record beside the machine settings of what the file is
 * owed, so that an interrupted connect is made good by the next one and a user's removal is left alone.
 */

import type {HostChannel} from 'lib-host';
import {parse} from 'jsonc-parser';
import {isRecord} from '../extensions/extension-list.ts';
import {
  type MachineSettings,
  type MachineSettingsWrite,
  pendingFileOf,
  readMarkedFile,
  removeFileOver,
  settingsFileOf,
  updateMachineSettings,
  writeFileOver,
} from '../settings/machine-settings.ts';
import {
  requireLocalPortHeldIn,
  withoutRequireLocalPortIn,
} from './port-attributes.ts';

/** The record of what the file is owed, or why it could not be read. */
type Pending =
  | {kind: 'none'}
  | {kind: 'owed'; settings: MachineSettings}
  | {kind: 'failed'; detail: string};

/** Reads the pending record under `dataFolder`; an empty or missing one, or one that is no object, is none. */
async function pendingOf(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<Pending> {
  const read = await readMarkedFile(
    channel,
    pendingFileOf(dataFolder),
    undefined,
    cancellation,
  );
  if (read.kind === 'failed') {
    return read;
  }
  const settings: unknown =
    read.kind === 'read'
      ? parse(read.text, [], {allowTrailingComma: true})
      : undefined;
  return isRecord(settings) ? {kind: 'owed', settings} : {kind: 'none'};
}

/**
 * Removes `requireLocalPort` from the port attributes of the machine settings file under `dataFolder`, when it holds
 * any. The entries it takes out are first written to the pending record, unless one is there already: that one is
 * what an earlier connect left owing and it stands.
 */
export async function clearRequireLocalPort(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const pending = await pendingOf(channel, dataFolder, cancellation);
  if (pending.kind === 'failed') {
    return pending;
  }
  const file = await readMarkedFile(
    channel,
    settingsFileOf(dataFolder),
    undefined,
    cancellation,
  );
  if (file.kind === 'failed') {
    return file;
  }
  const held = requireLocalPortHeldIn(
    file.kind === 'read'
      ? parse(file.text, [], {allowTrailingComma: true})
      : undefined,
  );
  if (Object.keys(held).length === 0) {
    return {kind: 'unchanged'};
  }
  if (pending.kind === 'none') {
    const recorded = await writeFileOver(
      channel,
      pendingFileOf(dataFolder),
      JSON.stringify(held),
      'pending record not written',
      cancellation,
    );
    if (recorded.kind === 'failed') {
      return recorded;
    }
  }
  return updateMachineSettings(
    channel,
    dataFolder,
    withoutRequireLocalPortIn,
    cancellation,
  );
}

/**
 * Writes what the pending record holds into the machine settings file under `dataFolder` and deletes the record;
 * nothing when there is no record.
 */
export async function restoreRequireLocalPort(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<MachineSettingsWrite> {
  const pending = await pendingOf(channel, dataFolder, cancellation);
  if (pending.kind !== 'owed') {
    return pending.kind === 'failed' ? pending : {kind: 'unchanged'};
  }
  const written = await updateMachineSettings(
    channel,
    dataFolder,
    () => pending.settings,
    cancellation,
  );
  return written.kind === 'failed'
    ? written
    : removeFileOver(channel, pendingFileOf(dataFolder), cancellation);
}
