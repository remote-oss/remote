/**
 * @fileoverview The checks before a reload, shared by the commands that reload the window on a dev container: C2's
 * engine check and the configuration's choice and read run together, and a progress shows when they take long. The
 * engine's outcome is the first the user sees.
 */

import * as vscode from 'vscode';
import {
  type ConfigSurfaces,
  type ConfigurationChoice,
  type ConfigurationPorts,
  type ConfigurationRequest,
  chooseConfiguration,
} from '../config/choose-configuration.ts';
import type {Logger} from 'lib-log';
import type {CliBridge} from '../cli/cli-bridge.ts';
import {featureSettingsOf} from '../connect/feature-settings.ts';
import {mountGitWorktreeCommonDirOf} from '../connect/mount-settings.ts';
import {
  type ProblematicPorts,
  problematicFeatureRefused,
} from '../features/problematic-check.ts';
import {requestedFeaturesOf} from '../cli/failing-feature.ts';
import {
  type HostRequirementsCheck,
  hostRequirementsAccepted,
} from './host-requirements-step.ts';
import type {EngineDialogPort, FirstCheckResult} from '../engine/preflight.ts';
import {startingDockerTitleOf} from '../connect/progress-titles.ts';
import {
  type StartingDockerPorts,
  watchedCheck,
} from '../engine/starting-docker.ts';
import {
  type PreReloadProgress,
  type PreReloadProgressPorts,
  startPreReloadProgress,
} from './pre-reload-progress.ts';

/** What the checks need. */
export interface PreReloadPorts {
  /** C2's first check with the given dialogs (`firstCheck` of `preflight.ts` over the served dependencies). */
  firstCheck(
    base: string | undefined,
    dialogs: EngineDialogPort,
    cancellation: AbortSignal,
  ): Promise<FirstCheckResult>;
  dialogs: EngineDialogPort;
  config: ConfigurationPorts;
  progress: PreReloadProgressPorts;
  /** The time now, in milliseconds. */
  clock(): number;
}

/** The function, which closes `progress` before each call. */
function closing<Inputs extends unknown[], Result>(
  progress: PreReloadProgress,
  call: (...parameters: Inputs) => Result,
): (...parameters: Inputs) => Result {
  return (...parameters) => {
    progress.close();
    return call(...parameters);
  };
}

/** The dialogs, whose error dialog closes `progress` before it shows. */
function closingDialogs<Dialogs extends Pick<EngineDialogPort, 'showError'>>(
  dialogs: Dialogs,
  progress: PreReloadProgress,
): Dialogs {
  return {
    ...dialogs,
    showError: closing(progress, dialogs.showError.bind(dialogs)),
  };
}

/** The check's dialogs, each of which closes `progress` before it shows. */
function closingCheckDialogs(
  dialogs: EngineDialogPort,
  progress: PreReloadProgress,
): EngineDialogPort {
  return {
    ...closingDialogs(dialogs, progress),
    showModal: closing(progress, dialogs.showModal.bind(dialogs)),
  };
}

/** The surfaces, each of which closes `progress` before it shows. */
function closingSurfaces(
  surfaces: ConfigSurfaces,
  progress: PreReloadProgress,
): ConfigSurfaces {
  return {
    pick: closing(progress, surfaces.pick.bind(surfaces)),
    dialogs: closingDialogs(surfaces.dialogs, progress),
    showWarning: closing(progress, surfaces.showWarning.bind(surfaces)),
    openPreview: closing(progress, surfaces.openPreview.bind(surfaces)),
  };
}

/** The choice, or a cancelled one, logged, when the user cancelled while the checks ran. */
function cancelledOr(
  choice: ConfigurationChoice,
  cancellation: AbortSignal,
  logger: Logger,
): {choice: ConfigurationChoice} {
  if (!cancellation.aborted) {
    return {choice};
  }
  logger.info('the command was cancelled while reading the configuration');
  return {choice: {kind: 'cancelled'}};
}

