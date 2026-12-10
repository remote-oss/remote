/**
 * @fileoverview The configuration read before a reload, run by the CLI in the WSL distro that the first check chose: the
 * folder and the configuration file go to it as the distro reads them, as the connect that follows gives them. The
 * chosen file stays the Windows path the choice named, since only the read's arguments are mapped.
 */

import type {PathMapper} from 'lib-wsl';
import type {CliBridge} from '../cli/cli-bridge.ts';
import {distroFilesOf} from '../engine/distro-paths.ts';
import type {FirstCheckHost} from '../engine/first-check-host.ts';

/** The read of a configuration, which is all the choice asks of the CLI. */
export type ReadingBridge = Pick<CliBridge, 'readConfiguration'>;

/** The host of a check that runs in a distro. */
type DistroHost = Extract<FirstCheckHost, {kind: 'distro'}>;

/** The bridge `distroBridge` reads through, over the distro `host` names: its target's paths mapped for the distro. */
export function distroReadingBridge(
  host: DistroHost,
  mapper: PathMapper,
  distroBridge: ReadingBridge,
): ReadingBridge {
  return {
    readConfiguration: async (
      target,
      containerId,
      onEvent,
      cancellation,
      onStdin,
      includeMerged,
    ) => {
      const files = await distroFilesOf(
        target.workspaceFolder,
        {windows: target.configFile},
        host.choice,
        host.distro,
        mapper,
        cancellation,
      );
      if ('detail' in files) {
        return {kind: 'spawnFailed', message: files.detail};
      }
      return distroBridge.readConfiguration(
        {...target, ...files},
        containerId,
        onEvent,
        cancellation,
        onStdin,
        includeMerged,
      );
    },
  };
}
