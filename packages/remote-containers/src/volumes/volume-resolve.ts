/**
 * @fileoverview The resolve of a clone in a volume, up to its dev container: the source read again from the payload,
 * as one from a link unless our record says it was typed; the volume and a checked bootstrap container; the CLI placed
 * in it when its image is a custom one; the clone; and `up` with the CLI inside the bootstrap. A failure removes the bootstrap at once; a container that is ready leaves it
 * to the caller, who removes it once connected.
 */

import type {Failed} from 'lib-authority';
import type {BootstrapCli} from '../cli/bootstrap-cli.ts';
import {BUILT_IN_BOOTSTRAP_CLI, type PlacedCli} from '../cli/cli-paths.ts';
import {namesNoComposeFile} from '../config/configuration-text.ts';
import type {VolumeWorkspace} from '../cli/override-pre-pass.ts';
import {
  bootstrapToolMissing,
  checkoutFailed,
  cloneFailed,
  containerSetupFailed,
  volumeLeft,
} from '../connect/failures.ts';
import type {ContainerOutcome} from '../lifecycle/container-lifecycle.ts';
import {formerVolumeIdLabels, volumeIdLabels} from '../lifecycle/labels.ts';
import {
  type BootstrapSettings,
  bootstrapRemoveArguments,
  mountFieldOf,
} from './bootstrap.ts';
import {
  type BuildContext,
  startBootstrap,
  type VolumeRequest,
} from './bootstrap-start.ts';
import type {BootstrapRelay} from './bootstrap-relay.ts';
import {bootstrapFilesOf} from './bootstrap-files.ts';
import {type CloneSource, sourceOfTarget} from './clone-source.ts';
import {
  type CloneStepPorts,
  cloneIntoVolume,
  configurationIn,
  folderHoldsArguments,
  VOLUME_ROOT,
} from './clone-steps.ts';
import type {ExternalConfiguration} from './external-configuration.ts';
import {namedVolumeLabelsOf, uniqueVolumeLabelsOf} from './clone-volume.ts';
import {stepOf} from './engine-step.ts';
import {PULL_REQUESTS_EXTENSION} from './pull-request-head.ts';
import {
  type DevContainerVolume,
  holdsTemplate,
  UNIQUE_VOLUME,
} from './volume-payload.ts';
import {uniqueVolumeName} from './volume-name.ts';

/** What `up` in the bootstrap is asked for. */
export interface VolumeContainerRequest {
  /** The volume the dev container mounts, which names the connection to the shutdown helper. */
  volumeName: string;
  /** The folder in the volume, as the bootstrap and the dev container see it. */
  folder: string;
  configFile: string;
  idLabels: readonly string[];
  /** The configuration file is a file of the host, which the CLI on the host is given as it is. */
  hostConfigFile?: true;
  /**
   * What `up` in the bootstrap container is given in place of `folder` and `configFile`: the clone's folder as the
   * workspace, and the copy of the external configuration's folder, while the CLI on the host keeps the host's file.
   */
  bootstrapConfiguration?: {folder: string; configFile: string};
  /** The labels Dev Containers 0.1.0 found the same container by; none for a container that never had them. */
  formerIdLabels?: readonly string[];
  workspace: VolumeWorkspace;
}

/** The bootstrap container `up` runs in, and the CLI placed there. */
export interface BootstrapPass {
  container: string;
  placedCli: PlacedCli;
}

