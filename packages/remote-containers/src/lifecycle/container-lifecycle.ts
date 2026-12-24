/**
 * @fileoverview The container of a connection: found by its labels when the folder has one, otherwise created by the
 * dev container CLI, then read back for the `vscode` volume. The lifecycle commands of the configuration go on in the
 * background once the container is ready.
 */

import {execFile} from 'node:child_process';
import type {Logger} from 'lib-log';
import type {CliBridge} from '../cli/cli-bridge.ts';
import {namesContainerSource} from '../config/configuration-text.ts';
import type {StdinPresentation, TerminalSize} from '../cli/cli-host.ts';
import type {
  CliTarget,
  DotfilesOptions,
  FeatureSettings,
  RunUserCommandsOptions,
} from '../cli/cli-arguments.ts';
import {
  LIFECYCLE_CHANNEL,
  type CliEvent,
  type CliFailure,
} from '../cli/cli-lines.ts';
import type {
  ComposeResolution,
  ComposeResolveRequest,
} from '../compose/resolver.ts';
import type {EngineHost} from '../engine/engine-host.ts';
import type {ComposeMembership} from '../shutdown/protocol.ts';
import {
  hasVscodeVolume,
  waylandTargetOfInspect,
  inspectedFacts,
} from './inspect-lines.ts';
import {
  type MountSource,
  mountTargetOf,
  reservedMount,
  runArgsTargets,
  serviceVolumeTargetOf,
} from './reserved-mounts.ts';
import {
  composeDiscoveryArguments,
  decide,
  decideCompose,
  discoveryArguments,
  decideByLabels,
  idLabels,
  isLegacy,
  labelsDiscoveryArguments,
  legacyDiscoveryArguments,
  legacyIdLabels,
  type ContainerFacts,
  type Decision,
} from './labels.ts';

/** The name of the shared cache volume. */
const VOLUME_NAME = 'vscode';
const VOLUME_MOUNT = `type=volume,source=${VOLUME_NAME},target=/vscode`;
/** The mount in a Compose project, where it refers to the shared volume instead of one of the project. */
const EXTERNAL_VOLUME_MOUNT = `${VOLUME_MOUNT},external=true`;
const IDENTIFIER_LENGTH = 12;

/** The stages of a connection that the container takes part in. */
export type ContainerStep =
  'findingContainer' | 'startingContainer' | 'containerReady';

/** What a connection asks for. */
export interface ContainerRequest {
  /** The folder the container's labels name, and the folder the CLI is given unless `distroFolder` is. */
  folder: string;
  configFile: string;
  /**
   * The folder as the CLI in a WSL distro reads it. The CLI there keeps its data where it chooses, as this machine's
   * data folder is no path in the distro.
   */
  distroFolder?: string;
  /** The labels that find and name the container instead of the folder's, for a clone in a volume. */
  idLabels?: readonly string[];
  /** The labels an earlier release found the same container by, tried when none carries `idLabels`. */
  formerIdLabels?: readonly string[];
  dockerPath: string;
  logLevel: 'info' | 'debug' | 'trace';
  /** Set when the window asked for a rebuild: the existing container is replaced, whatever its state. */
  rebuild?: {buildNoCache: boolean};
  /** Whether a container this run creates mounts the `vscode` volume (`dev.containers.cacheVolume`). */
  cacheVolume: boolean;
  /** `--mount` values a container this run creates gets besides the cache volume: the host's display sockets. */
  extraMounts?: readonly string[];
  /** The consistency of the workspace mount (`dev.containers.workspaceMountConsistency`), as written. */
  workspaceMountConsistency: string;
  /** `dev.containers.gpuAvailability`, as written. */
  gpuAvailability: string;
  /** Whether the Git worktree's common dir is mounted (`dev.containers.experimentalMountGitWorktreeCommonDir`). */
  mountGitWorktreeCommonDir: boolean;
  /** The Feature settings: the default Features and the lockfile. */
  features: FeatureSettings;
  /** The `mounts` of the configuration, as the CLI read them; none when it has none. */
  mounts: readonly unknown[];
  /** Whether the client is Windows, where a drive letter's colon belongs to the source of a volume. */
  windowsClient: boolean;
  /** The `runArgs` of the configuration, as the CLI read them; none when it has none. */
  runArgs: readonly unknown[];
  /** The `workspaceMount` of the configuration, as the CLI read it; none when it has none. */
  workspaceMount: unknown;
  /**
   * The `--mount` that gives the service of a Compose configuration in a volume its workspace, which the CLI takes from
   * no `workspaceMount` there. None for every other request.
   */
  composeWorkspaceMount?: string;
  /** Told once the Compose project is identified, before any container is looked for or made; not called for an image. */
  composeIdentified?: (membership: ComposeMembership) => void;
  /** Takes, once, the retry the failure dialog left for the paused container `containerId`; whether there was one. */
  pausedRetry: (containerId: string) => Promise<boolean>;
  /** `never` holds off the account's id update whatever the configuration names; absent leaves the CLI its own. */
  updateRemoteUserUidDefault?: 'never';
}

