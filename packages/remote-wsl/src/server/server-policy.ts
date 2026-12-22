/**
 * @fileoverview D7's `policy` operation: the lib-server parameters of a WSL connect, from the product's profile, the
 * settings snapshot, the distro's version and home, and whether the licence is accepted. Nothing here reads an editor
 * setting or a file.
 */

import type {OverridePolicy, OverrideValue, ProductProfile} from 'lib-product';
import {OVERRIDE_POLICIES, serverDataFolderNameOrDefault} from 'lib-product';
import {
  type RuntimeOptions,
  type ServerPolicyRecord,
  wslPolicy,
} from 'lib-server';
import {fileWatcherPolling} from './file-watcher-polling.ts';

/** What one setting holds in each layer, as the editor's `inspect` reports it. */
export interface SettingLayers {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

/** What the window the connect belongs to opens: a folder, a `.code-workspace` file, or nothing. */
export type WindowKind = 'folder' | 'workspaceFile' | 'empty';

/** The settings a WSL connect reads, each as its effective value. */
export interface WslServerSettings {
  scriptLessStartup: unknown;
  polling: unknown;
  pollingInterval: unknown;
  /** The user layer's value alone, `true` when the user set none. */
  useShellEnvironment: unknown;
}

/** The setting keys of a WSL connect. */
const KEYS = {
  scriptLessStartup: 'remote.WSL.experimental.scriptLessStartup',
  polling: 'remote.WSL.fileWatcher.polling',
  pollingInterval: 'remote.WSL.fileWatcher.pollingInterval',
  useShellEnvironment: 'remote.WSL.useShellEnvironment',
  serverDownloadUrlTemplate: 'remote.WSL.serverDownloadUrlTemplate',
} as const;

/**
 * The settings a connect reads, from `inspect` (the editor's, asked for the folder resource only for a window that opens
 * a folder: a `.code-workspace` window has none). Each key but `useShellEnvironment` takes the folder's value before
 * the workspace's and the workspace's before the user's, and the folder's counts before the folder is trusted. The
 * shell environment is read from the user layer alone.
 */
export function wslServerSettingsOf(
  inspect: (key: string, withFolderResource: boolean) => SettingLayers,
  window: WindowKind,
): WslServerSettings {
  const withFolderResource = window === 'folder';
  function effective(key: string): unknown {
    const layers = inspect(key, withFolderResource);
    return (
      layers.workspaceFolderValue ?? layers.workspaceValue ?? layers.globalValue
    );
  }
  return {
    scriptLessStartup: effective(KEYS.scriptLessStartup),
    polling: effective(KEYS.polling),
    pollingInterval: effective(KEYS.pollingInterval),
    useShellEnvironment:
      inspect(KEYS.useShellEnvironment, false).globalValue ?? true,
  };
}

/**
 * `remote.WSL.serverDownloadUrlTemplate` as the user wrote it, from the user layer alone and named as that layer; none
 * when the user set no text or an empty one.
 */
export function wslOverrideOf(
  inspect: (key: string, withFolderResource: boolean) => SettingLayers,
): OverrideValue | undefined {
  const {globalValue} = inspect(KEYS.serverDownloadUrlTemplate, false);
  return typeof globalValue === 'string' && globalValue !== ''
    ? {value: globalValue, layer: 'defaultProfileUser'}
    : undefined;
}

/** lib-product's override policy of Remote - WSL, out of `policies`; a table without it is a build fault. */
export function wslOverridePolicy(
  policies: typeof OVERRIDE_POLICIES = OVERRIDE_POLICIES,
): OverridePolicy {
  const policy = policies['remote-wsl'];
  if (policy === undefined) {
    throw new Error('lib-product names no override policy for remote-wsl');
  }
  return policy;
}

/** The distro a connect goes to: its WSL version and the home of the user the server runs as. */
export interface PolicyDistro {
  version: 1 | 2;
  home: string;
}

/** The place of the setup file the install and start scripts source: `<home>/<serverDataFolderName>/server-env-setup`. */
export function setupFilePathOf(
  home: string,
  profile: Pick<ProductProfile, 'serverDataFolderName' | 'applicationName'>,
): string {
  return `${home}/${serverDataFolderNameOrDefault(profile)}/server-env-setup`;
}

/** What `policy` hands to lib-server: the policy record, and the two start options the caller decides. */
export interface ServerPolicy {
  policy: ServerPolicyRecord;
  start: Pick<
    RuntimeOptions,
    'licenceAccepted' | 'fileWatcherPollingMilliseconds'
  >;
}

/**
 * The parameters of a WSL connect: the install mode, the requirements check and the cleanup follow the script-less
 * setting (only the boolean `true` counts), the setup file is at `setupFilePathOf`, the licence switch follows
 * `licenceAccepted`, and the file watcher's polling is the milliseconds of `fileWatcherPolling` for the distro's version.
 */
export function serverPolicyOf(
  profile: Pick<ProductProfile, 'serverDataFolderName' | 'applicationName'>,
  settings: WslServerSettings,
  distro: PolicyDistro,
  licenceAccepted: boolean,
): ServerPolicy {
  return {
    policy: wslPolicy({
      scriptLessStartup: settings.scriptLessStartup === true,
      environmentSetupPath: setupFilePathOf(distro.home, profile),
    }),
    start: {
      licenceAccepted,
      fileWatcherPollingMilliseconds: fileWatcherPolling(
        distro.version,
        settings.polling,
        settings.pollingInterval,
      ),
    },
  };
}