/** What the resolve needs of the engine, the editor and the lifecycle. */
export interface VolumeResolvePorts extends CloneStepPorts {
  /** The bootstrap settings, read for this start. */
  settings(): BootstrapSettings;
  buildContext(): Promise<BuildContext>;
  /**
   * Starts the credential relay in the bootstrap container `bootstrap` for the clone's git calls, run on the program
   * `node` there; none when it did not start, which the port has logged.
   */
  startRelay(
    bootstrap: string,
    node: string,
  ): Promise<BootstrapRelay | undefined>;
  /**
   * Stages the host's Git configuration into the bootstrap container `bootstrap`, as `root`, before the clone, as
   * `dev.containers.copyGitConfig` allows. It never rejects: a step that fails is logged, and the clone goes on.
   */
  stageGitConfig(bootstrap: string): Promise<void>;
  /** Whether our record says the source of `payload` was typed. */
  typed(payload: string): boolean;
  /** The text of the editor's file URI of the POSIX path `posixPath`. */
  fileUriText(posixPath: string): string;
  clearTyped(payload: string): Promise<void>;
  /** Whether our record says the command made the volume of `payload` and filled it with a template. */
  template(payload: string): boolean;
  /** Drops that record, for a volume whose folder is gone or empty. */
  clearTemplate(payload: string): Promise<void>;
  /** Told when the volume and the clone begin. */
  onCloning(): void;
  /**
   * Has the user add a configuration to the clone, whose folder is `folder` in the bootstrap container `bootstrap`:
   * whether one was written, or the user left.
   */
  addConfiguration(
    bootstrap: string,
    folder: string,
  ): Promise<'written' | 'left'>;
  /**
   * Places the CLI in the bootstrap container `bootstrap` of a custom image, whose tool check found a `node` or not,
   * before the clone.
   */
  bootstrapCli(bootstrap: string, nodeFound: boolean): Promise<BootstrapCli>;
  /**
   * The configuration the user's current `repositoryConfigurationPaths` give for the clone of `url`, none when they give
   * none. The payload's own file is never read: only this derivation is trusted.
   */
  externalConfiguration(
    url: string,
  ): Promise<ExternalConfiguration | undefined>;
  /**
   * Copies the folder of `external` into the bootstrap container `bootstrap`, and gives the copy's configuration file in
   * it, or why the copy failed.
   */
  copyConfiguration(
    bootstrap: string,
    external: ExternalConfiguration,
  ): Promise<{file: string} | {detail: string}>;
  /** The neutral folder on the host that the CLI is given as its workspace folder. */
  standInFolder: string;
  /** Finds or creates the dev container with the CLI on the host; `configText` is the external file's. */
  prepareOnHost(
    request: VolumeContainerRequest,
    configText: string,
  ): Promise<ContainerOutcome>;
  /** Finds or creates the dev container, with `bootstrap.placedCli` in its bootstrap container; `configText` is the file's. */
  prepare(
    bootstrap: BootstrapPass,
    request: VolumeContainerRequest,
    configText: string,
  ): Promise<ContainerOutcome>;
}

/** A dev container that is ready, and what the connect needs of the pass that made it. */
interface PreparedVolume {
  kind: 'prepared';
  outcome: Extract<ContainerOutcome, {kind: 'ready'}>;
  /** The bootstrap container, still running: the caller removes it once connected. None for a recovery container. */
  bootstrap: string | undefined;
  /** The volume the clone is in. */
  volumeName: string;
  /** Whether this resolve created the volume, which was not there before it. */
  volumeCreated: boolean;
  request: VolumeContainerRequest;
  /** The configuration's text, for the CLI runs on the host once the bootstrap is gone. */
  configText: string;
  /** The volume holds only the latest commits: the history could not be fetched. */
  shallow: boolean;
}

/** How the resolve ended. */
export type VolumeResolution =
  | PreparedVolume
  | {kind: 'failed'; failure: Failed}
  | {kind: 'notReady'; outcome: Exclude<ContainerOutcome, {kind: 'ready'}>};

/** What a folder name may not hold: a separator, or a control character. */
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const FOLDER_REFUSED = /[/\\\u0000-\u001f\u007f]/;

/** Whether `folder` can be a folder under `/workspaces`: one plain name. */
export function plainFolder(folder: string): boolean {
  return !['', '.', '..'].includes(folder) && !FOLDER_REFUSED.test(folder);
}

/**
 * Whether `folder` can be resolved: for a unique volume its name is derived and plain, while a named volume's
 * folder is used verbatim, traversal and all, and only an empty one is refused.
 */
function resolvableFolder(folder: string, unique: boolean): boolean {
  return unique ? plainFolder(folder) : folder !== '';
}