/** How the preparation ended. */
export type ContainerOutcome =
  | {
      kind: 'ready';
      containerId: string;
      remoteUser: string;
      remoteWorkspaceFolder: string;
      volumeMounted: boolean;
      /** Where the container carries the host's Wayland socket, when it does. */
      waylandTarget?: string;
      created: boolean;
      /** The Dockerfile the primary service of a Compose project builds from, absolute; none otherwise. */
      serviceDockerfile?: string;
      /** What `up` read of the configuration, as `read-configuration` gives it; none for an outcome that did not come from `up`. */
      configuration?: Record<string, unknown>;
      /** What `up` read of the configuration merged with the container's metadata; none as for `configuration`. */
      mergedConfiguration?: Record<string, unknown>;
    }
  | {kind: 'unusable'; containerId: string; status: string}
  | {kind: 'reservedMount'; property: string; target: string}
  | (({kind: 'discoveryFailed'; detail: string} | CliFailure) & {
      /** The container the engine holds after the failure, for the failure's pick; absent when it holds none. */
      foundContainerId?: string;
    });

/**
 * Where a background run's output shows: `terminal` in the "Configuring..." terminal, for a container `prepare` made;
 * `logOnly` in the Dev Containers log alone, for an adopted (attached) container, whose output opens and reveals nothing.
 */
export type BackgroundDisplay = 'terminal' | 'logOnly';

/** What C7 shows of a run's lifecycle commands; C10 hands it in, and `extension.ts` implements it over the editor. */
export interface LifecyclePresenter {
  /** One event of channel `postCreate`, in order; the first `raw` or `start` opens the terminal, unless the run is `logOnly`. */
  output(event: Extract<CliEvent, {kind: 'log'}>, runStart: number): void;
  /** `run-user-commands` has started, shown as `display` says; the progress entry shows on the first `output` after it. */
  backgroundStarted(display: BackgroundDisplay): void;
  /** The run has ended: the progress entry hides, and an open terminal writes its last line and closes on the next key. */
  ended(): void;
  /**
   * A CLI run has started with its stdin; the run's terminal takes the writer and the run's input presentation,
   * which decides whether it echoes the typed keys itself or lets the run's own echo stand.
   */
  attachStdin(
    write: (data: string) => void,
    presentation: StdinPresentation,
    resize?: (size: TerminalSize) => void,
  ): void;
  /** The size a run's lifecycle commands get: the last size a "Configuring..." terminal reported, or 24×80. */
  terminalSize(): {rows: number; columns: number};
}

/** The bridge the background run goes to, the target it is given in place of `up`'s, and what is done once it ended. */
export interface BackgroundStage {
  cli: CliBridge;
  targetOf(upTarget: CliTarget): CliTarget;
  /** Called once the run has ended, however it ended. */
  ended(): void;
}

/** Finds or creates the container of a folder. */
export interface ContainerLifecycle {
  prepare(
    request: ContainerRequest,
    onStep: (step: ContainerStep) => void,
    onCliEvent: (event: CliEvent) => void,
    cancellation: AbortSignal,
  ): Promise<ContainerOutcome>;
  /**
   * Takes a running container that `prepare` did not make as the ready one, with the target its runs are told and where
   * their events go. Its background run is `logOnly`: the progress entry shows, and its output reaches only the log.
   */
  adopt(
    containerId: string,
    target: CliTarget,
    onCliEvent: (event: CliEvent) => void,
    postStartStage: boolean,
  ): void;
  /**
   * Runs the blocking lifecycle commands of the container `prepare` made ready, up to the one `waitFor` names, with
   * `remoteEnvironment` added; the failure carries the container for the failure's pick. With no ready container,
   * nothing runs.
   */
  runBlocking(
    remoteEnvironment: Readonly<Record<string, string>>,
    cancellation: AbortSignal,
  ): Promise<{kind: 'done'} | Exclude<ContainerOutcome, {kind: 'ready'}>>;
  /**
   * Starts the rest of the lifecycle commands in the background: up to the personalization stop, where the CLI clones
   * the `dotfiles` into the container, then `personalize`, then the rest, which reports a clone already made. Nothing is started when no container is ready.
   */
  startBackground(
    remoteEnvironment: Readonly<Record<string, string>>,
    personalize: () => Promise<void>,
    dotfiles: DotfilesOptions | undefined,
  ): void;
  /** Ends the background lifecycle commands this lifecycle started. */
  stopBackground(): void;
}

type EngineAnswer =
  | {kind: 'ok'; stdout: string}
  | {kind: 'failed'; detail: string; stderr: string};

type Discovery =
  | {kind: 'found'; containers: ContainerFacts[]}
  | {kind: 'vanished'}
  | {kind: 'discoveryFailed'; detail: string}
  | {kind: 'cancelled'};

