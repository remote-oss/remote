/**
 * @fileoverview The paths a command gives the CLI in a WSL distro: the folder and the configuration file as the distro
 * reads them, and the folder the container's `devcontainer.local_folder` label names, so that a folder reached by
 * either route finds the same container.
 */

import type {PathMapper} from 'lib-wsl';
import type {DevContainerFolder} from '../authority/payload.ts';
import {type DistroChoice, labelFolderOf} from './engine-host-of.ts';
import type {RegisteredDistro} from './wsl-distro-check.ts';

/** The folder and configuration file as the CLI in a distro reads them, and the folder the container's label names. */
export interface DistroPaths {
  workspaceFolder: string;
  configFile: string;
  labelFolder: string;
}

/**
 * The paths of `folder` for the CLI in `distro`, chosen by `choice`: a Windows folder of the settings' route and its
 * files are asked of the mapper, a folder of the share or a `wsl` window is the distro's already, and a configuration
 * file the payload names by a `wsl` window's URI is the URI's path. Why a path has none, when one hasn't.
 */
export async function distroPathsOf(
  folder: DevContainerFolder,
  choice: DistroChoice,
  distro: RegisteredDistro,
  mapper: PathMapper,
  cancellation: AbortSignal,
): Promise<DistroPaths | {detail: string}> {
  /** The path in the distro of the Windows path `windowsPath`, or why it has none. */
  async function linuxPathOf(
    windowsPath: string,
  ): Promise<{linuxPath: string} | {detail: string}> {
    const mapped = await mapper.toDistro(windowsPath, distro, cancellation);
    if (mapped.kind === 'mapped') {
      return {linuxPath: mapped.mapped.linuxPath};
    }
    return {
      detail:
        mapped.kind === 'notTranslatable'
          ? `${windowsPath}: ${mapped.detail}`
          : `${windowsPath}: ${mapped.failure.kind}: ${mapped.failure.detail}`,
    };
  }
  const workspaceFolder =
    choice.chosenBy === 'settings'
      ? await linuxPathOf(folder.hostPath)
      : {linuxPath: choice.folder};
  if ('detail' in workspaceFolder) {
    return workspaceFolder;
  }
  const configFile =
    folder.configFile.scheme === 'vscode-remote'
      ? {linuxPath: folder.configFile.path}
      : await linuxPathOf(folder.configFile.fsPath ?? folder.configFile.path);
  if ('detail' in configFile) {
    return configFile;
  }
  return {
    workspaceFolder: workspaceFolder.linuxPath,
    configFile: configFile.linuxPath,
    labelFolder: labelFolderOf(choice, distro),
  };
}

/**
 * The mapper that gives a Windows path to `mapper` in its long form, as `longPathOf` reads it: a drive's mount in a
 * distro holds no 8.3 short names, so `C:\\Users\\RUNNER~1\\…` must be `C:\\Users\\runneradmin\\…` before it is
 * mapped. A path whose long form can't be read is mapped as given.
 */
export function withLongPaths(
  mapper: PathMapper,
  longPathOf: (windowsPath: string) => Promise<string>,
): PathMapper {
  return {
    toDistro: async (windowsPath, distro, cancellation) =>
      mapper.toDistro(
        await longPathOf(windowsPath).catch(() => windowsPath),
        distro,
        cancellation,
      ),
    toWindows: (distro, linuxPath, shareHost, cancellation) =>
      mapper.toWindows(distro, linuxPath, shareHost, cancellation),
  };
}