/** Removes the bootstrap container; the outcome is only logged. */
async function removeBootstrap(
  ports: VolumeResolvePorts,
  bootstrap: string,
): Promise<void> {
  const removed = await stepOf(ports, bootstrapRemoveArguments(bootstrap));
  if (!removed.succeeded) {
    ports.logger.info(
      `the bootstrap container could not be removed: ${removed.detail}`,
    );
  }
}

/** The configuration the user adds to a clone that has none: its file relative to the folder, or why there is none. */
async function addedConfiguration(
  ports: VolumeResolvePorts,
  bootstrap: string,
  folder: string,
): Promise<string | Failed> {
  ports.logger.info('the clone holds no dev container configuration');
  if ((await ports.addConfiguration(bootstrap, folder)) === 'left') {
    return volumeLeft();
  }
  return (
    (await configurationIn(ports, bootstrap, folder)) ?? containerSetupFailed()
  );
}

/** What the clone of an external configuration is: where it is, and how it was made. */
interface ExternalClone {
  volumeName: string;
  volumeCreated: boolean;
  source: CloneSource;
  folder: string;
  shallow: boolean;
}

/** The request for the clone `clone` whose configuration is the host's file `external`: the host's folder and file, and the volume as the workspace. */
function externalRequestOf(
  ports: VolumeResolvePorts,
  external: ExternalConfiguration,
  clone: ExternalClone,
): VolumeContainerRequest {
  const identity = {
    repositoryPath: clone.source.repositoryPath,
    volumeName: clone.volumeName,
    folder: clone.folder,
    configFile: external.file,
  };
  return {
    volumeName: clone.volumeName,
    folder: ports.standInFolder,
    configFile: external.file,
    hostConfigFile: true,
    idLabels: volumeIdLabels(identity, ports.fileUriText(external.file)),
    formerIdLabels: formerVolumeIdLabels(identity),
    workspace: {
      workspaceMount: `type=volume,${mountFieldOf('source', clone.volumeName)},target=${VOLUME_ROOT}`,
      workspaceFolder: `${VOLUME_ROOT}/${clone.folder}`,
    },
  };
}

/**
 * The container of a clone whose configuration is the file `external` under a root of the user's: the volume stays and
 * the CLI builds from the file, with the volume as the workspace mount. A configuration that names no Compose file
 * keeps the bootstrap, whose CLI looks for the files in the clone's own folder; any other is built by the CLI on the host
 * from the file where it is, and the bootstrap is removed.
 */
async function externalContainer(
  ports: VolumeResolvePorts,
  running: {bootstrap: string; placedCli: PlacedCli},
  external: ExternalConfiguration,
  clone: ExternalClone,
): Promise<VolumeResolution> {
  const {bootstrap, placedCli} = running;
  ports.logger.info(
    `the clone holds no dev container configuration: building from ${external.file}`,
  );
  const hostRequest = externalRequestOf(ports, external, clone);
  const inBootstrap = namesNoComposeFile(external.text);
  let request = hostRequest;
  let outcome: ContainerOutcome;
  if (inBootstrap) {
    const copied = await ports.copyConfiguration(bootstrap, external);
    if ('detail' in copied) {
      ports.logger.info(
        `the external configuration could not be copied into the bootstrap container: ${copied.detail}`,
      );
      await removeBootstrap(ports, bootstrap);
      return {kind: 'failed', failure: containerSetupFailed()};
    }
    request = {
      ...hostRequest,
      bootstrapConfiguration: {
        folder: hostRequest.workspace.workspaceFolder,
        configFile: copied.file,
      },
    };
    outcome = await ports.prepare(
      {container: bootstrap, placedCli},
      request,
      external.text,
    );
  } else {
    await removeBootstrap(ports, bootstrap);
    outcome = await ports.prepareOnHost(request, external.text);
  }
  if (outcome.kind !== 'ready') {
    if (!inBootstrap) {
      await removeBootstrap(ports, bootstrap);
    }
    return {kind: 'notReady', outcome};
  }
  return {
    kind: 'prepared',
    outcome,
    bootstrap: inBootstrap ? bootstrap : undefined,
    volumeName: clone.volumeName,
    volumeCreated: clone.volumeCreated,
    request,
    configText: external.text,
    shallow: clone.shallow,
  };
}