/** Whether a signal has aborted; read again after each wait, since it can change while one waits. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * Whether the merged configuration has a command among those `names` list; `undefined` was not read, so it is kept.
 */
function hasCommandAmong(
  merged: Record<string, unknown> | undefined,
  names: readonly string[],
): boolean {
  return (
    merged === undefined || names.some(name => nonEmptyCommands(merged[name]))
  );
}

/** The merged configuration's in-container command properties, each of which the CLI writes a marker for. */
const COMMAND_PROPERTIES = [
  'onCreateCommands',
  'updateContentCommands',
  'postCreateCommands',
  'postStartCommands',
  'postAttachCommands',
];

/**
 * Whether the merged configuration has a post-start or post-attach command, so the second `run-user-commands` runs;
 * `undefined` was not read, so it is kept.
 */
export function hasPostStartStage(
  merged: Record<string, unknown> | undefined,
): boolean {
  return hasCommandAmong(merged, ['postStartCommands', 'postAttachCommands']);
}

/**
 * Whether the merged configuration has an in-container command at all, so the CLI's `run-user-commands` has anything
 * to run and to mark; `undefined` was not read, so it is kept.
 */
export function hasCommandStage(
  merged: Record<string, unknown> | undefined,
): boolean {
  return hasCommandAmong(merged, COMMAND_PROPERTIES);
}

/** Whether `value` is a string with a character in it. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Whether `value`, one form of a command, runs something: a non-empty string, or an array holding one. */
function runsSomething(value: unknown): boolean {
  return Array.isArray(value)
    ? value.some(isNonEmptyString)
    : isNonEmptyString(value);
}

/**
 * Whether `value`, the merged form that collects every source's commands in an array, holds one that runs something:
 * a non-empty string, an array with a non-empty string, or an object with at least one such value. `[]`, `{}` and
 * `{"a": ""}` run nothing, as `""` does.
 */
function nonEmptyCommands(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.some(
      (entry: unknown) =>
        runsSomething(entry) ||
        (typeof entry === 'object' &&
          entry !== null &&
          !Array.isArray(entry) &&
          Object.values(entry).some(runsSomething)),
    )
  );
}

/** One `docker` run, reduced to its output or to the line that says why it failed. */
async function askEngine(
  engine: EngineHost,
  argv: readonly string[],
  cancellation: AbortSignal,
): Promise<EngineAnswer> {
  const outcome = await engine.run(argv, {kind: 'none'}, {cancellation});
  if (outcome.kind === 'failed') {
    return {kind: 'failed', detail: outcome.detail, stderr: outcome.detail};
  }
  if (outcome.status === 0) {
    return {kind: 'ok', stdout: outcome.stdout};
  }
  const firstLine = outcome.stderr.split('\n', 1).join('');
  return {
    kind: 'failed',
    detail:
      firstLine === ''
        ? `docker ended with status ${String(outcome.status)}`
        : firstLine,
    stderr: outcome.stderr,
  };
}

/** The two lines with which the engine's client says a container is gone, at the start of a line. */
const VANISHED_LINES = [
  'Error response from daemon: No such container: ',
  'Error: No such container: ',
];

/** Whether `stderr` has a line in which the engine says a container is gone; a line only mentioning it does not count. */
function vanishedIn(stderr: string): boolean {
  return stderr
    .split('\n')
    .map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .some(line => VANISHED_LINES.some(form => line.startsWith(form)));
}

/** The queries that list the containers made for a folder: the current labels, then the legacy ones. */
function folderQueries(folder: string): string[][] {
  return [discoveryArguments(folder), legacyDiscoveryArguments(folder)];
}

/** Lists the containers the queries find and reads their facts. */
async function discover(
  engine: EngineHost,
  queries: readonly string[][],
  cancellation: AbortSignal,
): Promise<Discovery> {
  const identifiers: string[] = [];
  for (const query of queries) {
    const listed = await askEngine(engine, query, cancellation);
    if (isAborted(cancellation)) {
      return {kind: 'cancelled'};
    }
    if (listed.kind === 'failed') {
      return {kind: 'discoveryFailed', detail: listed.detail};
    }
    for (const identifier of listed.stdout
      .split('\n')
      .filter(line => line !== '')) {
      if (!identifiers.includes(identifier)) {
        identifiers.push(identifier);
      }
    }
  }
  if (identifiers.length === 0) {
    return {kind: 'found', containers: []};
  }
  const inspected = await askEngine(
    engine,
    ['inspect', '--type', 'container', ...identifiers],
    cancellation,
  );
  if (isAborted(cancellation)) {
    return {kind: 'cancelled'};
  }
  if (inspected.kind === 'failed') {
    return vanishedIn(inspected.stderr)
      ? {kind: 'vanished'}
      : {kind: 'discoveryFailed', detail: inspected.detail};
  }
  const facts = inspectedFacts(inspected.stdout);
  return facts.kind === 'facts'
    ? {kind: 'found', containers: facts.containers}
    : facts;
}

