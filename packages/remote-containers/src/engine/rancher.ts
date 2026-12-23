/**
 * @fileoverview What C2 knows of Rancher Desktop (step 6 of the provider adaptation: the extension's own knowledge of each provider,
 * which no setting can change): where its command line `rdctl` is, the two commands of it that are ever run, and how
 * its container engine mode is read. `rdctl set` is never run, and `rdctl start` is run with no setting flag, so
 * Rancher Desktop's settings are never changed (step 3).
 */

import path from 'node:path';
import type {Starter} from './start-ports.ts';

/** The engine mode of Rancher Desktop: `moby` is its dockerd engine; in `containerd` it offers no Docker API. */
export type RancherMode = 'moby' | 'containerd';

/** The program name of Rancher Desktop's command line. */
export const RDCTL_PROGRAM = 'rdctl';

/** `rdctl list-settings` prints the current settings as JSON; the application must be running for it. */
export const RDCTL_LIST_SETTINGS = ['list-settings'] as const;

/** `rdctl start` starts the application when it is not running; with no flag it changes no setting. */
export const RDCTL_START = ['start'] as const;

/** The only argument lists of `rdctl` the extension ever runs. */
export type RdctlArguments = typeof RDCTL_LIST_SETTINGS | typeof RDCTL_START;

/** Where the installer puts `rdctl` on each platform (Rancher Desktop's documentation), the folders of the machine-wide and the per-user install on Windows. */
export function rdctlPlacesOf(
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Rancher Desktop.app/Contents/Resources/resources/darwin/bin/rdctl',
    ];
  }
  if (platform === 'win32') {
    return [
      {base: environment.ProgramFiles, folders: ['Rancher Desktop']},
      {
        base: environment.LOCALAPPDATA,
        folders: ['Programs', 'Rancher Desktop'],
      },
    ].flatMap(({base, folders}) =>
      base === undefined || base === ''
        ? []
        : [
            path.win32.join(
              base,
              ...folders,
              'resources',
              'resources',
              'win32',
              'bin',
              'rdctl.exe',
            ),
          ],
    );
  }
  return ['/opt/rancher-desktop/resources/resources/linux/bin/rdctl'];
}

/** Where Rancher Desktop keeps its `settings.json`, whether it runs or not (its configuration folder, per platform). */
export function rancherSettingsFileOf(
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
  home: string,
): string | undefined {
  if (platform === 'darwin') {
    return path.posix.join(
      home,
      'Library',
      'Preferences',
      'rancher-desktop',
      'settings.json',
    );
  }
  if (platform === 'win32') {
    const base = environment.LOCALAPPDATA;
    return base === undefined || base === ''
      ? undefined
      : path.win32.join(base, 'rancher-desktop', 'settings.json');
  }
  return path.posix.join(home, '.config', 'rancher-desktop', 'settings.json');
}

/** Whether a parsed value is an object that has properties. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The mode a settings document names: `containerEngine.name`, `moby` for dockerd and `containerd`; nothing when the text
 * is not JSON, has no such name or names another engine. Nothing else of the document is read.
 */
export function modeOfSettings(text: string): RancherMode | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const engine = isRecord(parsed) ? parsed.containerEngine : undefined;
  const name = isRecord(engine) ? engine.name : undefined;
  return name === 'moby' || name === 'containerd' ? name : undefined;
}

/** Where the engine mode can be read from. */
export interface RancherSources {
  /** The output of `rdctl list-settings`; none when Rancher Desktop is not running or `rdctl` is not there. */
  listSettings(cancellation: AbortSignal): Promise<string | undefined>;
  /** The text of the `settings.json` file; none when there is none. */
  settingsFile(): Promise<string | undefined>;
}

/**
 * The engine mode of Rancher Desktop: what the running application says through `rdctl list-settings`, which is
 * the effective value, and else what its settings file says, which is all there is while it is stopped. Nothing when
 * neither says: that is no mode, and nothing is started for it.
 */
export async function rancherModeOf(
  sources: RancherSources,
  cancellation: AbortSignal,
): Promise<RancherMode | undefined> {
  const live = await sources.listSettings(cancellation);
  const fromLive = live === undefined ? undefined : modeOfSettings(live);
  if (fromLive !== undefined) {
    return fromLive;
  }
  const file = await sources.settingsFile();
  return file === undefined ? undefined : modeOfSettings(file);
}

/** What the check-and-start step and the offers need of Rancher Desktop. */
export interface RancherPorts extends Starter {
  /** Whether `rdctl` is on the editor's PATH or at the installer's place. */
  installed(): Promise<boolean>;
  /** The engine mode, read by `rancherModeOf`. */
  mode(cancellation: AbortSignal): Promise<RancherMode | undefined>;
}
