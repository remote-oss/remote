/**
 * @fileoverview The reader of the machine settings the personalization steps follow (brief-personalization §5): the
 * container's own machine settings file, then the local user's value, then the default. The container can write its own
 * file, so for a setting that sends host data into it, a value there can narrow the user's value and never widen it
 * (ruling-2044-machine-narrows).
 */

import {type ParseError, parse} from 'jsonc-parser';
import type {HostChannel} from 'lib-host';
import {readSetting, type SettingEntry} from 'lib-identifiers';
import type {DotfilesOptions} from '../cli/cli-arguments.ts';
import {settings} from '../identifiers.generated.ts';
import {readMarkedFile, settingsFileOf} from './machine-settings.ts';

/** Where a connection's Git credential helper is written: both files, only the system's, or none. */
type CredentialHelperLocation = 'global' | 'system' | 'none';

/** The machine settings of the personalization steps, as one connection follows them. */
export interface PersonalizationSettings {
  /** `dev.containers.copyGitConfig`: whether the host's Git configuration is copied into the container. */
  copyGitConfig: boolean;
  /** `dev.containers.dockerCredentialHelper`: whether the connection registers its Docker credential helper. */
  dockerCredentialHelper: boolean;
  /** `dev.containers.gitCredentialHelperConfigLocation`: where the per-connection helper is written. */
  credentialHelperLocation: CredentialHelperLocation;
  /** The `dotfiles.*` settings: what to clone into the container, `undefined` when no repository is set. */
  dotfiles: DotfilesOptions | undefined;
}

/** The user's own values, as the local user settings hold them: the current key, and the deprecated one it replaces. */
export interface LocalPersonalizationSettings {
  copyGitConfig: unknown;
  deprecatedCopyGitConfig: unknown;
  dockerCredentialHelper: unknown;
  gitCredentialHelperConfigLocation: unknown;
  deprecatedGitCredentialHelperConfigLocation: unknown;
  /** The effective user values of the three `dotfiles.*` settings, the deprecated key's counted as the pair says. */
  dotfilesRepository: unknown;
  dotfilesInstallCommand: unknown;
  dotfilesTargetPath: unknown;
}

/** The keys the container's machine settings file can narrow. */
const COPY_GIT_CONFIG_KEY = 'dev.containers.copyGitConfig';
const DOCKER_CREDENTIAL_HELPER_KEY = 'dev.containers.dockerCredentialHelper';
const LOCATION_KEY = 'dev.containers.gitCredentialHelperConfigLocation';

/** The setting's value in the user's settings: the current key's, else the deprecated key's, else unset. */
function userValueOf(current: unknown, deprecated: unknown): unknown {
  return current === undefined ? deprecated : current;
}

/** The container's machine value of `entry`, from the file's values, by the rule of the entry's pair. */
function machineValueOf(
  machine: Readonly<Record<string, unknown>>,
  entry: SettingEntry,
): unknown {
  return readSetting(
    {inspectSetting: key => ({globalValue: machine[key]})},
    entry,
  );
}

/** A value's text, when it is a string. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The dotfiles the settings name, each read as specified: the container's machine value, else the user's, else
 * unset. An empty install command or target path counts as unset, and a repository that is empty or only spaces
 * names none.
 */
function dotfilesOf(
  local: LocalPersonalizationSettings,
  machine: Readonly<Record<string, unknown>>,
): DotfilesOptions | undefined {
  const repository =
    textOf(machineValueOf(machine, settings.repository)) ??
    textOf(local.dotfilesRepository);
  if (repository === undefined || repository.trim() === '') {
    return undefined;
  }
  const installCommand =
    textOf(machineValueOf(machine, settings.installCommand)) ??
    textOf(local.dotfilesInstallCommand);
  const targetPath =
    textOf(machineValueOf(machine, settings.targetPath)) ??
    textOf(local.dotfilesTargetPath);
  return {
    repository,
    ...(installCommand === undefined || installCommand === ''
      ? {}
      : {installCommand}),
    ...(targetPath === undefined || targetPath === '' ? {} : {targetPath}),
  };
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

/** How much a location writes into the container: nothing, the system file, the system file and the user's own. */
const REACH: Readonly<Record<CredentialHelperLocation, number>> = {
  none: 0,
  system: 1,
  global: 2,
};

/** The one of two locations that sends less. */
function narrower(
  first: CredentialHelperLocation,
  second: CredentialHelperLocation,
): CredentialHelperLocation {
  return REACH[second] < REACH[first] ? second : first;
}

/**
 * The settings a connection follows. The copy and the Docker credential helper are off when either place says `false`. The location is the narrower of
 * the user's and the container's, ordered `none`, `system`, `global`: the container's file can move it toward `none`
 * and never away. The dotfiles are read as specified, with no narrowing (brief-personalization §5).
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
    dockerCredentialHelper:
      local.dockerCredentialHelper !== false &&
      machine[DOCKER_CREDENTIAL_HELPER_KEY] !== false,
    credentialHelperLocation:
      machineLocation === undefined
        ? userLocation
        : narrower(userLocation, locationOf(machineLocation)),
    dotfiles: dotfilesOf(local, machine),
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
  const read = await readMarkedFile(
    channel,
    settingsFileOf(dataFolder),
    undefined,
    cancellation,
  );
  if (read.kind === 'marked') {
    return {kind: 'failed', detail: 'the reading found a marker, not the file'};
  }
  return read.kind === 'read'
    ? {kind: 'read', values: machineValuesOf(read.text)}
    : read;
}