/** A bootstrap container that is running, with the CLI placed in it, or why there is none. */
type RunningBootstrap =
  | {
      kind: 'running';
      bootstrap: string;
      placedCli: PlacedCli;
      volumeCreated: boolean;
    }
  | {kind: 'failed'; failure: Failed};

/** Starts the checked bootstrap container on `volume` and has the CLI placed in it; a failure leaves no container. */
async function runningBootstrap(
  ports: VolumeResolvePorts,
  volume: VolumeRequest,
): Promise<RunningBootstrap> {
  const settings = ports.settings();
  const started = await startBootstrap(ports, volume, settings);
  if (started.kind === 'missingTool') {
    return {kind: 'failed', failure: bootstrapToolMissing(started.reason)};
  }
  if (started.kind === 'engineFailed') {
    ports.logger.info(
      `the bootstrap container could not start: ${started.detail}`,
    );
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  const bootstrap = started.container;
  const placed: BootstrapCli =
    settings.image === ''
      ? {kind: 'placed', placedCli: BUILT_IN_BOOTSTRAP_CLI}
      : await ports.bootstrapCli(bootstrap, started.found.has('node'));
  if (placed.kind === 'failed') {
    await removeBootstrap(ports, bootstrap);
    return {kind: 'failed', failure: placed.failure};
  }
  return {
    kind: 'running',
    bootstrap,
    placedCli: placed.placedCli,
    volumeCreated: started.volumeCreated,
  };
}

/** What the folder of a volume holds, once it is in place: where it came from, and what the clone found in it. */
interface VolumeContent {
  repositoryPath: string;
  volumeName: string;
  folder: string;
  /** The configuration file the folder holds, relative to it; none when it holds none. */
  configuration: string | undefined;
  shallow: boolean;
  /** The folder is a pull request's checkout, which forces the pull requests extension. */
  pullRequest: boolean;
}

/**
 * The dev container of the folder of `content`, with `up` run by the CLI in the bootstrap: the user adds a configuration
 * to a folder that holds none, and the bootstrap goes at once if that, or `up`, does not end in a container.
 */
async function preparedVolume(
  ports: VolumeResolvePorts,
  running: {bootstrap: string; placedCli: PlacedCli; volumeCreated: boolean},
  content: VolumeContent,
): Promise<VolumeResolution> {
  const {bootstrap, placedCli} = running;
  const folder = `${VOLUME_ROOT}/${content.folder}`;
  const configuration =
    content.configuration ??
    (await addedConfiguration(ports, bootstrap, folder));
  if (typeof configuration !== 'string') {
    await removeBootstrap(ports, bootstrap);
    return {kind: 'failed', failure: configuration};
  }
  const configFile = `${folder}/${configuration}`;
  const identity = {
    repositoryPath: content.repositoryPath,
    volumeName: content.volumeName,
    folder: content.folder,
    configFile,
  };
  const request: VolumeContainerRequest = {
    volumeName: content.volumeName,
    folder,
    configFile,
    idLabels: volumeIdLabels(identity, ports.fileUriText(configFile)),
    formerIdLabels: formerVolumeIdLabels(identity),
    workspace: {
      workspaceMount: `type=volume,${mountFieldOf('source', content.volumeName)},target=${VOLUME_ROOT}`,
      workspaceFolder: folder,
      ...(content.pullRequest
        ? {forcedExtensions: [PULL_REQUESTS_EXTENSION]}
        : {}),
    },
  };
  const configText = await bootstrapFilesOf(ports, bootstrap)
    .readText(configFile)
    .catch(() => '');
  const outcome = await ports.prepare(
    {container: bootstrap, placedCli},
    request,
    configText,
  );
  if (outcome.kind !== 'ready') {
    await removeBootstrap(ports, bootstrap);
    return {kind: 'notReady', outcome};
  }
  return {
    kind: 'prepared',
    outcome,
    bootstrap,
    volumeName: content.volumeName,
    volumeCreated: running.volumeCreated,
    request,
    configText,
    shallow: content.shallow,
  };
}

/**
 * Resolves a volume that holds an applied template: the folder `/workspaces/<folder>` is opened as it is, with no
 * clone, and a folder that is missing or empty is a setup failure.
 */
async function resolveTemplate(
  ports: VolumeResolvePorts,
  payload: string,
  target: DevContainerVolume,
): Promise<VolumeResolution> {
  const folder = `${VOLUME_ROOT}/${target.folder}`;
  if (!plainFolder(target.folder)) {
    ports.logger.info(`the template's folder ${target.folder} is not a name`);
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  const running = await runningBootstrap(ports, {
    name: target.volumeName,
    labels: [],
  });
  if (running.kind === 'failed') {
    return running;
  }
  const {bootstrap} = running;
  if (
    !(await stepOf(ports, folderHoldsArguments(bootstrap, folder))).succeeded
  ) {
    ports.logger.info(`the template's folder ${folder} is missing or empty`);
    await removeBootstrap(ports, bootstrap);
    await ports.clearTemplate(payload);
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  return preparedVolume(ports, running, {
    repositoryPath: target.repositoryPath,
    volumeName: target.volumeName,
    folder: target.folder,
    configuration: await configurationIn(ports, bootstrap, folder),
    shallow: false,
    pullRequest: false,
  });
}

/** Resolves the volume target `target` of `payload` up to a ready dev container, or why it can't be. */
export async function resolveVolume(
  ports: VolumeResolvePorts,
  payload: string,
  target: DevContainerVolume,
): Promise<VolumeResolution> {
  if (target.inspectVolume) {
    ports.logger.info(
      'an explored volume is never created, cloned into or set up by a clone’s resolve',
    );
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  if (holdsTemplate(target) && ports.template(payload)) {
    return resolveTemplate(ports, payload, target);
  }
  const origin =
    target.cloneInfo?.pullRequestId === undefined && ports.typed(payload)
      ? 'typed'
      : 'link';
  const source = sourceOfTarget(target, origin);
  const unique = target.volumeName === UNIQUE_VOLUME;
  if ('refused' in source || !resolvableFolder(target.folder, unique)) {
    ports.logger.info(
      `the window's source can't be cloned: ${'refused' in source ? source.refused : 'folder'}`,
    );
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  const volumeName = unique ? uniqueVolumeName(source) : target.volumeName;
  ports.onCloning();
  const running = await runningBootstrap(ports, {
    name: volumeName,
    labels: unique ? uniqueVolumeLabelsOf(source) : namedVolumeLabelsOf(source),
  });
  if (running.kind === 'failed') {
    return running;
  }
  const {bootstrap} = running;
  await ports.stageGitConfig(bootstrap);
  const relay = await ports.startRelay(bootstrap, running.placedCli.node);
  let cloned: Awaited<ReturnType<typeof cloneIntoVolume>>;
  try {
    cloned = await cloneIntoVolume(
      ports,
      bootstrap,
      source,
      origin,
      target.folder,
      relay,
    );
  } finally {
    relay?.dispose();
  }
  if (cloned.kind !== 'ready') {
    await removeBootstrap(ports, bootstrap);
    return {
      kind: 'failed',
      failure:
        cloned.kind === 'cloneFailed'
          ? cloneFailed(cloned.detail)
          : checkoutFailed(source.urlToClone),
    };
  }
  await ports.clearTyped(payload);
  if (
    cloned.configuration === undefined &&
    target.externalConfiguration !== undefined
  ) {
    const derived = await ports.externalConfiguration(source.urlToClone);
    if (derived?.file === target.externalConfiguration) {
      return externalContainer(ports, running, derived, {
        volumeName,
        volumeCreated: running.volumeCreated,
        source,
        folder: target.folder,
        shallow: cloned.shallow,
      });
    }
    ports.logger.info(
      'the clone holds no dev container configuration, and the settings give no matching external one: none is used',
    );
  }
  return preparedVolume(ports, running, {
    repositoryPath: source.repositoryPath,
    volumeName,
    folder: target.folder,
    configuration: cloned.configuration,
    shallow: cloned.shallow,
    pullRequest: source.pullRequestId !== undefined,
  });
}
