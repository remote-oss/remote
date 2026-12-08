/**
 * The lifecycle runs of an attached container: the container lifecycle asks a bridge for `run-user-commands` with a
 * dev container's target, and this bridge answers with the attached form, which names no folder.
 */

import type {AttachedCliTarget, CliTarget} from '../cli/cli-arguments.ts';
import type {CliBridge} from '../cli/cli-bridge.ts';

/** Runs a lifecycle run with the configuration copy it reads in the attach file's place, or with none. */
export type RunWithCopy = <T>(
  run: (overrideConfigFile: string | undefined) => Promise<T>,
) => Promise<T>;

/**
 * The bridge whose `runUserCommands` runs on the attached container `base` names, in the terminal size it is given;
 * with `withCopy`, each run reads the copy it is given in place of the attach file.
 */
export function attachedRunsBridge(
  bridge: CliBridge,
  base: AttachedCliTarget,
  withCopy?: RunWithCopy,
): CliBridge {
  return {
    ...bridge,
    runUserCommands: (
      target,
      containerId,
      onEvent,
      cancellation,
      onStdin,
      options,
    ) => {
      function runOn(
        overrideConfigFile: string | undefined,
      ): ReturnType<CliBridge['runAttachedUserCommands']> {
        return bridge.runAttachedUserCommands(
          {
            ...base,
            containerId,
            ...(overrideConfigFile === undefined ? {} : {overrideConfigFile}),
            ...(target.terminalSize === undefined
              ? {}
              : {terminalSize: target.terminalSize}),
          },
          options ?? {},
          onEvent,
          cancellation,
          onStdin,
        );
      }
      return withCopy === undefined ? runOn(undefined) : withCopy(runOn);
    },
  };
}

/** The target the lifecycle holds for an attached container; the bridge above ignores all of it but the terminal size. */
export function attachedReadyTarget(base: AttachedCliTarget): CliTarget {
  return {
    workspaceFolder: '',
    configFile: base.configFile ?? '',
    dockerPath: base.dockerPath,
    idLabels: [],
    mountWorkspaceGitRoot: false,
    mountGitWorktreeCommonDir: false,
    features: {defaultFeatures: {}, lockfile: false},
    mounts: [],
    logLevel: base.logLevel,
  };
}