/** What the checks before a reload end with: the choice, the progress still open, and the signal Cancel aborts. */
export interface BeforeReload {
  choice: ConfigurationChoice;
  progress: PreReloadProgress;
  /** Aborted when the user cancels the progress; the work after the choice may use it too. */
  cancellation: AbortSignal;
}

/** The progress of the checks that end before the reading starts: nothing was shown, so there is nothing to close. */
const NO_PROGRESS: PreReloadProgress = {close: () => undefined};

/** The ports of the first check's notice, over the progress ports of the checks. */
function startingDockerPortsOf(
  progress: PreReloadProgressPorts,
): StartingDockerPorts {
  return {
    setTimer: (callback, milliseconds) =>
      progress.setTimer(milliseconds, callback),
    show: (ended, cancel) => {
      if (
        vscode.workspace
          .getConfiguration()
          .get('dev.containers.optimisticallyLaunchDocker') === false
      ) {
        return;
      }
      progress.showProgress(
        startingDockerTitleOf(progress.translate),
        ended,
        cancel,
      );
    },
  };
}

/**
 * The checks before a reload, in order: the engine's availability, with S332 and a Cancel after 2 s, then the
 * configuration's choice and read, with S283 and a Cancel after 500 ms. Cancel aborts what runs: the engine's queries,
 * the CLI's read and a pull it makes. The caller closes the progress before its reload, and when it ends without one.
 */
export async function beforeReload(
  ports: PreReloadPorts,
  request: Omit<ConfigurationRequest, 'engineCheck' | 'cancellation'>,
): Promise<BeforeReload> {
  const {logger} = ports.config;
  const controller = new AbortController();
  const cancellation = controller.signal;
  const available = await watchedCheck(
    startingDockerPortsOf(ports.progress),
    (signal, noticeOver) =>
      ports
        .firstCheck(
          request.folder,
          closingCheckDialogs(ports.dialogs, {close: noticeOver}),
          signal,
        )
        .catch((caught: unknown): FirstCheckResult => {
          logger.error(
            `the engine check failed: ${caught instanceof Error ? caught.message : String(caught)}`,
          );
          return 'stopped';
        }),
    cancellation,
  );
  if (available.kind === 'stopped') {
    controller.abort();
    logger.info('the command was cancelled while the engine was checked');
    return {choice: {kind: 'cancelled'}, progress: NO_PROGRESS, cancellation};
  }
  if (available.result === 'stopped') {
    return {choice: {kind: 'stopped'}, progress: NO_PROGRESS, cancellation};
  }
  const progress = startPreReloadProgress(
    ports.progress,
    () => {
      controller.abort();
    },
    {clock: () => ports.clock(), logger},
  );
  const engineCheck = Promise.resolve<FirstCheckResult>('proceed');
  logger.info('Reading configuration');
  const began = ports.clock();
  try {
    const choice = await chooseConfiguration(
      {...request, engineCheck, cancellation},
      {
        ...ports.config,
        surfaces: closingSurfaces(ports.config.surfaces, progress),
      },
    );
    return {
      ...cancelledOr(choice, cancellation, logger),
      progress,
      cancellation,
    };
  } catch (caught) {
    progress.close();
    if (cancellation.aborted) {
      return {
        ...cancelledOr({kind: 'stopped'}, cancellation, logger),
        progress,
        cancellation,
      };
    }
    throw caught;
  } finally {
    logger.info(`Reading configuration: ${String(ports.clock() - began)} ms`);
  }
}

/** What an open command gives the checks before its reload, besides the first check it chooses. */
export interface CommandChecksPorts {
  settings: {
    mountGitWorktreeCommonDir(): unknown;
    defaultFeatures(): unknown;
    lockfile(): unknown;
  };
  dialogs: EngineDialogPort;
  config: Omit<ConfigurationPorts, 'cli' | 'logger'>;
  bridge: Pick<CliBridge, 'readConfiguration'>;
  /**
   * The bridge that reads the configuration of `folder` for this run, which is the distro's where the first check ran
   * in one; without it the read goes through `bridge`.
   */
  readBridge?(
    folder: string,
    cancellation: AbortSignal,
  ): Promise<Pick<CliBridge, 'readConfiguration'>>;
  progress: PreReloadProgressPorts;
  clock(): number;
  /** The control manifest check of the Features, made once a configuration is chosen. */
  problematic: ProblematicPorts;
  /**
   * Hands the container of `configFile` over to the shutdown helper the moment it is chosen, before the checks after the
   * choice; the command takes it back if it ends without the reload.
   */
  handOverChosen?(folder: string, configFile: string): Promise<void>;
  logger: Logger;
}

