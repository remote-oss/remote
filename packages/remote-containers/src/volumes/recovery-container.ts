/**
 * @fileoverview The recovery container of a clone in a volume: the target of its window, the synthetic configuration
 * the dev container CLI starts it from, the labels that find it again, and the choice of the container to start. All of
 * it is pure.
 */

import path from 'node:path';
import {windowPayloadOf} from '../authority/payload.ts';
import {type ContainerFacts, type Decision} from '../lifecycle/labels.ts';
import {decideByLabels} from '../lifecycle/labels.ts';
import {type CloneOrigin, sourceOfTarget} from './clone-source.ts';
import {VOLUME_ROOT} from './clone-steps.ts';
import {mountFieldOf} from './bootstrap.ts';
import {
  type DevContainerVolume,
  UNIQUE_VOLUME,
  volumeTargetOf,
} from './volume-payload.ts';
import {uniqueVolumeName} from './volume-name.ts';

/** The label that names the volume a recovery container is for. */
const VOLUME_LABEL = 'vsch.local.volume';

/** The label that names the synthetic configuration a recovery container was made from. */
const CONFIG_LABEL = 'devcontainer.config_file';

/** The folder of the extension's storage that holds the synthetic configurations. */
const RECOVERY_FOLDER = 'recovery-volume';

/**
 * The target of the recovery container of the volume window `volume`: the same volume, named for real, with no clone to
 * make and no dev container to build. None when the window's source is one the clone refuses.
 */
export function recoveryTargetOf(
  volume: DevContainerVolume,
  origin: CloneOrigin,
): DevContainerVolume | undefined {
  const source = sourceOfTarget(volume, origin);
  if ('refused' in source) {
    return undefined;
  }
  const target: DevContainerVolume = {
    ...volume,
    volumeName:
      volume.volumeName === UNIQUE_VOLUME
        ? uniqueVolumeName(source)
        : volume.volumeName,
    inspectVolume: true,
    recovery: true,
  };
  delete target.cloneInfo;
  return target;
}

/** The recovery target the window of `authority` is on; none for any other window. */
export function recoveryWindowTargetOf(
  authority: string | undefined,
): DevContainerVolume | undefined {
  const payload = windowPayloadOf(authority);
  const target = payload === undefined ? undefined : volumeTargetOf(payload);
  return target?.recovery === true ? target : undefined;
}

/**
 * The target Reopen in Container opens from the recovery window of `recovery`: the volume's own clone, by the volume's
 * real name. The clone finds the volume's folder holding files and opens it as it is, so the build is of the working
 * tree the recovery window left, edits included, and nothing is cloned again.
 */
export function retryTargetOf(
  recovery: DevContainerVolume,
): DevContainerVolume {
  const target: DevContainerVolume = {
    ...recovery,
    inspectVolume: false,
    volumeName: `${recovery.volumeName}-r8`,
    cloneInfo: {urlToClone: recovery.repositoryPath},
  };
  delete target.recovery;
  return target;
}

/**
 * Where the synthetic configuration of a volume lies: one file per volume, in a folder of its own, in the extension's
 * storage for the user (`ruling-2162-recovery-file`), which no other local user can pre-create or swap.
 */
export function recoveryConfigFileOf(
  storageFolder: string,
  extensionVersion: string,
  volumeName: string,
): string {
  return path.join(
    storageFolder,
    RECOVERY_FOLDER,
    extensionVersion,
    volumeName,
    '.devcontainer.json',
  );
}

/** The folder of a clone's volume as the recovery container shows it: the workspace folder of its window. */
export function recoveryWorkspaceFolderOf(folder: string): string {
  return `${VOLUME_ROOT}/${folder}`;
}

/** The repository's own configuration in the workspace folder `workspaceFolder` of a recovery window. */
export function recoveryCloneConfigOf(workspaceFolder: string): string {
  return `${workspaceFolder}/.devcontainer/devcontainer.json`;
}

/** Whether `configFile` is the synthetic configuration of a recovery container, which lies in `storageFolder`. */
export function recoveryConfigFileHeld(
  storageFolder: string,
  configFile: string,
): boolean {
  return configFile.startsWith(
    `${path.join(storageFolder, RECOVERY_FOLDER)}${path.sep}`,
  );
}

/** The synthetic configuration's text: the bootstrap image on the volume, as root, with no Feature. */
export function recoveryConfigurationOf(
  image: string,
  volumeName: string,
  folder: string,
): string {
  return `${JSON.stringify(
    {
      image,
      workspaceMount: `type=volume,${mountFieldOf('source', volumeName)},target=${VOLUME_ROOT}`,
      workspaceFolder: recoveryWorkspaceFolderOf(folder),
      remoteUser: 'root',
      overrideCommand: true,
    },
    null,
    2,
  )}\n`;
}

/** The labels that find the recovery container of a volume, in the order the CLI is given them. */
export function recoveryIdLabels(
  volumeName: string,
  configFile: string,
): string[] {
  return [`${VOLUME_LABEL}=${volumeName}`, `${CONFIG_LABEL}=${configFile}`];
}

/**
 * The recovery container to start: one that carries both labels, started again when it is stopped, never made again.
 * The image is not part of the match, and a container with other labels is left as it is.
 */
export function recoveryDecisionOf(
  volumeName: string,
  configFile: string,
  containers: readonly ContainerFacts[],
): Decision {
  return decideByLabels(recoveryIdLabels(volumeName, configFile), containers);
}