/** Discovery, run a second time when a container vanished between the list and its inspection. */
async function discoverWithRetry(
  engine: EngineHost,
  queries: readonly string[][],
  cancellation: AbortSignal,
): Promise<Exclude<Discovery, {kind: 'vanished'}>> {
  const first = await discover(engine, queries, cancellation);
  if (first.kind !== 'vanished') {
    return first;
  }
  const second = await discover(engine, queries, cancellation);
  return second.kind === 'vanished'
    ? {
        kind: 'discoveryFailed',
        detail: 'a container disappeared during discovery',
      }
    : second;
}

/** The hook that runs on the host before the container exists; its failure has no terminal to end. */
const INITIALIZE_COMMAND = 'initializeCommand';

/** A container `prepare` made ready: the target `up` ran with, and where the events of its runs go. */
interface ReadyContainer {
  target: CliTarget;
  containerId: string;
  onCliEvent: (event: CliEvent) => void;
  /** Whether the configuration has a post-start or post-attach command, so the second `run-user-commands` runs. */
  postStartStage: boolean;
  /** Whether the configuration has an in-container command, so `run-user-commands` has anything to run. */
  commandStage: boolean;
  /** Where its background run's output shows. */
  display: BackgroundDisplay;
}

/** The lifecycle over an engine and the CLI. */
export function containerLifecycleOf(dependencies: {
  engine: EngineHost;
  cli: CliBridge;
  logger: Logger;
  presenter: LifecyclePresenter;
  /** The time in epoch milliseconds, from which the terminal counts the run. */
  clock: () => number;
  /** Where the CLI keeps its data, `<global storage>/data`; the CLI's own default when absent. */
  userDataFolder?: string;
  /** What a connect knows of a Compose configuration before the CLI runs; a configuration is no Compose one without it. */
  compose?: (request: ComposeResolveRequest) => Promise<ComposeResolution>;
  /** Where the commands left for the background run go, when not where `up` ran. */
  backgroundStage?: BackgroundStage;
}): ContainerLifecycle {
  const {
    engine,
    cli: bridge,
    logger,
    presenter,
    clock,
    compose,
    userDataFolder,
    backgroundStage,
  } = dependencies;
  let background: AbortController | undefined;
  let stage: 'idle' | 'running' | 'ended' = 'idle';
  let runStart = 0;
  /** The container `prepare` made ready, the target `up` ran with, and where its events go. */
  let ready: ReadyContainer | undefined;

  /** One `run-user-commands` on the ready container `on`, where the background stage says, with `options`. */
  function runCommands(
    on: ReadyContainer,
    options: RunUserCommandsOptions,
    cancellation: AbortSignal,
  ): ReturnType<CliBridge['runUserCommands']> {
    return (backgroundStage?.cli ?? bridge).runUserCommands(
      {
        ...(backgroundStage?.targetOf(on.target) ?? on.target),
        terminalSize: presenter.terminalSize(),
      },
      on.containerId,
      on.onCliEvent,
      cancellation,
      // eslint-disable-next-line @typescript-eslint/unbound-method -- the presenter's method holds no this
      presenter.attachStdin,
      options,
    );
  }

  /** Tells the presenter once that the run has ended. */
  function end(): void {
    if (stage !== 'ended') {
      stage = 'ended';
      presenter.ended();
    }
  }

  /**
   * The containers a rebuild removes itself: all of `containers` once the configuration is read and names a container
   * source, none when it names none or cannot be read, and nothing is read when there is nothing to remove.
   */
  async function removableContainers(
    containers: readonly ContainerFacts[],
    target: CliTarget,
    cancellation: AbortSignal,
  ): Promise<readonly ContainerFacts[] | 'cancelled'> {
    if (containers.length === 0) {
      return containers;
    }
    const read = await bridge.readConfiguration(
      target,
      undefined,
      () => undefined,
      cancellation,
    );
    if (isAborted(cancellation)) {
      return 'cancelled';
    }
    if (read.kind !== 'configuration') {
      logger.info(
        'rebuilding: the configuration could not be read; the existing container is kept',
      );
      return [];
    }
    if (!namesContainerSource(read.configuration)) {
      logger.info(
        'rebuilding: the configuration names no container source; the existing container is kept',
      );
      return [];
    }
    return containers;
  }

  /** The event for the log, and for the presenter when it belongs to the lifecycle commands. */
  function relayed(
    onCliEvent: (event: CliEvent) => void,
  ): (event: CliEvent) => void {
    return event => {
      onCliEvent(event);
      if (event.kind === 'log' && event.channel === LIFECYCLE_CHANNEL) {
        presenter.output(event, runStart);
      }
    };
  }

  async function containerMounts(
    containerId: string,
    cancellation: AbortSignal,
  ): Promise<{volumeMounted: boolean; waylandTarget?: string}> {
    const answer = await askEngine(
      engine,
      ['inspect', '--type', 'container', containerId],
      cancellation,
    );
    if (answer.kind === 'failed') {
      logger.warn(
        `could not read the mounts of the container: ${answer.detail}`,
      );
      return {volumeMounted: false};
    }
    const waylandTarget = waylandTargetOfInspect(answer.stdout);
    return {
      volumeMounted: hasVscodeVolume(answer.stdout),
      ...(waylandTarget === undefined ? {} : {waylandTarget}),
    };
  }

  /** Logs how a background run ended. */
  function logBackground(
    result: Awaited<ReturnType<CliBridge['runUserCommands']>>,
  ): void {
    if (result.kind === 'done') {
      logger.info('the lifecycle commands finished');
    } else {
      const hook = result.kind === 'lifecycleFailed' ? ` (${result.hook})` : '';
      logger.warn(`the lifecycle commands failed: ${result.kind}${hook}`);
    }
  }

  async function runBlocking(
    remoteEnvironment: Readonly<Record<string, string>>,
    cancellation: AbortSignal,
  ): Promise<{kind: 'done'} | Exclude<ContainerOutcome, {kind: 'ready'}>> {
    if (ready === undefined) {
      logger.warn(
        'the blocking lifecycle commands were skipped: no container is ready',
      );
      return {kind: 'done'};
    }
    if (!ready.commandStage) {
      logger.info(
        'the lifecycle commands were skipped: the configuration sets no lifecycle command',
      );
      return {kind: 'done'};
    }
    const result = await runCommands(
      ready,
      {skipNonBlocking: true, remoteEnvironment},
      cancellation,
    );
    if (result.kind === 'done') {
      return result;
    }
    if (result.kind === 'lifecycleFailed') {
      end();
    }
    return {...result, foundContainerId: ready.containerId};
  }

  function startBackground(
    remoteEnvironment: Readonly<Record<string, string>>,
    personalize: () => Promise<void>,
    dotfiles: DotfilesOptions | undefined,
  ): void {
    const on = ready;
    if (on === undefined) {
      logger.warn(
        'the background lifecycle commands were skipped: no container is ready',
      );
      return;
    }
    background?.abort();
    const own = new AbortController();
    background = own;
    stage = 'running';
    const startsCli = on.commandStage || dotfiles !== undefined;
    if (startsCli) {
      presenter.backgroundStarted(on.display);
    }
    void (async () => {
      let last: Awaited<ReturnType<CliBridge['runUserCommands']>> = {
        kind: 'done',
      };
      if (!startsCli) {
        await personalize();
      } else {
        const first = await runCommands(
          on,
          {
            stopForPersonalization: true,
            remoteEnvironment,
            ...(dotfiles === undefined ? {} : {dotfiles}),
          },
          own.signal,
        );
        last = first;
        if (first.kind === 'done' && !own.signal.aborted) {
          await personalize();
          if (on.postStartStage) {
            last = await runCommands(
              on,
              {
                remoteEnvironment,
                ...(dotfiles === undefined ? {} : {dotfiles}),
              },
              own.signal,
            );
          } else {
            logger.info(
              'the post-start commands were skipped: the configuration sets neither postStartCommand nor postAttachCommand',
            );
            last = {kind: 'done'};
          }
        }
      }
      backgroundStage?.ended();
      if (background === own && !own.signal.aborted) {
        end();
      }
      logBackground(last);
    })();
  }

  /** The queries that find the container of a connection: the primary service's of a Compose project, else the folder's. */
  function queriesOf(
    request: ContainerRequest,
    resolution: ComposeResolution,
  ): string[][] {
    if (resolution.kind === 'ready') {
      return [
        composeDiscoveryArguments(resolution.projectName, resolution.service),
      ];
    }
    if (request.idLabels === undefined) {
      return folderQueries(request.folder);
    }
    return [
      labelsDiscoveryArguments(request.idLabels),
      ...(request.formerIdLabels === undefined
        ? []
        : [labelsDiscoveryArguments(request.formerIdLabels)]),
    ];
  }

  /** The choice among the containers found: by the Compose labels for a Compose project, else by the folder's. */
  function decisionOf(
    request: ContainerRequest,
    resolution: ComposeResolution,
    containers: readonly ContainerFacts[],
  ): Decision {
    if (resolution.kind === 'ready') {
      return decideCompose(request.folder, request.configFile, containers);
    }
    return request.idLabels === undefined
      ? decide(request.folder, request.configFile, containers)
      : decideByLabels(request.idLabels, containers, request.formerIdLabels);
  }

  /** The container the engine holds for the folder after a failed `up`, found again: one the connect kept, or made. */
  async function containerAfterFailure(
    request: ContainerRequest,
    resolution: ComposeResolution,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    if (isAborted(cancellation)) {
      return undefined;
    }
    const found = await discoverWithRetry(
      engine,
      queriesOf(request, resolution),
      cancellation,
    );
    if (found.kind !== 'found') {
      return undefined;
    }
    const remaining = decisionOf(request, resolution, found.containers);
    return remaining.kind === 'create' ? undefined : remaining.containerId;
  }

  /**
   * Removes every container of the services in a Compose project's scope, a rebuild's first step; a container of
   * another service of the project, or of another project, stays. Nothing but the failure is told when one fails.
   */
  async function removeScope(
    resolution: Extract<ComposeResolution, {kind: 'ready'}>,
    cancellation: AbortSignal,
  ): Promise<
    {kind: 'cancelled'} | {kind: 'discoveryFailed'; detail: string} | undefined
  > {
    for (const service of resolution.scope) {
      const listed = await askEngine(
        engine,
        composeDiscoveryArguments(resolution.projectName, service),
        cancellation,
      );
      if (isAborted(cancellation)) {
        return {kind: 'cancelled'};
      }
      if (listed.kind === 'failed') {
        return {kind: 'discoveryFailed', detail: listed.detail};
      }
      for (const containerId of listed.stdout
        .split('\n')
        .filter(line => line !== '')) {
        const removed = await askEngine(
          engine,
          ['rm', '--force', containerId],
          cancellation,
        );
        if (isAborted(cancellation)) {
          return {kind: 'cancelled'};
        }
        if (removed.kind === 'failed') {
          return {
            kind: 'discoveryFailed',
            detail: `the container ${containerId.slice(0, IDENTIFIER_LENGTH)} of the service ${service} couldn't be removed: ${removed.detail}`,
          };
        }
        logger.info(
          `rebuilding: removed the container ${containerId.slice(0, IDENTIFIER_LENGTH)} of the service ${service}`,
        );
      }
    }
    return undefined;
  }

  /** Stops the paused container the user asked to retry; the decision then is to use it as an exited one. */
  async function stoppedForRetry(
    containerId: string,
    containers: readonly ContainerFacts[],
    request: ContainerRequest,
    cancellation: AbortSignal,
  ): Promise<
    | Extract<Decision, {kind: 'use'}>
    | {kind: 'cancelled'}
    | {kind: 'discoveryFailed'; detail: string}
  > {
    const stopped = await askEngine(
      engine,
      ['stop', containerId],
      cancellation,
    );
    if (isAborted(cancellation)) {
      return {kind: 'cancelled'};
    }
    if (stopped.kind === 'failed') {
      return {
        kind: 'discoveryFailed',
        detail: `the paused container ${containerId.slice(0, IDENTIFIER_LENGTH)} couldn't be stopped: ${stopped.detail}`,
      };
    }
    logger.info(
      `retrying: stopped the paused container ${containerId.slice(0, IDENTIFIER_LENGTH)}`,
    );
    return {
      kind: 'use',
      containerId,
      status: 'exited',
      idLabels: containers.some(
        container =>
          container.id === containerId && isLegacy(request.folder, container),
      )
        ? legacyIdLabels(request.folder)
        : idLabels(request.folder, request.configFile),
    };
  }

  /** The properties of the configuration that can mount a target, in the order the first reserved one is reported. */
  function mountSourcesOf(
    request: ContainerRequest,
    composeResolution: ComposeResolution,
  ): MountSource[] {
    if (composeResolution.kind !== 'ready') {
      return [
        {property: 'mounts', targets: request.mounts.map(mountTargetOf)},
        {
          property: 'runArgs',
          targets: runArgsTargets(request.runArgs, request.windowsClient),
        },
        {
          property: 'workspaceMount',
          targets: [mountTargetOf(request.workspaceMount)],
        },
      ];
    }
    return [
      {property: 'mounts', targets: request.mounts.map(mountTargetOf)},
      {
        property: `services.${composeResolution.service}.volumes`,
        targets: (
          composeResolution.model.services.get(composeResolution.service)
            ?.volumes ?? []
        ).map(entry => serviceVolumeTargetOf(entry, request.windowsClient)),
      },
    ];
  }

  async function prepare(
    request: ContainerRequest,
    onStep: (step: ContainerStep) => void,
    onCliEvent: (event: CliEvent) => void,
    cancellation: AbortSignal,
  ): Promise<ContainerOutcome> {
    const {folder, configFile} = request;
    const relayEvent = relayed(onCliEvent);
    stage = 'idle';
    runStart = clock();
    onStep('findingContainer');
    const composeResolution: ComposeResolution =
      compose === undefined
        ? {kind: 'none'}
        : await compose({workspaceFolder: folder, configFile, cancellation});
    if (isAborted(cancellation)) {
      return {kind: 'cancelled'};
    }
    if (composeResolution.kind === 'failed') {
      return {kind: 'discoveryFailed', detail: composeResolution.detail};
    }
    if (composeResolution.kind === 'ready') {
      request.composeIdentified?.({
        project: composeResolution.projectName,
        service: composeResolution.service,
        scope: composeResolution.scope,
      });
    }
    const reserved = request.cacheVolume
      ? reservedMount(mountSourcesOf(request, composeResolution))
      : undefined;
    if (reserved !== undefined) {
      return {kind: 'reservedMount', ...reserved};
    }
    const discovery = await discoverWithRetry(
      engine,
      queriesOf(request, composeResolution),
      cancellation,
    );
    if (discovery.kind === 'cancelled') {
      return {kind: 'cancelled'};
    }
    if (discovery.kind !== 'found') {
      return discovery;
    }
    const decided = decisionOf(
      request,
      composeResolution,
      discovery.containers,
    );
    const paused =
      request.rebuild === undefined &&
      decided.kind === 'unusable' &&
      decided.status === 'paused'
        ? decided
        : undefined;
    const retry =
      paused !== undefined && (await request.pausedRetry(paused.containerId))
        ? paused
        : undefined;
    if (
      decided.kind === 'unusable' &&
      request.rebuild === undefined &&
      retry === undefined
    ) {
      return decided;
    }
    // The step covers making a container or starting one; a container that already runs needs neither
    if (
      request.rebuild !== undefined ||
      retry !== undefined ||
      decided.kind !== 'use' ||
      decided.status !== 'running'
    ) {
      onStep('startingContainer');
    }
    const decision =
      retry === undefined
        ? decided
        : await stoppedForRetry(
            retry.containerId,
            discovery.containers,
            request,
            cancellation,
          );
    if (decision.kind === 'cancelled' || decision.kind === 'discoveryFailed') {
      return decision;
    }
    const rebuilding = request.rebuild !== undefined;
    // a rebuild replaces the container with the current labels; a use keeps the labels its tier chose
    const ownLabels = request.idLabels ?? idLabels(folder, configFile);
    const targetIdLabels =
      !rebuilding && decision.kind === 'use'
        ? decision.idLabels
        : [...ownLabels];
    const target: CliTarget = {
      workspaceFolder: request.distroFolder ?? folder,
      configFile,
      dockerPath: request.dockerPath,
      idLabels: targetIdLabels,
      mountWorkspaceGitRoot: true,
      mountGitWorktreeCommonDir: request.mountGitWorktreeCommonDir,
      features: request.features,
      mounts: [
        ...(request.cacheVolume
          ? [
              composeResolution.kind === 'ready' ||
              request.composeWorkspaceMount !== undefined
                ? EXTERNAL_VOLUME_MOUNT
                : VOLUME_MOUNT,
            ]
          : []),
        ...(request.extraMounts ?? []),
        ...(request.composeWorkspaceMount === undefined
          ? []
          : [request.composeWorkspaceMount]),
      ],
      logLevel: request.logLevel,
      ...(userDataFolder === undefined || !bridge.onClient
        ? {}
        : {userDataFolder}),
      ...(request.updateRemoteUserUidDefault === undefined
        ? {}
        : {updateRemoteUserUidDefault: request.updateRemoteUserUidDefault}),
      ...(composeResolution.kind === 'ready'
        ? {environment: {COMPOSE_PROJECT_NAME: composeResolution.projectName}}
        : {}),
      ...(composeResolution.kind === 'ready' &&
      composeResolution.composeFile !== undefined
        ? {composePath: composeResolution.composeFile}
        : {}),
    };
    // a rebuild removes the folder's containers itself, whatever their labels: the CLI's remove would miss a legacy one
    // (it only finds the labels it's given), and its check of the disallowed Features runs before its remove. It does so
    // only once the configuration is read and names a container source: without one the CLI's `up` fails before it removes
    // anything, and the existing container stays
    // a Compose project's rebuild removes the containers of its whole scope instead, by the project's labels
    const composeRebuild = rebuilding && composeResolution.kind === 'ready';
    const removing =
      rebuilding && !composeRebuild
        ? await removableContainers(
            discovery.containers,
            {...target, idLabels: []},
            cancellation,
          )
        : undefined;
    if (removing === 'cancelled') {
      return {kind: 'cancelled'};
    }
    for (const container of removing ?? []) {
      if (
        // a container that is already removing will be gone on its own, and the rm would only fail on it
        container.status !== 'removing'
      ) {
        const kind = isLegacy(folder, container)
          ? 'the legacy container'
          : 'the container';
        const removed = await askEngine(
          engine,
          ['rm', '--force', container.id],
          cancellation,
        );
        if (isAborted(cancellation)) {
          return {kind: 'cancelled'};
        }
        if (removed.kind === 'failed') {
          return {
            kind: 'discoveryFailed',
            detail: `${kind} ${container.id.slice(0, IDENTIFIER_LENGTH)} couldn't be removed: ${removed.detail}`,
          };
        }
        logger.info(
          `rebuilding: removed ${kind} ${container.id.slice(0, IDENTIFIER_LENGTH)}`,
        );
      }
    }
    if (composeResolution.kind === 'ready' && rebuilding) {
      const removedScope = await removeScope(composeResolution, cancellation);
      if (removedScope !== undefined) {
        return removedScope;
      }
    }
    if (rebuilding && !composeRebuild) {
      logger.info(
        `rebuilding: the dev container CLI removes ${discovery.containers.map(container => container.id.slice(0, IDENTIFIER_LENGTH)).join(', ') || 'no container'} first`,
      );
    }
    if (request.cacheVolume) {
      // The cache volume exists once a connect has passed trust and the pre-flight, whatever the build does next.
      const created = await new Promise<EngineAnswer>(resolve => {
        execFile('/usr/bin/docker', ['volume', 'create', VOLUME_NAME], error => {
          resolve(
            error === null
              ? {kind: 'ok', stdout: ''}
              : {kind: 'failed', detail: String(error), stderr: ''},
          );
        });
      });
      // A volume that is already there is what creating it was for: Podman, unlike Docker, fails to create one.
      if (
        created.kind === 'failed' &&
        (
          await askEngine(
            engine,
            ['volume', 'inspect', VOLUME_NAME],
            cancellation,
          )
        ).kind === 'failed'
      ) {
        logger.warn(
          `the vscode volume could not be created before the build: ${created.detail}`,
        );
      }
    }
    const upResult = await bridge.up(
      {
        ...target,
        terminalSize: presenter.terminalSize(),
        ...(composeResolution.kind === 'ready'
          ? {
              environment: {
                ...target.environment,
                ...composeResolution.upEnvironment,
              },
            }
          : {}),
      },
      {
        removeExistingContainer: rebuilding && !composeRebuild,
        buildNoCache: request.rebuild?.buildNoCache ?? false,
        workspaceMountConsistency: request.workspaceMountConsistency,
        gpuAvailability: request.gpuAvailability,
      },
      relayEvent,
      cancellation,
      // eslint-disable-next-line @typescript-eslint/unbound-method -- the presenter's method holds no this
      presenter.attachStdin,
    );
    if (upResult.kind !== 'up') {
      if (
        upResult.kind === 'lifecycleFailed' &&
        upResult.hook !== INITIALIZE_COMMAND
      ) {
        end();
      }
      const foundContainerId = await containerAfterFailure(
        request,
        composeResolution,
        cancellation,
      );
      return foundContainerId === undefined
        ? upResult
        : {...upResult, foundContainerId};
    }
    if (
      composeResolution.kind === 'ready' &&
      upResult.composeProjectName !== undefined &&
      upResult.composeProjectName !== composeResolution.projectName
    ) {
      logger.warn(
        `the dev container CLI used the Compose project ${upResult.composeProjectName} where ${composeResolution.projectName} was computed`,
      );
    }
    if (
      !rebuilding &&
      decision.kind === 'use' &&
      decision.containerId !== upResult.containerId
    ) {
      logger.warn(
        `the dev container CLI used ${upResult.containerId.slice(0, IDENTIFIER_LENGTH)} where ${decision.containerId.slice(0, IDENTIFIER_LENGTH)} was chosen`,
      );
    }
    const mounts = await containerMounts(upResult.containerId, cancellation);
    ready = {
      target,
      containerId: upResult.containerId,
      onCliEvent: relayEvent,
      postStartStage: hasPostStartStage(upResult.mergedConfiguration),
      commandStage: hasCommandStage(upResult.mergedConfiguration),
      display: 'terminal',
    };
    onStep('containerReady');
    return {
      kind: 'ready',
      containerId: upResult.containerId,
      remoteUser: upResult.remoteUser,
      remoteWorkspaceFolder: upResult.remoteWorkspaceFolder,
      volumeMounted: mounts.volumeMounted,
      ...(mounts.waylandTarget === undefined
        ? {}
        : {waylandTarget: mounts.waylandTarget}),
      created: !discovery.containers.some(
        container => container.id === upResult.containerId,
      ),
      ...(composeResolution.kind === 'ready' &&
      composeResolution.serviceDockerfile !== undefined
        ? {serviceDockerfile: composeResolution.serviceDockerfile}
        : {}),
      ...(upResult.configuration === undefined
        ? {}
        : {configuration: upResult.configuration}),
      ...(upResult.mergedConfiguration === undefined
        ? {}
        : {mergedConfiguration: upResult.mergedConfiguration}),
    };
  }

  return {
    prepare,
    adopt: (containerId, target, onCliEvent, postStartStage) => {
      ready = {
        target,
        containerId,
        onCliEvent: relayed(onCliEvent),
        postStartStage,
        commandStage: true,
        display: 'logOnly',
      };
    },
    runBlocking,
    startBackground,
    stopBackground: () => {
      background?.abort();
      if (stage === 'running') {
        end();
      }
    },
  };
}
