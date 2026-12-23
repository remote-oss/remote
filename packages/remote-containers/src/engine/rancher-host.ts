/**
 * @fileoverview Rancher Desktop on this host over `child_process`, with no shell: where its `rdctl` is, whether the
 * application answers, its engine mode, and how it is started in the background. The programs come from
 * `rancher.ts` alone, and the only commands run are `rdctl list-settings` and `rdctl start`.
 */

import {execFile, spawn} from 'node:child_process';
import {access, readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {SYSTEM_TIMING} from './desktop-host.ts';
import {desktopDataOf} from './docker-desktop.ts';
import {
  RDCTL_LIST_SETTINGS,
  RDCTL_PROGRAM,
  RDCTL_START,
  type RancherPorts,
  rancherModeOf,
  rancherSettingsFileOf,
  rdctlPlaceOf,
  type RdctlArguments,
} from './rancher.ts';

/** What the ports read of the host: the programs and files it has, and what it runs. */
export interface RancherHost {
  platform: string;
  environment: Readonly<Record<string, string | undefined>>;
  home: string;
  /** Whether a file is there. */
  exists(file: string): Promise<boolean>;
  /** The text of a file; none when it cannot be read. */
  read(file: string): Promise<string | undefined>;
  /** Runs `rdctl` to its end; its standard output when it exited with 0, and none otherwise. */
  run(
    file: string,
    parameters: RdctlArguments,
    cancellation: AbortSignal,
  ): Promise<string | undefined>;
  /** Starts `rdctl` detached; a program that cannot be started is no failure. */
  startDetached(file: string, parameters: RdctlArguments): Promise<void>;
}

/** The first folder of `searchPath` that holds `rdctl`, else the installer's place when it holds one. */
async function rdctlFileOf(host: RancherHost): Promise<string | undefined> {
  const paths = host.platform === 'win32' ? path.win32 : path.posix;
  const name =
    host.platform === 'win32' ? `${RDCTL_PROGRAM}.exe` : RDCTL_PROGRAM;
  const folders = (host.environment.PATH ?? '')
    .split(paths.delimiter)
    .filter(folder => folder !== '');
  const candidates = [
    ...folders.map(folder => paths.join(folder, name)),
    rdctlPlaceOf(host.platform, host.environment),
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && (await host.exists(candidate))) {
      return candidate;
    }
  }
  return undefined;
}

/** The ports of Rancher Desktop over `host`, which waits as the host's Docker Desktop does; none for a host with no table. */
export function rancherPortsOver(host: RancherHost): RancherPorts | undefined {
  const data = desktopDataOf(host.platform);
  if (data === undefined) {
    return undefined;
  }
  async function listed(
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const file = await rdctlFileOf(host);
    return file === undefined
      ? undefined
      : host.run(file, RDCTL_LIST_SETTINGS, cancellation);
  }
  return {
    schedule: data,
    installed: async () => (await rdctlFileOf(host)) !== undefined,
    mode: cancellation =>
      rancherModeOf(
        {
          listSettings: listed,
          settingsFile: async () => {
            const file = rancherSettingsFileOf(
              host.platform,
              host.environment,
              host.home,
            );
            return file === undefined ? undefined : host.read(file);
          },
        },
        cancellation,
      ),
    running: async () =>
      (await listed(new AbortController().signal)) !== undefined,
    start: async () => {
      const file = await rdctlFileOf(host);
      if (file !== undefined) {
        await host.startDetached(file, RDCTL_START);
      }
    },
    ...SYSTEM_TIMING,
  };
}

/** The host of this machine: its files and its child processes, started with no shell. */
export function systemRancherHost(
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
): RancherHost {
  return {
    platform,
    environment,
    home: os.homedir(),
    exists: file =>
      access(file).then(
        () => true,
        () => false,
      ),
    read: file => readFile(file, 'utf8').catch(() => undefined),
    run: (file, parameters, cancellation) =>
      new Promise(resolve => {
        execFile(
          file,
          [...parameters],
          {windowsHide: true, signal: cancellation, timeout: 15_000},
          (error, stdout) => {
            resolve(error === null ? stdout : undefined);
          },
        );
      }),
    startDetached: (file, parameters) =>
      new Promise(resolve => {
        const child = spawn(file, [...parameters], {
          shell: false,
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.once('error', () => {
          resolve();
        });
        child.once('spawn', () => {
          child.unref();
          resolve();
        });
      }),
  };
}

/** The ports of Rancher Desktop on this machine; none for a host with no table. */
export function rancherPortsOf(
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
): RancherPorts | undefined {
  return rancherPortsOver(systemRancherHost(platform, environment));
}
