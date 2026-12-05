/**
 * @fileoverview The reader of the machine settings the personalization steps follow (brief-personalization §5): the
 * container's own machine settings file, then the local user's value, then the default. The container can write its own
 * file, so for a setting that sends host data into it, a value there can narrow the user's value and never widen it
 * (ruling-2044-machine-narrows).
 */

import {type ParseError, parse} from 'jsonc-parser';
import type {HostChannel} from 'lib-host';
import {readSettingsFile, settingsFileOf} from './machine-settings.ts';

/** Where a connection's Git credential helper is written: both files, only the system's, or none. */
type CredentialHelperLocation = 'global' | 'system' | 'none';

/** The machine settings of the personalization steps, as one connection follows them. */
export interface PersonalizationSettings {
  /** `dev.containers.copyGitConfig`: whether the host's Git configuration is copied into the container. */
  copyGitConfig: boolean;
  /** `dev.containers.gitCredentialHelperConfigLocation`: where the per-connection helper is written. */
  credentialHelperLocation: CredentialHelperLocation;
}

/** The user's own values, as the local user settings hold them: the current key, and the deprecated one it replaces. */
export interface LocalPersonalizationSettings {
  copyGitConfig: unknown;
  deprecatedCopyGitConfig: unknown;
  gitCredentialHelperConfigLocation: unknown;
  deprecatedGitCredentialHelperConfigLocation: unknown;
}

/** The keys the container's machine settings file can narrow. */
const COPY_GIT_CONFIG_KEY = 'dev.containers.copyGitConfig';
const LOCATION_KEY = 'dev.containers.gitCredentialHelperConfigLocation';

/** The setting's value in the user's settings: the current key's, else the deprecated key's, else unset. */
function userValueOf(current: unknown, deprecated: unknown): unknown {
  return current === undefined ? deprecated : current;
}

/**
 * The location a value names: exactly `none` or `global`, the empty string and an unset value as `global`; any other
 * value, an out-of-enum one too, as `system`.
 */
function locationOf(value: unknown): CredentialHelperLocation {
  if (value === undefined || value === '' || value === 'global') {
    return 'global';
  }
  return value === 'none' ? 'none' : 'system';
}

/**
 * The container's machine settings, as the file's text holds them: nothing for text that is not valid JSON with
 * comments, which the editor ignores whole, and for a value that is not an object.
 */
export function machineValuesOf(
  text: string,
): Readonly<Record<string, unknown>> {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, {allowTrailingComma: true});
  return errors.length > 0 ||
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
    ? {}
    : (value as Record<string, unknown>);
}

/**
 * The settings a connection follows. The copy is off when either place says `false`. The location is `none` when the
 * user's value says so; otherwise the container's value applies, when it holds one.
 */
export function personalizationSettingsOf(
  local: LocalPersonalizationSettings,
  machine: Readonly<Record<string, unknown>>,
): PersonalizationSettings {
  const userCopy = userValueOf(
    local.copyGitConfig,
    local.deprecatedCopyGitConfig,
  );
  const userLocation = locationOf(
    userValueOf(
      local.gitCredentialHelperConfigLocation,
      local.deprecatedGitCredentialHelperConfigLocation,
    ),
  );
  const machineLocation = machine[LOCATION_KEY];
  return {
    copyGitConfig: userCopy !== false && machine[COPY_GIT_CONFIG_KEY] !== false,
    credentialHelperLocation:
      userLocation === 'none' || machineLocation === undefined
        ? userLocation
        : locationOf(machineLocation),
  };
}

/** How reading the container's machine settings ended: its values, or why none were read. */
export type MachineValuesRead =
  | {kind: 'read'; values: Readonly<Record<string, unknown>>}
  | {kind: 'failed'; detail: string};

/** The values of the container's machine settings file under the server's `dataFolder`; a missing file holds none. */
export async function readMachineValues(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<MachineValuesRead> {
  const read = await readSettingsFile(
    channel,
    settingsFileOf(dataFolder),
    cancellation,
  );
  return read.kind === 'read'
    ? {kind: 'read', values: machineValuesOf(read.text)}
    : read;
}