/**
 * The checks before a reload of an open command, over `folder`, with the program the engine runs as `dockerPath`. With
 * `configFile` the choice is that file and no picker shows. With `external` false the sources outside the folder are not
 * consulted.
 */
export async function commandBeforeReload(
  ports: CommandChecksPorts,
  firstCheck: PreReloadPorts['firstCheck'],
  folder: string,
  dockerPath: string,
  configFile?: string,
  switching?: ConfigurationRequest['switching'],
  external?: boolean,
  hostRequirements?: HostRequirementsCheck,
): ReturnType<typeof beforeReload> {
  const result = await beforeReload(
    {
      firstCheck,
      dialogs: ports.dialogs,
      config: {
        ...ports.config,
        // eslint-disable-next-line id-length -- the choice's dependency is named cli
        cli: {
          readConfiguration: async (
            target,
            containerId,
            onEvent,
            cancellation,
            onStdin,
            includeMerged,
          ) =>
            (
              (await ports.readBridge?.(folder, cancellation)) ?? ports.bridge
            ).readConfiguration(
              target,
              containerId,
              onEvent,
              cancellation,
              onStdin,
              includeMerged,
            ),
        },
        logger: ports.logger,
      },
      progress: ports.progress,
      clock: () => ports.clock(),
    },
    {
      folder,
      dockerPath,
      mountGitWorktreeCommonDir: mountGitWorktreeCommonDirOf(
        ports.settings.mountGitWorktreeCommonDir(),
      ),
      features: featureSettingsOf(
        ports.settings.defaultFeatures(),
        ports.settings.lockfile(),
      ),
      ...(configFile === undefined ? {} : {configFile}),
      ...(switching === undefined ? {} : {switching}),
      ...(external === undefined ? {} : {external}),
      ...(hostRequirements?.stage === 'merged' ? {mergedRead: true} : {}),
    },
  );
  if (result.choice.kind !== 'chosen') {
    return result;
  }
  await ports.handOverChosen?.(folder, result.choice.configFile);
  const requested = [
    ...new Set([
      ...result.choice.features,
      ...requestedFeaturesOf(undefined, ports.settings.defaultFeatures()),
    ]),
  ];
  try {
    if (
      await problematicFeatureRefused(
        ports.problematic,
        requested,
        result.cancellation,
      )
    ) {
      result.progress.close();
      return {
        ...cancelledOr({kind: 'rejected'}, result.cancellation, ports.logger),
        progress: result.progress,
        cancellation: result.cancellation,
      };
    }
  } catch (caught) {
    result.progress.close();
    if (result.cancellation.aborted) {
      return {
        ...cancelledOr({kind: 'rejected'}, result.cancellation, ports.logger),
        progress: result.progress,
        cancellation: result.cancellation,
      };
    }
    throw caught;
  }
  if (hostRequirements !== undefined) {
    const accepted = await hostRequirementsAccepted(
      {
        ...hostRequirements.ports,
        confirm: closing(
          result.progress,
          (message: string, detail: string, acceptLabel: string) =>
            hostRequirements.ports.confirm(message, detail, acceptLabel),
        ),
      },
      {
        base: hostRequirements.base,
        folder,
        configFile: result.choice.configFile,
        stage: hostRequirements.stage,
        merged: result.choice.hostRequirements,
      },
      result.cancellation,
    );
    if (!accepted) {
      ports.logger.info('the host requirements dialog was cancelled');
      return {
        choice: {kind: 'cancelled'},
        progress: result.progress,
        cancellation: result.cancellation,
      };
    }
  }
  return result;
}
