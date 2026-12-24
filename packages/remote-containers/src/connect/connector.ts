/**
 * @fileoverview The connector the resolver host runs for every dev container resolve of the window: it checks the
 * engine, has the container found or made, has the server installed and started inside it, relays a port on the host's
 * loopback into it, and holds the connection until the window ends or connects again.
 */

import {handCloneTo} from '../volumes/clone-owner.ts';
import {join, posix} from 'node:path';
import type {
  ConnectInput,
  ConnectPhase,
  Connected,
  Connector,
  ContainerTarget,
  DecodedTarget,
  Failed,
} from 'lib-authority';
import type {ExecServer} from 'lib-server';
import type {SshHost, SshHostFailed} from './ssh-connect.ts';
import type {SshGnupg} from '../relays/ssh-gnupg.ts';
import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import type {OverrideValue} from 'lib-product';
import {
  type DevContainerFolder,
  type DevContainerTarget,
  devContainerTargetOf,
  folderTargetOf,
  windowPayloadOf,
} from '../authority/payload.ts';
import type {
  AttachedCliTarget,
  CliTarget,
  DotfilesOptions,
} from '../cli/cli-arguments.ts';
import {
  attachedReadyTarget,
  attachedRunsBridge,
  type RunWithCopy,
} from './attached-bridge.ts';
import type {VolumeWorkspace} from '../cli/override-pre-pass.ts';
import {composeWorkspaceMountOf} from '../volumes/compose-workspace.ts';
import type {BootstrapCli} from '../cli/bootstrap-cli.ts';
import type {PlacedCli} from '../cli/cli-paths.ts';
import type {NodeCliPorts} from '../cli/node-cli-ports.ts';
import {
  bootstrapRemoveArguments,
  type BootstrapSettings,
} from '../volumes/bootstrap.ts';
import {type BuildContext, readyImage} from '../volumes/bootstrap-start.ts';
import {
  ignoredWorkspaceFolderOf,
  withoutWorkspaceFolderOf,
} from '../attach/config-files.ts';
import {attachedContainerStep} from '../attach/connect-step.ts';
import {attachPickKeyOf} from '../attach/pick-record.ts';
import {type IdRecord, startAttachedContainer} from '../attach/find.ts';
import {type AttachedTarget, attachedTargetOf} from '../attach/payload.ts';
import type {ListedContainer} from '../explorer/listed-containers.ts';
import type {Dialer} from 'lib-forwarding';
import {appleDialer, appleExecCommands} from '../attach/apple-exec.ts';
import type {AppleContainer} from '../attach/apple-containers.ts';
import {appleTargetOf, applePickKeyOf} from '../attach/apple-payload.ts';
import {inspectedAppleContainer} from '../attach/apple-state.ts';
import {k8sExecCommands, k8sDialer} from '../attach/k8s-exec.ts';
import {type K8sTarget, k8sTargetOf} from '../attach/k8s-payload.ts';
import {k8sPickKeyOf} from '../attach/k8s-pick-record.ts';
import {inspectedPod} from '../attach/k8s-state.ts';
import {
  type DevContainerVolume,
  holdsTemplate,
  volumeTargetOf,
} from '../volumes/volume-payload.ts';
import {volumeInspectArguments} from '../volumes/clone-volume.ts';
import {exploredFacts} from '../volumes/explored-content.ts';
import type {ExternalConfiguration} from '../volumes/external-configuration.ts';
import {
  ensureExploreDefinition,
  EXPLORE_WORKSPACE_MOUNT,
  type ExploreDefinition,
  EXPLORE_IMAGE_VARIABLE,
  EXPLORE_VOLUME_VARIABLE,
  exploredVolumeNameValid,
  exploreIdLabels,
} from '../volumes/explore-definition.ts';
import type {ContextSources} from '../volumes/build-context.ts';
import {githubCloneBaseOf} from '../volumes/pull-request-lookup.ts';
import {resolveRecovery} from '../volumes/recovery-resolve.ts';
import {
  type BootstrapPass,
  resolveVolume,
  type VolumeContainerRequest,
} from '../volumes/volume-resolve.ts';
import type {CliBridge} from '../cli/cli-bridge.ts';
import {
  type ConfigurationResult,
  type CliEvent,
  type CliFailure,
  cliDescriptionOf,
  noNameFailure,
  cliFailureText,
  withoutControlSequences,
} from '../cli/cli-lines.ts';
import {featureFailureOf, requestedFeaturesOf} from '../cli/failing-feature.ts';
import type {PathMapper, WslRunner} from 'lib-wsl';
import {recordOf} from '../json-record.ts';
import type {EngineHost} from '../engine/engine-host.ts';
import {
  type EngineWslSettings,
  engineHostOf,
  originWindowOf,
} from '../engine/engine-host-of.ts';
import {wslEngineHost} from '../engine/wsl-engine-host.ts';
import type {RegisteredDistro} from '../engine/wsl-distro-check.ts';
import {type DistroPaths, distroPathsOf} from '../engine/distro-paths.ts';
import {
  type ResolvedEngineHost,
  resolvedHostOf,
} from '../engine/wsl-host-resolve.ts';
import {
  type EngineEnvironment,
  environmentOfPinned,
  engineLabelOf,
  type PinnedEngine,
  withEnvironment,
} from '../engine/effective-engine.ts';
import {
  engineBaseOf,
  executableOf,
  fileOf,
  type ProgramSearch,
} from '../engine/executable.ts';
import {effectiveAction} from '../shutdown/effective-action.ts';
import type {
  ContainerIdentity,
  EngineCoordinates,
} from '../shutdown/protocol.ts';
import {
  metadataArguments,
  recordedMetadataOf,
} from '../shutdown/recorded-metadata.ts';
import {REGISTER_WAIT_MILLISECONDS} from '../shutdown/helper-request.ts';
import type {ShutdownMessenger} from '../shutdown/window-lease.ts';
import {sourceTypesValid} from '../config/source-types.ts';
import {type PreflightDependencies, secondCheck} from '../engine/preflight.ts';
import {
  type ExecCommands,
  execChannelOf,
  execChannelOver,
} from '../exec/exec-channel.ts';
import {stagedGitConfig} from '../volumes/bootstrap-git-config.ts';
import {startBootstrapRelay} from '../volumes/bootstrap-relay.ts';
import {
  hasPostStartStage,
  type BackgroundStage,
  type ContainerLifecycle,
  type ContainerOutcome,
  type ContainerRequest,
  type ContainerStep,
  type LifecyclePresenter,
} from '../lifecycle/container-lifecycle.ts';
import {
  configurationEntries,
  effectiveExtensions,
  settingEntries,
} from '../extensions/extension-list.ts';
import {requireLocalPortSettings} from '../ports/port-attributes.ts';
import {configurationSettings} from '../settings/configuration-settings.ts';
import {layeredMcp} from '../settings/layer-settings.ts';
import {devPortOf} from './dev-port.ts';
import {idLabels} from '../lifecycle/labels.ts';
import {
  type RebuildHandoffs,
  takeRebuildIntent,
} from '../open/rebuild-intent.ts';
import {takePausedRetry} from '../state/paused-retry.ts';
import {REQUEST_MILLISECONDS} from '../shutdown/window-lease.ts';
import type {IntentMemento} from '../state/timed-store.ts';
import {
  ensureTrusted,
  TRUST_TEMPLATES,
  type TrustNeeds,
  type TrustPort,
} from '../trust/trust-gate.ts';
import {
  extensionHostEnvironmentOf,
  type ProbeMode,
  probedEnvironmentOf,
  probeModeOf,
  probeScriptOf,
  containerXdgHomeOf,
  remoteEnvironmentOf,
} from './remote-environment.ts';
import {
  cancelled,
  attachFailed,
  attachWarningRefused,
  cloneConsentRefused,
  configurationInvalid,
  containerGone,
  commandFailed,
  containerSetupFailed,
  obsoleteDebian,
  disallowedFeature,
  featureResolutionFailed,
  vscodeMountReserved,
  containerUnusable,
  engineCheckFailed,
  type FailedContainer,
  malformedAuthority,
  remoteEngine,
  transportLost,
  trustDeclined,
} from './failures.ts';
import type {OpenRelay, RelayRequest} from './host-relay.ts';
import {
  mountGitWorktreeCommonDirOf,
  workspaceMountConsistencyOf,
} from './mount-settings.ts';
import {gpuAvailabilityOf} from './gpu-availability.ts';
import {mainMountOf, mainWorktreeOf} from './worktree-tree.ts';
import {featureSettingsOf} from './feature-settings.ts';
import {
  commandsRan,
  markerInspectArguments,
  markersNeeded,
  parseMarkerInspect,
} from '../cli/cli-markers.ts';
import {
  type ContainerState,
  type ReconnectionOutcome,
  reconnectionOutcomeOf,
} from './reconnection.ts';
import type {
  ServerFiles,
  ServerRequest,
  ServerResult,
  StartedContainerServer,
} from './server-steps.ts';
import {AGENT_VARIABLE, agentVariablesOf} from '../relays/agent-relay.ts';
import type {ContainerEnvironment} from '../relays/container-environment.ts';
import {IPC_VARIABLE} from '../relays/credential-relay.ts';
import {waylandVariablesOf} from '../relays/wayland.ts';
import {
  copyGitConfig,
  type GitConfigCopyOutcome,
  type HostGitConfig,
} from '../personalization/git-config-copy.ts';
import {setGlobalHelper} from '../personalization/git-global-helper.ts';
import {
  addSafeDirectory,
  type HostProgram,
  ownerReadOf,
  type SafeDirectoryPorts,
} from '../personalization/safe-directory.ts';
import {copyKnownHosts} from '../personalization/known-hosts-copy.ts';
import {
  credentialWrapperText,
  remoteUserId,
  setSystemHelper,
} from '../personalization/git-credentials.ts';
import {
  dockerOnPath,
  setDockerCredentials,
} from '../personalization/docker-credentials.ts';
import {
  copyKeyring,
  type GpgTarget,
  gpgTargetOf,
  importKeys,
  keyringPlanOf,
} from '../personalization/gpg-agent.ts';
import type {GpgAgentLaunch, HostGnupg} from '../relays/host-gpg.ts';
import {OWN_PREFIX} from '../personalization/docker-config-file.ts';
import {
  dockerConfigurationOf,
  hasCredentialSource,
} from '../relays/docker-credential-relay.ts';
import {
  installRelayIpcScript,
  relayIpcScriptPath,
} from '../relays/relay-ipc-script.ts';
import {
  type LocalPersonalizationSettings,
  type PersonalizationSettings,
  personalizationSettingsOf,
  readMachineValues,
} from '../settings/personalization-settings.ts';
import type {
  RelayHost,
  RelayHostRequest,
  RelayHostStart,
  RelayKind,
} from '../relays/relay-host.ts';
import type {VolumeFacts} from './recent-label.ts';
import type {WindowIdentity} from './window-identity.ts';
import {reasonOf} from './extension-cache.ts';
import {isComposeConfiguration} from '../config/configuration-text.ts';
import {
  containerCanonicalOf,
  dropTrusted,
  recordTrusted,
  trustedContainerOf,
  type ContainerCanonical,
} from './container-trust.ts';
import type {DeclaredPorts} from '../ports/declared-forwards.ts';
import {
  appPortOf,
  engineIsLocal,
  publishedForwards,
  staticForwards,
} from '../ports/static-forwards.ts';

/** The kinds of failure that, once the container is set up, say the attach failed: the server, the CLI or the relay. */
const SERVER_SIDE_FAILURES: ReadonlySet<string> = new Set([
  'serverFailed',
  'cliNotPlaced',
  'relayFailed',
]);

/** The relay variables the lifecycle commands and the extension host get; the relays add theirs. */
/** The relay host one connect started, if any: held while the connect runs, then by the connection. */
interface RelayLease {
  host?: RelayHost;
  /** Where this machine's SSH agent is, once phase E has set the agent relay up; undefined when there is none. */
  hostAgentPath?: string | undefined;
  /** The variables of the host's Wayland socket, when the container carries it. */
  wayland?: Readonly<Record<string, string>>;
  /** The machine settings this connection's personalization follows, once phase E has read them. */
  personalization?: PersonalizationSettings;
  /** The `credential.helper` value that names this connection's helper, once phase E has installed it. */
  credentialHelper?: string;
  /** What the Git configuration copy told the steps after it. */
  gitConfig?: GitConfigCopyOutcome;
  /** Starts the GnuPG agent of the host the `gpg` relay of this connection reaches, once phase E has set that relay up. */
  gpgLaunch?: (cancellation: AbortSignal) => Promise<GpgAgentLaunch>;
}

/** What the configuration read sets in the container's environment: nothing when it could not be read or sets none. */
function containerEnvOf(configuration: {
  kind: string;
  configuration?: Readonly<Record<string, unknown>>;
}): ContainerEnvironment {
  return (
    recordOf(
      configuration.kind === 'configuration'
        ? configuration.configuration?.containerEnv
        : undefined,
    ) ?? {}
  );
}

/** The variables of the relays a connect set up: none when it started no relay host. */
function relayVariablesOf(
  relays: RelayLease,
): Readonly<Record<string, string>> {
  return agentVariablesOf(
    {...relays.wayland, ...relays.host?.variables},
    relays.hostAgentPath !== undefined,
  );
}
/** The CLI's levels for an info, a warning and an error event. */
const CLI_INFO_LEVEL = 3;
const CLI_WARNING_LEVEL = 4;
const CLI_ERROR_LEVEL = 5;

/** An answer to the register slower than this is logged: the helper held it for a stop of the container that was running. */
const SLOW_REGISTER_MILLISECONDS = 1000;

/** The number of the connection through the relay that the remote extension host makes: the first is the management one, which races the title. */
const EXTENSION_HOST_CONNECTION = 2;

/** How many characters of a container's identifier the log shows. */
const IDENTIFIER_LENGTH = 12;

/** How long a canonical request waits for the configuration read, in milliseconds (windows contracts §3.2). */
const CANONICAL_READ_MILLISECONDS = 30_000;

/** How long the decline's modal waits for its OK before the folder reopens locally, in milliseconds. */
const DECLINED_MODAL_MILLISECONDS = 5000;

/** What the connection the window holds says of itself, for the code that shows the window's own container. */
export interface HeldConnection {
  containerId: string;
  /** The local folder the container shows. */
  hostPath: string;
  /** The folder the container shows it at. */
  remoteWorkspaceFolder: string;
  /** The engine the connection was made with, whatever `dev.containers.dockerPath` says now. */
  engine: EngineHost;
  /** The `sh` of the host the engine runs on: the program the engine's `docker` is, started in its place. */
  shell: EngineHost;
  /** The program the engine runs, as the connect resolved it: `dev.containers.dockerPath`, or the pod's or Apple container's own. */
  dockerPath: string;
  /** Where the engine runs: this machine, an SSH or Tunnels host, or a WSL distro. */
  engineHost: 'local' | 'ssh' | 'distro';
  /** The user the connection works as. */
  remoteUser: string;
  /** The local path of the configuration file the connection was made for. */
  configFile: string;
  /** Whether this connection created the container: a first build, a rebuild, or a build after it was removed. */
  created: boolean;
  /** The Dockerfile the primary service of a Compose configuration builds from, absolute; none otherwise. */
  serviceDockerfile?: string;
  /** Whether the connection holds a container of a family whose engine is its own program (a pod's `kubectl`, an Apple container's `container`) and no Docker command reads. */
  podWindow?: true;
}

/** The connector, with the identity the window's label reads. */
export interface ContainerConnector extends Connector {
  /** The container the window's last connect found and ended without a connection; nothing once a connect succeeds. */
  failedContainer(): FailedContainer | undefined;
  /** The container the window's last attach found, running or not; nothing before one was found. */
  attachedContainer(): ListedContainer | undefined;
  /** The SSH host the window's last connect went through; nothing when it was on this machine. */
  routedAlias(): string | undefined;
  /** Starts or unpauses the container the last attach found, through the engine it was found with; whether it did. */
  startAttachedContainer(): Promise<boolean>;
  /** The identity of the connection the window holds; nothing before the first connect. */
  heldIdentity(): WindowIdentity | undefined;
  /**
   * The identity the latest attempt read from its configuration, once the attempt's container was ready; none while it
   * wasn't, and none once the next attempt begins.
   */
  attemptIdentity(): WindowIdentity | undefined;
  /**
   * What the latest connect of a volume window found of the volume, for its Open Recent label: whether the connect created
   * it, or whether an explored one holds nothing; nothing before such a connect ends ready, and none once the next begins.
   */
  volumeFacts(): VolumeFacts | undefined;
  /** The ports the connection the window holds declared; nothing before the first connect. */
  heldPorts(): DeclaredPorts | undefined;
  /**
   * Removes `requireLocalPort` from the container's machine settings, when they hold it: the first step of the
   * declared forwards on every connect, since core applies it when it forwards a port. It never rejects.
   */
  clearRequireLocalPort(): Promise<void>;
  /**
   * Sets the port attributes the connect left out, `requireLocalPort` among them, in the container's machine settings,
   * once the connection's declared forwards have settled. Nothing when the window holds no connection or the
   * configuration has none to set; it never rejects.
   */
  restoreRequireLocalPort(): Promise<void>;
  /** The connection the window holds; nothing before the first connect, and nothing once it is given back. */
  heldConnection(): HeldConnection | undefined;
  /** Calls the listener when the connection the window holds is made or given back; gives the way to stop listening. */
  onHeldChanged(listener: () => void): () => void;
  /**
   * Tells the shutdown helper about the connection this window is about to make, from the authority it was opened on and
   * before the connect starts: nothing for another kind of authority or a folder that is not trusted yet.
   */
  announceShutdown(authority: string | undefined): void;
  /** Tells the shutdown helper that the window leaves the container it holds, before the window reloads elsewhere. */
  leaveShutdown(): Promise<void>;
  /**
   * Tells the shutdown helper, right before this window reloads into the container of `payload`, that the reload will
   * hold that container, so that a check that runs before the reloaded window registers does not stop it: nothing for a
   * payload of another kind or a folder that is not trusted, and nothing more for a container it already handed over. It
   * waits for the helper's answer no longer than a request.
   */
  handOverShutdown(payload: string): Promise<void>;
  /** Takes back the hand-over this window made, for a command that ends without the reload; nothing when there is none. */
  releaseHandOverShutdown(): Promise<void>;
  /**
   * What a URI of this window's container stands for: the local path of a container folder, a URI of the extension's own
   * scheme for a path of a trusted container that has no local path, and nothing otherwise.
   */
  canonicalPathOf(
    authority: string,
    path: string,
  ): Promise<string | ContainerCanonical | undefined>;
}

/** What a connect to a clone in a volume needs beyond a folder's. */
export interface VolumeConnectDependencies {
  /** The bootstrap settings, read at every start. */
  bootstrapSettings(): BootstrapSettings;
  buildContext(): Promise<BuildContext>;
  /** The files of this extension a build context is made of, for the one that is written on an SSH host. */
  contextSources(): ContextSources;
  /** Whether our record says the source of `payload` was typed. */
  typed(payload: string): boolean;
  clearTyped(payload: string): Promise<void>;
  /** Whether our record says the command made the volume of `payload` and filled it with a template. */
  template(payload: string): boolean;
  clearTemplate(payload: string): Promise<void>;
  /** The text of the editor's file URI of the POSIX path `posixPath`. */
  fileUriText(posixPath: string): string;
  /**
   * The bridge whose CLI runs in the bootstrap container, through `engine`'s program `dockerPath` started with `ports`
   * (the SSH host's, on a route), the configuration rewritten for `workspace`.
   */
  bootstrapBridge(
    bootstrap: string,
    placedCli: PlacedCli,
    workspace: VolumeWorkspace,
    environment: Readonly<Record<string, string | undefined>>,
    engine: {
      host: EngineHost;
      dockerPath: string;
      ports: NodeCliPorts | undefined;
    },
  ): CliBridge;
  /** Places the CLI over `channel`, root's in the bootstrap container of a custom image whose check found a `node` or not. */
  bootstrapCli(
    channel: HostChannel,
    nodeFound: boolean,
    cancellation: AbortSignal,
  ): Promise<BootstrapCli>;
  /** The override a clone's configuration text gets for `workspace`, with `environment`. */
  rewriteFor(
    environment: Readonly<Record<string, string | undefined>>,
    workspace: VolumeWorkspace,
  ): (configText: string) => string | undefined;
  /** The bridge on the host for the runs after `up`, over the configuration's text rewritten for `workspace`. */
  hostBridge(
    configText: string,
    workspace: VolumeWorkspace,
    environment: Readonly<Record<string, string | undefined>>,
  ): CliBridge;
  /** A fresh, empty folder on the host that the CLI is given as its workspace folder there. */
  standIn(): Promise<{folder: string; dispose(): Promise<void>}>;
  /**
   * The definition Explore a Volume opens a volume in, written when it is not there: the default one, or with a
   * configured bootstrap image (`image` not empty) the custom one.
   */
  exploreDefinition(image: string): Promise<ExploreDefinition>;
  /**
   * The clone's trust confirmation of the profile for the clone of `repositoryPath`: given already, passed for a sample
   * the command picked from its table, or asked now; when refused, the window goes back to a local one.
   */
  consent(repositoryPath: string): Promise<boolean>;
  /** Whether the user asked for the recovery of `volumeName`, in a failing clone of it. */
  recoveryPicked(volumeName: string): boolean;
  /** The file the synthetic configuration of the recovery container of `volumeName` lies in. */
  recoveryConfigFile(volumeName: string): string;
  /** The tag of the image every recovery container of this setup runs from. */
  recoveryImageTag(): Promise<string>;
  /** Writes `text` to `file`, replacing it and making its folder. */
  writeRecoveryFile(file: string, text: string): Promise<void>;
  /** The external configuration the current settings give for the clone of `url`, none when they give none. */
  externalConfiguration(
    url: string,
  ): Promise<ExternalConfiguration | undefined>;
  /** Shows that only the latest commits of `repository` were cloned. */
  showShallow(repository: string): void;
  /** How long the deepening of a clone may print nothing before it is given up. */
  deepenStallMilliseconds: number;
  /**
   * Has the user add a configuration to the clone in `folder` of the bootstrap container `bootstrap`, through `engine`'s
   * program; when the user leaves, the window goes back to a local one.
   */
  addConfiguration(
    bootstrap: string,
    folder: string,
    engine: {host: EngineHost; dockerPath: string},
  ): Promise<'written' | 'left'>;
  /**
   * Copies the folder of the external configuration `external` into the bootstrap container `bootstrap` through
   * `engine`'s program, and gives the copy's configuration file in it, or why the copy failed.
   */
  copyConfiguration(
    bootstrap: string,
    external: ExternalConfiguration,
    engine: {host: EngineHost; dockerPath: string},
  ): Promise<{file: string} | {detail: string}>;
}

/** The user's picks and the attach warning: a target that was not picked is connected only after the warning is confirmed. */
interface PickGate {
  /** The targets the user picked: the attach command records one before it opens its window. */
  picks: {
    includes: (key: string) => boolean;
    record: (key: string) => Promise<void>;
  };
  /** The attach warning, asked whatever was answered before; whether the user confirmed. */
  confirm: () => Promise<boolean>;
}

/** What a connect to an attached container needs beyond a folder's. */
interface AttachedConnectDependencies extends PickGate {
  /** The ids recorded at successful attaches. */
  record: IdRecord;
  /** The attach configuration file that applies to the container; none when there is none. */
  configFileOf: (container: ListedContainer) => Promise<string | undefined>;
  /** The text of an attach configuration file; none when it can't be read. */
  readConfig: (file: string) => Promise<string | undefined>;
  /** Runs each lifecycle run with a copy of `text` in a file of its own, removed once the run settles. */
  withCopyOf: (text: string) => RunWithCopy;
}

/** The settings the CLI's `up` takes: the workspace mount's consistency and the GPU availability, as the settings have them. */
function engineSettingsOf(settings: {
  workspaceMountConsistency: unknown;
  gpuAvailability: unknown;
}): {workspaceMountConsistency: string; gpuAvailability: string} {
  return {
    workspaceMountConsistency: workspaceMountConsistencyOf(
      settings.workspaceMountConsistency,
    ),
    gpuAvailability: gpuAvailabilityOf(settings.gpuAvailability),
  };
}

/** What a connect to a Kubernetes pod needs beyond a folder's. */
interface PodConnectDependencies extends PickGate {
  /** `kubectl` as an engine with the login shell's environment. */
  kubectl: EngineHost;
}

/** What a connect to an Apple container needs beyond a folder's. */
interface AppleConnectDependencies extends PickGate {
  /** The `container` program as an engine, looked for at each use. */
  container: EngineHost;
}

/** What a command needs to run its engine and CLI in a WSL distro. */
export interface WslConnectDependencies {
  runner: WslRunner;
  /** `executeInWSL` and `executeInWSLDistro`, each read through its legacy twin. */
  settings(): EngineWslSettings;
  /**
   * The engine variables the user's settings set, without the editor's environment: in a distro the engine is the
   * distro's environment plus these, never the Windows environment a payload pinned.
   */
  engineSettings(): EngineEnvironment;
  /** Gives a Windows path as a path in a distro. */
  mapper: PathMapper;
  /** The CLI bridge in `distro`, for the environment its processes get. */
  cliFor(
    distro: RegisteredDistro,
    environment: Readonly<Record<string, string | undefined>>,
  ): CliBridge;
}

/** The SSH side of the connector: a window nested in an SSH window runs its engine and CLI on the SSH host. */
export interface SshConnectDependencies {
  /** The host of one resolve's exec server, for the outer authority `outer`; the exec server is never kept. */
  hostOf(
    server: ExecServer,
    outer: DecodedTarget | undefined,
  ): Promise<SshHost | SshHostFailed>;
  /** The engine variables the user's settings set, without the editor's environment: the host's own are its own. */
  engineSettings(): EngineEnvironment;
}

/** What the connector is made from. */
export interface ContainerConnectorDependencies {
  /** The SSH side; without it a window with an outer hop is refused. */
  sshHosts?: SshConnectDependencies;
  /** The WSL engine hosts; without them every command runs on the local host. */
  wslHosts?: WslConnectDependencies;
  /** What an attach to a running container needs; without it, an attached payload is no authority the connector reads. */
  attached?: AttachedConnectDependencies;
  /** What an attach to a Kubernetes pod needs; without it, a pod payload is no authority the connector reads. */
  pods?: PodConnectDependencies;
  /** What an attach to an Apple container needs; without it, an Apple container payload is no authority the connector reads. */
  apple?: AppleConnectDependencies;
  /** What a clone in a volume needs; without it, a volume payload is no authority the connector reads. */
  volumes?: VolumeConnectDependencies;
  /** Whether a file or a folder exists on this machine. */
  pathExists(place: string): Promise<boolean>;
  /** The text of a file of this machine, or none when it cannot be read. */
  readHostText(file: string): Promise<string | undefined>;
  /** The path of the window's own root folder when it is a folder of this extension's authority; none otherwise. */
  windowRoot(): string | undefined;
  /** The program a read before the trust answer is given (see `noEngineProgramOf`). */
  noEngineProgram: string;
  /** The client's platform, as `process.platform` names it. */
  clientPlatform: string;
  /** Where a bare program name is looked up on a Windows client; the editor's own `PATH` when absent. */
  programSearch?: ProgramSearch;
  /** The configuration files of a folder, in the order of the picker. */
  discoverConfigurations(
    folder: string,
  ): Promise<ReadonlyArray<{file: string}>>;
  /** The engine for the program a connect will spawn. */
  engineFor(file: string): EngineHost;
  /** The CLI bridge for the environment its processes get. */
  cliFor(environment: Readonly<Record<string, string | undefined>>): CliBridge;
  /** The container lifecycle over an engine and a CLI; a clone in a volume gives its background stage. */
  lifecycleFor(
    engine: EngineHost,
    cli: CliBridge,
    presenter: LifecyclePresenter,
    backgroundStage?: BackgroundStage,
  ): ContainerLifecycle;
  /** The settings this connector reads, at every connect. */
  settings(): {
    dockerPath: unknown;
    serverDownloadBaseUrl: OverrideValue | undefined;
    serverDownloadFolder: unknown;
    /** The user's own value of `remote.serverDownloadRedirectHosts`, `undefined` when unset. */
    serverDownloadRedirectHosts: unknown;
    cacheVolume(): boolean;
    /** The effective value of `dev.containers.workspaceMountConsistency` (its deprecated twin counts when it is unset). */
    workspaceMountConsistency: unknown;
    /** The value of `dev.containers.gpuAvailability`, `undefined` when unset. */
    gpuAvailability: unknown;
    /** The user's value of `dev.containers.experimentalMountGitWorktreeCommonDir`, `undefined` when unset. */
    mountGitWorktreeCommonDir: unknown;
    /** The user's value of `dev.containers.defaultFeatures`, `undefined` when unset. */
    defaultFeatures: unknown;
    /** The user's value of `dev.containers.lockfile`, `undefined` when unset. */
    lockfile: unknown;
    /** The effective value of `dev.containers.defaultExtensions` (its deprecated twin counts when it is unset). */
    defaultExtensions: unknown;
    /** The user's values of the machine settings the personalization follows, `undefined` when unset. */
    personalization: LocalPersonalizationSettings;
  };
  /** What the second check needs besides the engine and the program. */
  preflight: Omit<PreflightDependencies, 'engineFor' | 'dockerPath'>;
  editorEnvironment: Readonly<Record<string, string | undefined>>;
  /**
   * The relay kinds a connect sets up for a container whose configuration names `containerEnv`: the harness's own when
   * it's on, and the personalizations that apply.
   */
  relayKinds(
    containerEnv: ContainerEnvironment,
    cancellation: AbortSignal,
  ): readonly RelayKind[] | Promise<readonly RelayKind[]>;
  /**
   * The `--mount` values of the display sockets a container this connect creates gets: the host's Wayland socket, when
   * there is one, the setting allows it, and the engine `engineLocal` says is the machine's own can bind its path.
   */
  displayMounts(engineLocal: boolean): readonly string[];
  /** The relay kind of Git credential requests, answered by this machine's Git (`relays/credential-relay.ts`). */
  credentialRelayKind(): RelayKind;
  /** The relay kind of the SSH agent and where this machine's agent is, which is undefined with none (`relays/agent-relay.ts`). */
  agentRelay(): {kind: RelayKind; hostAgentPath: string | undefined};
  /** The host's `~/.ssh/known_hosts`, or `undefined` when there is none or it can't be read. */
  hostKnownHosts(): Promise<Buffer | undefined>;
  /** A fresh random name part, for a file of one connection. */
  randomName(): string;
  /** A fresh random UUID in lower-case hex, version 4, for the value of one connection's Docker credential helper. */
  randomUuid(): string;
  /** The text of this machine's Docker configuration file, or `undefined` when there is none or it can't be read. */
  hostDockerConfiguration(): Promise<string | undefined>;
  /** The `gpg` kind, whose container socket is at `socketPath`; it reaches the agent of `sshGnupg`'s host when given, else this machine's. */
  gpgRelayKind(socketPath: string, sshGnupg?: SshGnupg): RelayKind;
  /** The `keyboxd` kind, whose container socket is at `socketPath`; it reaches the keyboxd of `sshGnupg`'s host when given, else this machine's. */
  keyboxdRelayKind(socketPath: string, sshGnupg?: SshGnupg): RelayKind;
  /** The files of this machine's GnuPG keyring that exist: none when it has no home folder or no `gpgconf`. */
  hostKeyring(cancellation: AbortSignal): Promise<HostGnupg>;
  /** Starts this machine's `gpg-agent` when it has a GnuPG home folder; it never rejects. */
  launchGpgAgent(cancellation: AbortSignal): Promise<GpgAgentLaunch>;
  /** The host's public keys as armored text, for a container whose keyboxd takes them by import; none when there are none. */
  hostKeys(cancellation: AbortSignal): Promise<string | undefined>;
  /** This machine's Git configuration files and Git, which the personalization copies from. */
  hostGitConfig(): HostGitConfig;
  /** Starts a connection's relay host (`relays/relay-host.ts`). */
  startRelayHost(request: RelayHostRequest): Promise<RelayHostStart>;
  /** The server's steps over the channel, which the lib-server composition provides. */
  runServer(
    request: ServerRequest,
    settings: {
      serverDownloadBaseUrl: OverrideValue | undefined;
      serverDownloadFolder: unknown;
      serverDownloadRedirectHosts: unknown;
    },
  ): Promise<ServerResult>;
  /** The relay into the container, which the host's loopback listener provides. */
  openRelay(
    request: RelayRequest,
  ): Promise<OpenRelay | {kind: 'failed'; failure: Failed}>;
  /** What shows the lifecycle commands' terminal and progress. */
  lifecyclePresenter: LifecyclePresenter;
  /** Where a rebuild command left its intent, in a file of the extension's own storage. */
  intents: RebuildHandoffs;
  /** The extension's own store, where the failure dialog left the retry of a paused container. */
  pausedRetries: IntentMemento;
  /** The extension's own store, where the containers whose folder the user trusts are recorded. */
  trustedContainers: IntentMemento;
  /** The editor's workspace trust, which the connect asks before anything runs for the folder. */
  trust: TrustPort;
  trustNeeds: Omit<TrustNeeds, 'commandTitle'>;
  /** Shows the modal that says the folder is not trusted, with `detail` under it and one OK button; settles when it closes. */
  showDeclined(message: string, detail: string): Promise<void>;
  /** Opens `hostPath` as a local folder in this window. */
  reopenLocally(hostPath: string): Promise<void>;
  /** Starts the log of a new connect attempt, as the phase begins. */
  beginAttempt(): void;
  /** What tells the shutdown helper about this window's connection. */
  shutdown: ShutdownMessenger;
  /** A fresh id for each connection of the window to a container. */
  newConnectionId(): string;
  clock: () => number;
  logger: Logger;
  revealLog(): void;
}

/** A set of listeners that each hear what is told, as the arguments the listeners take. */
function subscribers<Arguments extends unknown[]>(): {
  subscribe(listener: (...told: Arguments) => void): () => void;
  tell(...told: Arguments): void;
} {
  const listeners = new Set<(...told: Arguments) => void>();
  return {
    subscribe: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell: (...told) => {
      for (const listener of [...listeners]) {
        try {
          listener(...told);
        } catch {
          // A listener's fault is its own; the others and the connect go on.
        }
      }
    },
  };
}

/** `path` without the slashes at its end, except a path that is only slashes, which stays the root `/`. */
function withoutTrailingSlashes(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * The local path of `path` when it is `root` or under it, `root` standing for `hostPath`; nothing otherwise. A slash at
 * the end of either does not matter: a `workspaceFolder` may be written `/srv/app/`.
 */
function mappedPath(
  root: string,
  hostPath: string,
  path: string,
): string | undefined {
  const base = withoutTrailingSlashes(root);
  const inside = withoutTrailingSlashes(path);
  if (inside === base) {
    return hostPath;
  }
  return inside.startsWith(base === '/' ? '/' : `${base}/`)
    ? hostPath + inside.slice(base === '/' ? 0 : base.length)
    : undefined;
}

/**
 * The program a read before the trust answer is given: a path in a folder of the extension's own that nothing creates,
 * so that no program is ever there to run, and the CLI's preload answers its spawns. A fixed path at a drive's root
 * would let another user plant a program where the preload does not reach.
 */
export function noEngineProgramOf(storageFolder: string): string {
  return join(storageFolder, 'no-engine', 'absent');
}

/** The settings, the program, the engine and the CLI of one folder. */
interface Tools {
  settings: ReturnType<ContainerConnectorDependencies['settings']>;
  /** The file that the engine and the CLI run: the setting's value, a relative one resolved against the folder. */
  dockerPath: string;
  configFile: string;
  engine: EngineHost;
  /** The `sh` of the host the engine runs on. */
  shell: EngineHost;
  /** Where the engine runs. */
  engineHost: HeldConnection['engineHost'];
  bridge: CliBridge;
  /** The paths the CLI is given in a distro, and the folder its label names; none on the local host. */
  distroPaths?: DistroPaths | undefined;
}

/** The host a command's engine and CLI run on: the local one, or a registered distro's. */
type ChosenHost =
  | {kind: 'local'}
  | {
      kind: 'distro';
      engine: EngineHost;
      shell: EngineHost;
      cliFor(
        environment: Readonly<Record<string, string | undefined>>,
      ): CliBridge;
      paths: DistroPaths;
      /** The engine variables that cross into the distro. */
      environment: EngineEnvironment;
    };

/** Why a command got no tools: its distro was refused before anything ran, or the command was cancelled meanwhile. */
type ToolsWithheld =
  | {
      withheld: 'refused';
      refusal: Extract<ResolvedEngineHost, {kind: 'refused'}>;
    }
  | {withheld: 'cancelled'}
  /** A path of the command could not be given as a path in its distro. */
  | {withheld: 'unmapped'; detail: string};

/** What the last part of a connect needs once there is a channel into the target, whatever kind of target it is. */
interface ChannelTargetBase {
  /** The authority's payload the connection is made for. */
  payload: string;
  /** The target's channel, running as the user the window works as. */
  channel: HostChannel;
  /** The channel as root, for the shared folders of a mounted volume; used only where `volumeMounted` is true. */
  rootChannel: HostChannel;
  remoteUser: string;
  /** Whether this connect created the target, which is when a preview platform is told in the log. */
  created: boolean;
  /** The extensions the server installs when it starts. */
  defaultExtensions: readonly string[];
  /** Whether the preview platform is told in the log whether or not this connect created the target. */
  previewNoteAlways?: boolean;
  /** Whether the extensions apply only when the remote user has no server data in the target yet. */
  extensionsOncePerUser?: boolean;
  /** The merged configuration that the probe, `remoteEnv`, the dev port and the ports read; none for a target with none. */
  merged: Record<string, unknown> | undefined;
  settings: ReturnType<ContainerConnectorDependencies['settings']>;
  /** Whether the window is trusted by the connection itself. */
  trusted: boolean;
  /** The engine the window is pinned to, whose name the label shows. */
  pinned: PinnedEngine;
  /** The name the window's label shows. */
  name: string | undefined;
  /** Whether the window explores a volume, which its label says instead of a configuration's name. */
  explored: boolean;
  /** Whether the target is one the window attached to, whose credential helper location is always `global`. */
  attached?: boolean;
  /** Whether the host user owns a bind source, for a window on a folder of the host; none for a target with no host folder. */
  workspaceOwner?: SafeDirectoryPorts['ownerOf'];
  /** Where phase E runs the connection's relay host, as the remote user; none for a target `docker exec` can't reach. */
  relayHost?: {
    engine: EngineHost;
    containerId: string;
    /** What the window's own `devcontainer.json` sets in the container's environment. */
    containerEnv: ContainerEnvironment;
    /** Where the container carries the host's Wayland socket, when it does. */
    waylandTarget?: string;
  };
  /**
   * Runs once the server's files are in place, phase E has run and before the server starts: the blocking commands, with
   * the relay variables; a failure ends the connect.
   */
  beforeStart: (
    relays: Readonly<Record<string, string>>,
  ) => Promise<Failed | undefined>;
  /** Opens the relay of the server's port; `onConnectionClosed` is told each time a relayed connection ends and `onConnectionOpened` each time one reaches the container, with its number. */
  openRelay: (
    server: StartedContainerServer,
    onConnectionClosed: () => void,
    onConnectionOpened: (ordinal: number) => void,
  ) => ReturnType<ContainerConnectorDependencies['openRelay']>;
  /** Reads the state of the target. */
  inspect: (cancellation: AbortSignal) => Promise<Inspected>;
  /** The forwards the window declares, once the relay is open. */
  tunnels: () => Promise<Connected['environmentTunnels']>;
  /** What the connection the window holds keeps of the target. */
  target: Pick<
    Held,
    | 'hostPath'
    | 'remoteWorkspaceFolder'
    | 'containerId'
    | 'engine'
    | 'shell'
    | 'dockerPath'
    | 'engineHost'
    | 'configFile'
    | 'created'
    | 'serviceDockerfile'
    | 'podWindow'
  >;
  /**
   * Runs once the connection is held: the background lifecycle commands, with the relay variables and the
   * personalization that goes between `postCreateCommand` and `postStartCommand`.
   */
  afterConnect: (
    relays: Readonly<Record<string, string>>,
    personalize: () => Promise<void>,
    dotfiles: DotfilesOptions | undefined,
  ) => void;
}

/**
 * A target that mounts the `vscode` volume names the channel of the owner of a tree moved aside on it, the `uid:gid`
 * of its files; a target that does not mount the volume has none.
 */
type ChannelTarget = ChannelTargetBase &
  (
    | {
        /** The channel as another user of the target, a `uid:gid`, for the owner of a tree moved aside. */
        channelAs: (user: string) => HostChannel;
        volumeMounted: true;
      }
    | {channelAs?: undefined; volumeMounted: false}
  );

/** The connection the window holds. */
interface Held {
  /** The authority's payload the connection was made for. */
  payload: string;
  /** The local folder the container shows. */
  hostPath: string;
  /** The folder the container shows it at, from the CLI's result (ADR-0009). */
  remoteWorkspaceFolder: string;
  containerId: string;
  startedAt: string;
  engine: EngineHost;
  shell: EngineHost;
  dockerPath: string;
  engineHost: HeldConnection['engineHost'];
  remoteUser: string;
  /** Reads the state of the target the connection holds: a container's, or a pod's. */
  inspect: (cancellation: AbortSignal) => Promise<Inspected>;
  /** The local path of the configuration file the connection was made for. */
  configFile: string;
  /** Whether the connect that made the connection created the container. */
  created: boolean;
  serviceDockerfile: string | undefined;
  /** Whether the connection holds a Kubernetes pod's container. */
  podWindow?: true;
  channel: HostChannel;
  server: StartedContainerServer;
  relay: OpenRelay;
  identity: WindowIdentity;
  connected: Connected;
  /** Ends when the connection is given back: what runs for the connection, the extensions cache's background step, stops then. */
  lifetime: AbortController;
  /** The ports the merged configuration declared when the connection was made; a reconnect keeps them. */
  ports: DeclaredPorts;
}

/** The state of a container, or why it is not known. */
type Inspected = ContainerState | 'unreachable';

/** The state of the container from `docker inspect`. */
async function inspectedState(
  engine: EngineHost,
  containerId: string,
  cancellation: AbortSignal,
): Promise<Inspected> {
  const outcome = await engine.run(
    [
      'inspect',
      '--type',
      'container',
      '--format',
      '{{json .State}}',
      containerId,
    ],
    {kind: 'none'},
    {cancellation},
  );
  if (outcome.kind !== 'ran') {
    return 'unreachable';
  }
  if (outcome.status !== 0) {
    return outcome.stderr.includes('No such') ? 'missing' : 'unreachable';
  }
  try {
    const state = JSON.parse(outcome.stdout) as {
      Status?: unknown;
      StartedAt?: unknown;
    };
    return typeof state.Status === 'string' &&
      typeof state.StartedAt === 'string'
      ? {status: state.Status, startedAt: state.StartedAt}
      : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/** The ports the container publishes, as `docker inspect` holds them; none when they can't be read. */
async function publishedPortsOf(
  engine: EngineHost,
  containerId: string,
  cancellation: AbortSignal,
): Promise<unknown> {
  const outcome = await engine.run(
    [
      'inspect',
      '--type',
      'container',
      '--format',
      '{{json .NetworkSettings.Ports}}',
      containerId,
    ],
    {kind: 'none'},
    {cancellation},
  );
  if (outcome.kind !== 'ran' || outcome.status !== 0) {
    return undefined;
  }
  try {
    return JSON.parse(outcome.stdout) as unknown;
  } catch {
    return undefined;
  }
}

/** The text of a container identifier the log shows. */
function shortId(containerId: string): string {
  return containerId.slice(0, IDENTIFIER_LENGTH);
}

/** Whether a signal has aborted; read again after each wait, since it can change while one waits. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** How long the environment probe may run. */
const PROBE_TIMEOUT_MS = 10_000;

/** Logs why the probe was dropped. */
function logDroppedProbe(logger: Logger, reason: string): void {
  logger.info(`the environment probe was dropped: ${reason}`);
}

/** The environment the remote user's shell exports, or undefined after a log line saying why the probe was dropped. */
async function probedEnvironment(
  channel: HostChannel,
  mode: Exclude<ProbeMode, 'none'>,
  cancellation: AbortSignal,
  logger: Logger,
  clock: () => number,
): Promise<Readonly<Record<string, string>> | undefined> {
  const started = clock();
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: probeScriptOf(mode),
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text: ''},
      cancellation: AbortSignal.any([
        cancellation,
        AbortSignal.timeout(PROBE_TIMEOUT_MS),
      ]),
    },
    line => {
      lines.push(line);
    },
  );
  if (outcome.kind === 'failed') {
    logDroppedProbe(logger, outcome.failure.kind);
    return undefined;
  }
  if (outcome.status !== 0) {
    logDroppedProbe(logger, `exit status ${String(outcome.status)}`);
    return undefined;
  }
  const environment = probedEnvironmentOf(lines.join('\n'));
  if (environment === undefined) {
    logDroppedProbe(logger, 'no end marker');
    return undefined;
  }
  logger.info(
    `the environment probe (${mode}) took ${String(clock() - started)} ms and gave ${String(Object.keys(environment).length)} variables`,
  );
  return environment;
}

/** The log line for one answer to a reconnecting window: what was found of the container and the server, and the outcome. */
function reconnectionLine(
  connection: Pick<Held, 'containerId' | 'startedAt'>,
  state: ContainerState,
  alive: boolean | undefined,
  outcome: ReconnectionOutcome,
): string {
  const status = state === 'missing' ? 'missing' : state.status;
  const start =
    state === 'missing'
      ? 'no start'
      : state.startedAt === connection.startedAt
        ? 'same start'
        : 'another start';
  const server = alive === undefined ? 'not checked' : alive ? 'alive' : 'down';
  return `reconnection: container ${shortId(connection.containerId)} is ${status}, ${start}, server ${server}: ${outcome}`;
}

/** The connector of Dev Containers. */
export function containerConnectorOf(
  dependencies: ContainerConnectorDependencies,
): ContainerConnector {
  const {logger} = dependencies;
  const phases = subscribers<[ConnectPhase]>();
  const lost = subscribers<[]>();
  const closed = subscribers<[]>();
  const heldChanges = subscribers<[]>();
  let running: AbortController | undefined;
  let lifecycle: ContainerLifecycle | undefined;
  let held: Held | undefined;
  let failedContainer: FailedContainer | undefined;
  /** The container the latest attach found, running or not. */
  let attachedFound: ListedContainer | undefined;
  /** The engine the latest attach found its container with. */
  let attachedEngine: EngineHost | undefined;
  /**
   * The identity the latest attempt read from its configuration, kept once the attempt's container was ready; nothing
   * while the container isn't, and nothing once the next attempt begins.
   */
  let attemptIdentity: WindowIdentity | undefined;
  let volumeFacts: VolumeFacts | undefined;
  /** The SSH host the latest connect's engine runs on; nothing for a connect with no outer hop. */
  let routeAlias: string | undefined;
  /** Reads the Docker configuration of the SSH host the window's latest connect went through; nothing without one. */
  let routeDockerConfiguration:
    ((cancellation: AbortSignal) => Promise<string | undefined>) | undefined;
  /** The same host, whose shutdown helper holds this window's leases for a connect over its engine. */
  let routeHost: SshHost | undefined;
  /** The id the shutdown helper knows this window's connection by; nothing before the connect passed the trust gate. */
  let shutdownConnection: string | undefined;
  /** Whether this window's latest connect failed, so that the next one, a Retry, ends that connection first. */
  let lastConnectFailed = false;
  /** The hand-over this window made before reloading into a container, by its identity, until it reloads or takes it back. */
  let handedOver: {identity: string; connectionId: string} | undefined;
  /** The helper's answer to this window's register, which comes once any stop of its container already running ended. */
  let shutdownRegistered: Promise<void> = Promise.resolve();
  let checking = false;
  /** The reconnection attempts of core that this connector, one per window session, has answered (S286). */
  let reconnectionAttempts = 0;
  /** Each payload's configuration as read without a container, read once per payload for the canonical requests and the connect's check (windows contracts §3.2). */
  const reads = new Map<
    string,
    Promise<ConfigurationResult | CliFailure | undefined>
  >();

  /** Gives back the connection the window holds, and stops hearing its relay. */
  function releaseHeld(): void {
    const current = held;
    held = undefined;
    if (current !== undefined) {
      current.lifetime.abort();
      current.relay.close();
      heldChanges.tell();
    }
  }

  /** Tells whether the transport of `connection` is still good, after one of its relayed connections ended. */
  async function checkAfterClose(connection: Held): Promise<void> {
    if (checking) {
      return;
    }
    checking = true;
    try {
      const state = await connection.inspect(new AbortController().signal);
      if (held !== connection || state === 'unreachable') {
        return;
      }
      const outcome = reconnectionOutcomeOf(connection, state, true);
      if (outcome === 'transportLost') {
        lost.tell();
      } else if (outcome === 'containerGone') {
        closed.tell();
      }
    } finally {
      checking = false;
    }
  }

  /** What a resolve answers when the window holds a connection and core reconnects. */
  async function reconnect(
    connection: Held,
    cancellation: AbortSignal,
  ): Promise<Connected | Failed> {
    const state = await connection.inspect(cancellation);
    if (state === 'unreachable') {
      logger.info(
        `reconnection: container ${shortId(connection.containerId)} is unreachable, no start, server not checked: transportLost`,
      );
      return transportLost();
    }
    const alive =
      state !== 'missing' &&
      state.status === 'running' &&
      state.startedAt === connection.startedAt
        ? await serverAlive(connection, cancellation)
        : undefined;
    const outcome = reconnectionOutcomeOf(connection, state, alive);
    logger.info(reconnectionLine(connection, state, alive, outcome));
    if (outcome === 'held') {
      return connection.connected;
    }
    return outcome === 'containerGone' ? containerGone() : transportLost();
  }

  /** Whether the held server's process runs, asked over the held channel. */
  async function serverAlive(
    connection: Held,
    cancellation: AbortSignal,
  ): Promise<boolean> {
    const outcome = await connection.channel.runScript(
      {
        script: `kill -0 ${String(connection.server.processId)}`,
        interpreter: 'posixShell',
        environment: {},
        input: {kind: 'text', text: ''},
        cancellation,
      },
      () => undefined,
    );
    return outcome.kind === 'exited' && outcome.status === 0;
  }

  /**
   * Writes a CLI event to the log: Docker's and BuildKit's own output (`raw`) as info lines, one per line of its text
   * and without control sequences or empty lines; a text by its level (info, warning, error, else debug), also without control sequences; progress as debug.
   */
  function logCliEvent(event: CliEvent): void {
    if (event.kind === 'progress') {
      logger.debug(`${event.name}: ${event.status}`);
      return;
    }
    const text = withoutControlSequences(event.text).trimEnd();
    if (event.type === 'raw') {
      for (const line of text.split(/\r?\n|\r/u)) {
        if (line.trim() !== '') {
          logger.info(line);
        }
      }
    } else if (event.level >= CLI_ERROR_LEVEL) {
      logger.error(text);
    } else if (event.level >= CLI_WARNING_LEVEL) {
      logger.warn(text);
    } else if (event.level >= CLI_INFO_LEVEL && event.type === 'text') {
      logger.info(text);
    } else {
      logger.debug(text);
    }
  }

  /** The failure a container outcome that is not ready ends the connect with. */
  function failureOf(
    outcome: Exclude<ContainerOutcome, {kind: 'ready'}>,
    requestedFeatures: readonly string[],
  ): Failed {
    if (outcome.kind === 'cancelled') {
      return cancelled();
    }
    if (outcome.kind === 'unusable') {
      failedContainer = {
        containerId: outcome.containerId,
        paused: outcome.status === 'paused',
      };
      return containerUnusable(outcome.status);
    }
    if (outcome.kind === 'reservedMount') {
      return vscodeMountReserved(outcome.property, outcome.target);
    }
    if (outcome.foundContainerId !== undefined) {
      failedContainer = {
        containerId: outcome.foundContainerId,
        paused: false,
      };
    }
    if (outcome.kind === 'disallowedFeature') {
      return disallowedFeature(
        outcome.featureId,
        outcome.stoppedContainer,
        outcome.learnMoreUrl,
      );
    }
    if (outcome.kind === 'buildFailed' && outcome.obsoleteDebian === true) {
      return obsoleteDebian();
    }
    const unresolved =
      outcome.kind === 'setupFailed'
        ? featureFailureOf(requestedFeatures, outcome.message)
        : undefined;
    if (unresolved !== undefined) {
      return featureResolutionFailed(unresolved);
    }
    return containerSetupFailed(
      outcome.kind === 'setupFailed' ? outcome.refusal : undefined,
    );
  }

  /**
   * The folder and configuration file a connect prepares the container of: in a distro, the pair the container's labels
   * name, and the folder as the CLI there reads it.
   */
  function preparedPathsOf(
    folder: DevContainerFolder,
    tools: Pick<Tools, 'configFile' | 'distroPaths'>,
  ): Pick<ContainerRequest, 'folder' | 'configFile' | 'distroFolder'> {
    const {distroPaths} = tools;
    return distroPaths === undefined
      ? {folder: folder.hostPath, configFile: tools.configFile}
      : {
          folder: distroPaths.labelFolder,
          configFile: distroPaths.configFile,
          distroFolder: distroPaths.workspaceFolder,
        };
  }

  /** What the CLI is told to read the configuration of the container's folder. */
  function cliTargetOf(
    folder: DevContainerFolder,
    tools: Pick<
      Tools,
      'configFile' | 'dockerPath' | 'settings' | 'distroPaths'
    >,
  ): CliTarget {
    const {distroPaths} = tools;
    return {
      workspaceFolder: distroPaths?.workspaceFolder ?? folder.hostPath,
      configFile: distroPaths?.configFile ?? tools.configFile,
      dockerPath: tools.dockerPath,
      idLabels:
        distroPaths === undefined
          ? idLabels(folder.hostPath, tools.configFile)
          : idLabels(distroPaths.labelFolder, distroPaths.configFile),
      mountWorkspaceGitRoot: true,
      mountGitWorktreeCommonDir: mountGitWorktreeCommonDirOf(
        tools.settings.mountGitWorktreeCommonDir,
      ),
      features: featureSettingsOf(
        tools.settings.defaultFeatures,
        tools.settings.lockfile,
      ),
      mounts: [],
      logLevel: 'info',
    };
  }

  /** The extensions a new container's server installs, logged; the ones of the configuration, then the setting's. */
  function newContainerExtensions(
    mergedConfiguration: Record<string, unknown> | undefined,
    settings: ReturnType<ContainerConnectorDependencies['settings']>,
  ): string[] {
    const list = effectiveExtensions([
      ...configurationEntries(mergedConfiguration),
      ...settingEntries(settings.defaultExtensions),
    ]);
    logger.info(
      list.length === 0
        ? 'no extensions to install'
        : `extensions to install in the new container: ${list.join(', ')}`,
    );
    return list;
  }

  /**
   * Takes the rebuild intent and then runs the resolve-time check of the engine. The intent is taken first, so a check
   * that fails has dropped it and a Retry after it reconnects without a rebuild. An engine in a distro runs the
   * distro's program, which is not looked up on this machine.
   */
  async function takenBeforeCheck(
    input: ConnectInput,
    engine: EngineHost,
    settings: Tools['settings'],
    base: string | undefined,
    inDistro: boolean,
    cancellation: AbortSignal,
  ): Promise<{
    rebuild: {buildNoCache: boolean} | undefined;
    failure: Failed | undefined;
  }> {
    const rebuild = takenRebuild(input);
    phases.tell({name: 'initializing'});
    const checked = await secondCheck(
      {
        ...dependencies.preflight,
        platform: inDistro ? 'linux' : dependencies.preflight.platform,
        engineFor: () => engine,
        dockerPath: () => settings.dockerPath,
      },
      base,
      cancellation,
    );
    return {
      rebuild,
      failure:
        checked.kind === 'failed'
          ? engineCheckFailed(checked.detail)
          : undefined,
    };
  }

  /** The rebuild the window asked for before its reload, taken once on the first attempt of a connect. */
  function takenRebuild(
    input: ConnectInput,
  ): {buildNoCache: boolean} | undefined {
    if (input.attempt !== 1 || input.isReconnection) {
      return undefined;
    }
    try {
      const intent = takeRebuildIntent(
        dependencies.intents,
        input.rawHostString,
      );
      if (intent !== undefined) {
        logger.info(
          `the window asked for a rebuild (no cache: ${String(intent.buildNoCache)})`,
        );
      }
      return intent;
    } catch (error) {
      logger.warn(`the rebuild intent could not be read: ${reasonOf(error)}`);
      return undefined;
    }
  }

  /** Takes the retry the failure dialog left for the paused container `containerId`; a store that fails is no retry. */
  async function takenPausedRetry(containerId: string): Promise<boolean> {
    try {
      const retried = await takePausedRetry(
        dependencies.pausedRetries,
        containerId,
        dependencies.clock(),
      );
      if (retried) {
        logger.info(
          `the window asked to retry the paused container ${shortId(containerId)}`,
        );
      }
      return retried;
    } catch (error) {
      logger.warn(`the paused retry could not be read: ${reasonOf(error)}`);
      return false;
    }
  }

  /** Waits for `sent`, the helper's answer to a request, no longer than a request may take. */
  async function withinRequest(sent: Promise<void>): Promise<void> {
    let cancelWaiting!: () => void;
    const bound = new Promise<void>(resolve => {
      cancelWaiting = dependencies.preflight.setTimer(
        REQUEST_MILLISECONDS,
        resolve,
      );
    });
    await Promise.race([sent, bound]);
    cancelWaiting();
  }

  /** Takes back the hand-over this window made, if it made one. */
  async function releaseHandOver(): Promise<void> {
    const held = handedOver;
    handedOver = undefined;
    if (held !== undefined) {
      await withinRequest(
        shutdownOf().send({
          type: 'leave',
          connectionId: held.connectionId,
        }),
      );
    }
  }

  /** Tells the shutdown helper that this window's connection ends, if it has one registered, and forgets it. */
  async function leaveShutdown(): Promise<void> {
    const connectionId = shutdownConnection;
    shutdownConnection = undefined;
    if (connectionId !== undefined) {
      await shutdownOf().send({type: 'leave', connectionId});
    }
  }

  /**
   * Tells the shutdown helper that this window's connect failed: the connection no longer counts, and keeps what its
   * end owes until the window ends, since a failure is not an ending.
   */
  async function failShutdown(): Promise<void> {
    lastConnectFailed = true;
    const connectionId = shutdownConnection;
    if (connectionId !== undefined) {
      await shutdownOf().send({type: 'failed', connectionId});
    }
  }

  /** The engine of `tools`, as the shutdown helper must reach it: the program and the variables that pick the engine. */
  function engineCoordinatesOf(
    folder: DevContainerFolder,
    tools: Pick<Tools, 'dockerPath'>,
  ): EngineCoordinates {
    return {
      dockerPath: tools.dockerPath,
      environment: environmentOfPinned(folder),
    };
  }

  /**
   * Tells the shutdown helper about this window's connection, once: a reconnection or a retry is the same connection.
   * It runs after the trust gate, so the helper never runs a folder's program for a folder that was not trusted. It
   * does not wait for the helper.
   */
  function registerWithShutdown(
    folder: DevContainerFolder,
    tools: Pick<Tools, 'configFile' | 'dockerPath'>,
  ): string {
    return registerConnection(
      {hostPath: folder.hostPath, configFile: tools.configFile},
      engineCoordinatesOf(folder, tools),
    );
  }

  /** The shutdown helper that holds this window's connections: the SSH host's for a connect over its engine, else this machine's. */
  function shutdownOf(): ShutdownMessenger {
    return routeHost?.shutdown ?? dependencies.shutdown;
  }

  /** The part of the window's identity that names the SSH host, when the latest connect went through one. */
  function routedHost(): {sshHost?: string} {
    return routeAlias === undefined ? {} : {sshHost: routeAlias};
  }

  /** Tells the shutdown helper about this window's connection to the container of `identity`, once. */
  function registerConnection(
    identity: ContainerIdentity,
    engine: EngineCoordinates,
    owning = true,
  ): string {
    if (shutdownConnection !== undefined) {
      return shutdownConnection;
    }
    const connectionId = dependencies.newConnectionId();
    shutdownConnection = connectionId;
    shutdownRegistered = shutdownOf().send({
      type: 'register',
      connectionId,
      identity,
      engine,
      ...(owning ? {} : {owning: false as const}),
    });
    return connectionId;
  }

  /**
   * Waits for the helper's answer to this window's register before the container is looked up, so a container whose
   * stop was already running is found stopped and started again, not reused while it goes down. A helper that does not
   * answer within the time the acquire may take (a draining helper's close, a fresh start) and the stop's own time and a
   * little more holds the connect no longer.
   */
  async function afterShutdownRegister(): Promise<void> {
    let cancelWaiting!: () => void;
    const bound = new Promise<'bound'>(resolve => {
      cancelWaiting = dependencies.preflight.setTimer(
        REGISTER_WAIT_MILLISECONDS,
        () => {
          resolve('bound');
        },
      );
    });
    const askedAt = dependencies.preflight.clock();
    const ended = await Promise.race([
      shutdownRegistered.then(() => 'answered' as const),
      bound,
    ]);
    cancelWaiting();
    const waited = dependencies.preflight.clock() - askedAt;
    if (ended === 'answered' && waited >= SLOW_REGISTER_MILLISECONDS) {
      logger.info(
        `the shutdown helper answered the register after ${(waited / 1000).toFixed(1)} s`,
      );
    }
    if (ended === 'bound') {
      logger.info(
        'the shutdown helper did not answer the register in time; the container is looked up without its answer',
      );
    }
  }

  /**
   * Tells the shutdown helper which container the connection holds and what its end owes it: the value recorded on the
   * container, or the file's when it has no metadata label. It does not wait for the helper.
   */
  async function tellShutdownContainer(
    connectionId: string,
    containerId: string,
    fileValue: unknown,
    engine: EngineHost,
    cancellation: AbortSignal,
  ): Promise<void> {
    const outcome = await engine.run(
      metadataArguments(containerId),
      {kind: 'none'},
      {cancellation},
    );
    const recorded =
      outcome.kind === 'ran' && outcome.status === 0
        ? recordedMetadataOf(outcome.stdout)
        : undefined;
    void shutdownOf().send({
      type: 'container',
      connectionId,
      containerId,
      action: effectiveAction(recorded, fileValue),
    });
  }

  /** What the shutdown helper is told of `folder`: its settings, the Docker program it runs (a distro's own, found by its shell) and the configuration file. */
  function shutdownToolsOf(
    folder: DevContainerFolder,
    inDistro = false,
  ): Pick<Tools, 'settings' | 'dockerPath' | 'configFile'> {
    const settings = dependencies.settings();
    const executable = executableOf(
      settings.dockerPath,
      folder.hostPath,
      inDistro ? 'linux' : dependencies.clientPlatform,
      undefined,
      dependencies.programSearch,
    );
    return {
      settings,
      dockerPath: fileOf(executable),
      configFile: folder.configFile.fsPath ?? folder.configFile.path,
    };
  }

  /**
   * The host of `folder`'s engine and CLI for this command: the local one unless the WSL settings or the window choose
   * a distro, whose name WSL's list is asked for once, before anything runs in it.
   */
  async function hostOf(
    folder: DevContainerFolder,
    cancellation: AbortSignal,
  ): Promise<ChosenHost | ToolsWithheld> {
    const {wslHosts} = dependencies;
    if (wslHosts === undefined) {
      return {kind: 'local'};
    }
    const resolved = await resolvedHostOf(
      engineHostOf(
        originWindowOf(folder.configFile),
        folder.hostPath,
        wslHosts.settings(),
        dependencies.clientPlatform,
      ),
      wslHosts.runner,
      cancellation,
    );
    if (isAborted(cancellation)) {
      return {withheld: 'cancelled'};
    }
    if (resolved.kind === 'refused') {
      return {withheld: 'refused', refusal: resolved};
    }
    if (resolved.kind === 'local') {
      return {kind: 'local'};
    }
    const paths = await distroPathsOf(
      folder,
      resolved.choice,
      resolved.distro,
      wslHosts.mapper,
      cancellation,
    );
    if ('detail' in paths) {
      return {withheld: 'unmapped', detail: paths.detail};
    }
    return {
      kind: 'distro',
      engine: resolved.engine,
      shell: wslEngineHost(wslHosts.runner, resolved.distro, 'sh'),
      cliFor: environment => wslHosts.cliFor(resolved.distro, environment),
      paths,
      environment: wslHosts.engineSettings(),
    };
  }

  /** The tools of a connect on the SSH host: its engine and CLI, with the folder's paths as the host has them. */
  function sshToolsOf(folder: DevContainerFolder, route: SshHost): Tools {
    const {settings, dockerPath, configFile} = shutdownToolsOf(folder);
    const environment = dependencies.sshHosts?.engineSettings() ?? {};
    return {
      settings,
      dockerPath,
      configFile,
      engine: withEnvironment(route.engineFor(dockerPath), () => environment),
      shell: route.engineFor('sh'),
      engineHost: 'ssh',
      bridge: route.cliFor(environment),
    };
  }

  /**
   * The SSH host of a connect that was handed the exec server of an outer hop, whose name `outer` gives when the
   * window's folder has it, made from that exec server, or the failure to give: no exec server, or a host that could
   * not be made.
   */
  async function sshRouteOf(
    input: ConnectInput,
    outer: DecodedTarget | undefined,
  ): Promise<{route: SshHost} | {failed: Failed}> {
    const {sshHosts} = dependencies;
    if (
      sshHosts === undefined ||
      (outer !== undefined && !('kind' in outer.target))
    ) {
      return {failed: remoteEngine()};
    }
    if (input.execServer === undefined) {
      logger.info('the editor gave no exec server for the outer authority');
      return {failed: remoteEngine()};
    }
    const host = await sshHosts.hostOf(input.execServer as ExecServer, outer);
    if ('kind' in host) {
      logger.error(`the SSH host's tools could not be made: ${host.detail}`);
      return {failed: containerSetupFailed()};
    }
    return {route: host};
  }

  /**
   * The settings, the program, the engine and the CLI a connect or a read of `folder` uses, made the same way for both:
   * the engine and the CLI both on the host chosen for this command.
   */
  async function toolsOf(
    folder: DevContainerFolder,
    cancellation: AbortSignal,
    route?: SshHost,
  ): Promise<Tools | ToolsWithheld> {
    if (route !== undefined) {
      return sshToolsOf(folder, route);
    }
    const host = await hostOf(folder, cancellation);
    if ('withheld' in host) {
      return host;
    }
    const {settings, dockerPath, configFile} = shutdownToolsOf(
      folder,
      host.kind === 'distro',
    );
    const environment = {
      ...dependencies.editorEnvironment,
      ...environmentOfPinned(folder),
    };
    const engine =
      host.kind === 'local'
        ? withEnvironment(dependencies.engineFor(dockerPath), () =>
            environmentOfPinned(folder),
          )
        : withEnvironment(host.engine, () => host.environment);
    // In a distro only the settings' engine variables cross; the rest of the CLI's environment is the distro's own.
    return host.kind === 'local'
      ? {
          settings,
          dockerPath,
          configFile,
          engine,
          shell: dependencies.engineFor('sh'),
          engineHost: 'local',
          bridge: dependencies.cliFor(environment),
        }
      : {
          settings,
          dockerPath,
          configFile,
          engine,
          shell: host.shell,
          engineHost: 'distro',
          bridge: host.cliFor(host.environment),
          distroPaths: host.paths,
        };
  }

  /** The log line for a command whose tools were withheld. */
  function logWithheld(
    folder: DevContainerFolder,
    withheld: ToolsWithheld,
  ): void {
    if (withheld.withheld === 'unmapped') {
      logger.error(
        `the folder ${folder.hostPath} has no path in its WSL distro: ${withheld.detail}`,
      );
      return;
    }
    if (withheld.withheld === 'cancelled') {
      logger.info(
        `the command for ${folder.hostPath} was cancelled while its distro was looked up`,
      );
      return;
    }
    const {refusal} = withheld;
    logger.error(
      `the WSL distro for ${folder.hostPath} was refused: ${
        refusal.reason === 'unknown'
          ? `no distro is named ${refusal.typed}`
          : refusal.reason === 'noDistro'
            ? 'WSL has no default distro'
            : refusal.detail
      }`,
    );
  }

  /**
   * The tools a read of the configuration uses. The CLI runs the Docker program it is given even for a read, and a
   * relative value of `dev.containers.dockerPath` is a file of the folder, which does not run before the window is
   * trusted: until then the read is given a program that does not exist and the CLI's preload answers its spawns with
   * nothing, so that the read consults no engine. Without a container id the CLI asks the engine only for the
   * container of the folder, so it reads the configuration as for a folder that has none. That read runs on this
   * machine, with its own paths, whichever host the command's engine is on.
   */
  function readToolsOf(tools: Tools, folder: DevContainerFolder): Tools {
    const unresolved = executableOf(
      tools.settings.dockerPath,
      undefined,
      dependencies.clientPlatform,
      undefined,
      dependencies.programSearch,
    );
    const relative =
      unresolved.kind === 'notFound' && unresolved.relative === true;
    return relative &&
      executableOf(
        tools.settings.dockerPath,
        engineBaseOf({
          folder: folder.hostPath,
          trusted: dependencies.trust.isTrusted(),
        }),
        dependencies.clientPlatform,
        undefined,
        dependencies.programSearch,
      ).kind === 'notFound'
      ? {
          ...tools,
          dockerPath: dependencies.noEngineProgram,
          distroPaths: undefined,
          bridge: dependencies.cliFor({
            ...dependencies.editorEnvironment,
            ...environmentOfPinned(folder),
            REMOTE_OSS_NO_ENGINE: dependencies.noEngineProgram,
          }),
        }
      : tools;
  }

  /**
   * The workspace folder of `payload`'s configuration, read without a container by the first that asks, a canonical
   * request or the connect's start. It runs no repository code. A failed read gives its failure and is dropped, so
   * the next request reads again.
   */
  function readOf(
    payload: string,
    folder: DevContainerFolder,
    tools?: Tools,
  ): Promise<ConfigurationResult | CliFailure | undefined> {
    const kept = reads.get(payload);
    if (kept !== undefined) {
      return kept;
    }
    const reading = (async () => {
      const cancellation = new AbortController().signal;
      const given = tools ?? (await toolsOf(folder, cancellation));
      if ('withheld' in given) {
        logWithheld(folder, given);
        return undefined;
      }
      const readTools = readToolsOf(given, folder);
      return readTools.bridge.readConfiguration(
        cliTargetOf(folder, readTools),
        undefined,
        () => undefined,
        cancellation,
      );
    })().then(result => {
      if (result?.kind !== 'configuration') {
        reads.delete(payload);
      }
      if (result !== undefined && result.kind !== 'configuration') {
        logger.warn(
          `the configuration of ${folder.hostPath} could not be read: ${cliFailureText(result)}`,
        );
      }
      return result;
    });
    reads.set(payload, reading);
    return reading;
  }

  /** What `work` gives, or nothing once the canonical request has waited its longest. */
  function withinCanonicalCap<Value>(
    work: Promise<Value>,
  ): Promise<Value | undefined> {
    return new Promise(resolve => {
      const stop = dependencies.preflight.setTimer(
        CANONICAL_READ_MILLISECONDS,
        () => {
          resolve(undefined);
        },
      );
      void work.then(value => {
        stop();
        resolve(value);
      });
    });
  }

  /** The read of `payload` or its failure, or nothing once the canonical request has waited its longest. */
  function readWithinCap(
    payload: string,
    folder: DevContainerFolder,
    tools?: Tools,
  ): Promise<ConfigurationResult | CliFailure | undefined> {
    return withinCanonicalCap(readOf(payload, folder, tools));
  }

  /**
   * The folder a decoded payload names: itself for a folder target, and for the legacy host path the target that a
   * fresh Reopen of the folder would carry (the first configuration, since a resolve shows no picker). Nothing when the
   * folder doesn't exist or has no configuration.
   */
  async function folderOf(
    target: DevContainerTarget,
  ): Promise<DevContainerFolder | undefined> {
    if (target.kind === 'folder') {
      return target;
    }
    if (!(await dependencies.pathExists(target.hostPath))) {
      logger.info(`the folder ${target.hostPath} doesn't exist`);
      return undefined;
    }
    const candidates = await dependencies.discoverConfigurations(
      target.hostPath,
    );
    const folder = folderTargetOf(target, candidates);
    if (folder === undefined) {
      logger.info(
        `the folder ${target.hostPath} has no dev container configuration`,
      );
    } else if (candidates.length > 1) {
      logger.info(
        `the stored folder's entry names no configuration; using ${folder.configFile.path}`,
      );
    }
    return folder;
  }

  /**
   * The local path of `path` when it is the `.git` of the main worktree of the worktree `hostPath`, or under it: the
   * only place the common dir's mount makes in the container. The main worktree's folder holds the mount point and is
   * not the host's; none for it, for any other path or for a folder that is no worktree.
   */
  async function worktreeMapped(
    hostPath: string,
    root: string,
    path: string,
  ): Promise<string | undefined> {
    const dotGit = await dependencies.readHostText(join(hostPath, '.git'));
    const main =
      dotGit === undefined ? undefined : mainWorktreeOf(dotGit, hostPath);
    const mount =
      main === undefined ? undefined : mainMountOf(hostPath, main, root);
    if (mount === undefined) {
      return undefined;
    }
    return mappedPath(
      `${mount.container}/.git`,
      join(mount.host, '.git'),
      path,
    );
  }

  /**
   * The local path of `path` in the window of `authority`, which core keys the window's trust on, or the URI of the
   * extension's own scheme for a path of a trusted container that has none.
   */
  async function canonicalPathOf(
    authority: string,
    path: string,
  ): Promise<string | ContainerCanonical | undefined> {
    const payload = windowPayloadOf(authority);
    if (payload === undefined) {
      return undefined;
    }
    const target = devContainerTargetOf(payload);
    if ('malformed' in target) {
      return undefined;
    }
    // A folder target is read at once: the timer of its read starts in this tick.
    const decoded = target.kind === 'folder' ? target : await folderOf(target);
    if (decoded === undefined) {
      return undefined;
    }
    const connection = held?.payload === payload ? held : undefined;
    const read =
      connection === undefined
        ? await readWithinCap(payload, decoded)
        : undefined;
    // A configuration that cannot be read leaves the window's own root folder to stand for the `workspaceFolder`: it maps
    // to the host path, and what the window shows under it to the folder's files. Nothing is guessed.
    const root =
      connection?.remoteWorkspaceFolder ??
      (read?.kind === 'configuration'
        ? read.workspaceFolder
        : dependencies.windowRoot());
    const rootLocal =
      root === undefined ? undefined : mappedPath(root, decoded.hostPath, path);
    const source =
      connection === undefined
        ? read?.kind === 'configuration'
          ? 'the configuration read'
          : "the window's root folder"
        : 'the connection';
    if (rootLocal !== undefined) {
      logger.debug(
        `the canonical path of ${path} is ${rootLocal} (from ${source})`,
      );
      return rootLocal;
    }
    const local =
      root !== undefined &&
      mountGitWorktreeCommonDirOf(
        shutdownToolsOf(decoded).settings.mountGitWorktreeCommonDir,
      )
        ? await worktreeMapped(decoded.hostPath, root, path)
        : undefined;
    if (local === undefined) {
      return trustedCanonicalOf(payload, decoded, path);
    }
    logger.debug(
      `the canonical path of ${path} is ${local} (from the mount of the main worktree's common dir)`,
    );
    return local;
  }

  /**
   * The canonical URI of the extension's own scheme for `path`, while the container recorded as trusted for `payload` is
   * still the engine's; nothing when none is recorded, when it is gone, or when the engine doesn't answer in time.
   */
  async function trustedCanonicalOf(
    payload: string,
    folder: DevContainerFolder,
    path: string,
  ): Promise<ContainerCanonical | undefined> {
    const containerId = trustedContainerOf(
      dependencies.trustedContainers,
      payload,
    );
    if (containerId === undefined) {
      return undefined;
    }
    const state = await withinCanonicalCap(
      recordedStateOf(folder, containerId),
    );
    if (state === undefined || state === 'missing' || state === 'unreachable') {
      return undefined;
    }
    logger.debug(
      `the canonical URI of ${path} names the trusted container ${shortId(containerId)}`,
    );
    return containerCanonicalOf(containerId, path);
  }

  /** The state of the recorded container `containerId` of `folder`, through the folder's own engine. */
  async function recordedStateOf(
    folder: DevContainerFolder,
    containerId: string,
  ): Promise<Inspected> {
    const cancellation = new AbortController().signal;
    const given = await toolsOf(folder, cancellation);
    return 'withheld' in given
      ? 'unreachable'
      : inspectedState(given.engine, containerId, cancellation);
  }

  /**
   * Records the container of `connection`, which a folder's connect made once the user trusted the window, as trusted
   * when the window's folder has a local path.
   */
  function recordWindowTrust(connection: Held): void {
    const root = dependencies.windowRoot();
    if (
      root === undefined ||
      mappedPath(
        connection.remoteWorkspaceFolder,
        connection.hostPath,
        root,
      ) === undefined
    ) {
      return;
    }
    recordTrusted(
      dependencies.trustedContainers,
      connection.containerId,
      connection.payload,
    ).then(undefined, (error: unknown) => {
      logger.warn(
        `the trusted container could not be recorded: ${reasonOf(error)}`,
      );
    });
  }

  /** Shows the decline's modal and waits for its end, or for `DECLINED_MODAL_MILLISECONDS`, whichever comes first. */
  function declinedModalWait(): Promise<void> {
    const {trustNeeds} = dependencies;
    return new Promise(resolve => {
      const stop = dependencies.preflight.setTimer(
        DECLINED_MODAL_MILLISECONDS,
        () => {
          resolve();
        },
      );
      function ended(): void {
        stop();
        resolve();
      }
      void dependencies
        .showDeclined(
          trustNeeds.translate(TRUST_TEMPLATES.S360),
          trustNeeds.translate(TRUST_TEMPLATES.S377),
        )
        .then(ended, ended);
    });
  }

  /**
   * Whether the folder is trusted, asking the editor when it isn't yet. A folder that stays untrusted is opened as a
   * local folder in this window, with the modal that says why when the user declined, for as long as its OK or five
   * seconds take.
   */
  async function trustedFolder(
    folder: DevContainerFolder,
    cancellation: AbortSignal,
    trustedAtStart: boolean,
  ): Promise<boolean> {
    const {trustNeeds, trust} = dependencies;
    const outcome = await ensureTrusted(
      {request: trust.request.bind(trust), isTrusted: () => trustedAtStart},
      {
        ...trustNeeds,
        commandTitle: 'the connect',
      },
    );
    if (outcome === 'trusted') {
      return true;
    }
    if (!isAborted(cancellation)) {
      if (outcome === 'declined') {
        await declinedModalWait();
      }
      await dependencies.reopenLocally(folder.hostPath);
    }
    return false;
  }

  async function connectFresh(
    payload: string,
    folder: DevContainerFolder,
    controller: AbortController,
    input: ConnectInput,
    route?: SshHost,
  ): Promise<Connected | Failed> {
    const cancellation = controller.signal;
    failedContainer = undefined;
    attemptIdentity = undefined;
    function pathExists(place: string): Promise<boolean> {
      return route === undefined
        ? dependencies.pathExists(place)
        : route.pathExists(place);
    }
    if (!(await pathExists(folder.hostPath))) {
      logger.info(`the folder ${folder.hostPath} doesn't exist`);
      return containerSetupFailed();
    }
    const given = await toolsOf(folder, cancellation, route);
    if ('withheld' in given) {
      logWithheld(folder, given);
      return given.withheld === 'cancelled'
        ? cancelled()
        : containerSetupFailed();
    }
    const tools = given;
    const {settings, dockerPath, configFile, engine, bridge} = tools;
    // A folder that is trusted already counts as connecting from the start; one that is not waits for its answer.
    const trustedAtStart = dependencies.trust.isTrusted();
    // The shutdown helper that holds the connection is the one of the engine's own machine.
    if (trustedAtStart) {
      registerWithShutdown(folder, tools);
    } else {
      await dropTrusted(dependencies.trustedContainers, payload);
    }
    let reading = await readWithinCap(payload, folder, tools);
    if (!(await trustedFolder(folder, cancellation, trustedAtStart))) {
      return trustDeclined();
    }
    const connectionId = registerWithShutdown(folder, tools);
    await afterShutdownRegister();
    const {rebuild, failure} = await takenBeforeCheck(
      input,
      engine,
      settings,
      folder.hostPath,
      tools.engineHost === 'distro',
      cancellation,
    );
    if (failure !== undefined) {
      return failure;
    }
    // The read before the check may have met an engine that was not answering yet.
    if (
      reading !== undefined &&
      reading.kind !== 'configuration' &&
      reading.kind !== 'cancelled'
    ) {
      logger.info(
        'the configuration is read again now that the engine answers',
      );
      reading = await readWithinCap(payload, folder, tools);
    }
    const read = reading?.kind === 'configuration' ? reading : undefined;
    // A read that failed with the engine answering is the CLI's own failure, unless its configuration is gone or the
    // CLI refused a bare `${name}` in it (the configuration's own fault, so the setup dialog); one that ran out
    // of time is not.
    if (
      reading !== undefined &&
      reading.kind !== 'configuration' &&
      reading.kind !== 'cancelled'
    ) {
      return (await pathExists(configFile)) && !noNameFailure(reading)
        ? commandFailed(cliDescriptionOf(reading))
        : containerSetupFailed();
    }
    if (read !== undefined && !sourceTypesValid(read.configuration)) {
      // The next attempt reads the file again, so a fix the user saves is seen by Retry.
      reads.delete(payload);
      logger.error(
        `the configuration ${configFile} is not valid: its image or Dockerfile entry is not a string`,
      );
      return configurationInvalid(configFile);
    }
    lifecycle = dependencies.lifecycleFor(
      engine,
      bridge,
      dependencies.lifecyclePresenter,
    );
    const prepared = await lifecycle.prepare(
      {
        ...preparedPathsOf(folder, tools),
        dockerPath,
        logLevel: 'info',
        cacheVolume: settings.cacheVolume(),
        extraMounts: dependencies.displayMounts(
          engineIsLocal({dockerHost: folder.host}),
        ),
        windowsClient: dependencies.clientPlatform === 'win32',
        ...engineSettingsOf(settings),
        mountGitWorktreeCommonDir: mountGitWorktreeCommonDirOf(
          settings.mountGitWorktreeCommonDir,
        ),
        features: featureSettingsOf(
          settings.defaultFeatures,
          settings.lockfile,
          read?.configuration.features,
        ),
        mounts: Array.isArray(read?.configuration.mounts)
          ? read.configuration.mounts
          : [],
        runArgs: Array.isArray(read?.configuration.runArgs)
          ? read.configuration.runArgs
          : [],
        workspaceMount: read?.configuration.workspaceMount,
        composeIdentified: compose => {
          void shutdownOf().send({
            type: 'compose',
            connectionId,
            compose,
          });
        },
        pausedRetry: takenPausedRetry,
        ...(rebuild === undefined
          ? {}
          : {rebuild: {buildNoCache: rebuild.buildNoCache}}),
      },
      logStep,
      logCliEvent,
      cancellation,
    );
    if (prepared.kind !== 'ready') {
      return failureOf(
        prepared,
        requestedFeaturesOf(
          read?.configuration.features,
          settings.defaultFeatures,
        ),
      );
    }
    failedContainer = {containerId: prepared.containerId, paused: false};
    if (read !== undefined) {
      const readName = read.configuration.name;
      attemptIdentity = {
        name: typeof readName === 'string' ? readName : undefined,
        context: folder.context,
        ...routedHost(),
      };
    }
    const outcome = await connectPrepared(
      {
        payload,
        prepared,
        engine,
        shell: tools.shell,
        dockerPath: tools.dockerPath,
        engineHost: tools.engineHost,
        bridge,
        cliTarget: cliTargetOf(folder, tools),
        settings,
        pinned: folder,
        shutdownAction: read?.configuration.shutdownAction,
        connectionId,
        hostPath: folder.hostPath,
        configFile: folder.configFile.fsPath ?? folder.configFile.path,
        trusted: false,
        workspaceOwner: hostOwnerReadOf(tools, cancellation),
      },
      cancellation,
    );
    if (
      held?.payload === payload &&
      held.containerId === prepared.containerId
    ) {
      recordWindowTrust(held);
    }
    return outcome;
  }

  /** What the last part of a connect needs of the target it connects, once its container is ready. */
  interface PreparedContext {
    payload: string;
    prepared: Extract<ContainerOutcome, {kind: 'ready'}>;
    engine: EngineHost;
    /** The `sh` of the host the engine runs on. */
    shell: EngineHost;
    dockerPath: string;
    engineHost: HeldConnection['engineHost'];
    /** The CLI and its target for the reads after `up`. */
    bridge: CliBridge;
    cliTarget: CliTarget;
    settings: Tools['settings'];
    /** The engine the window is pinned to. */
    pinned: PinnedEngine;
    /** The configuration file's `shutdownAction`, for a container that records none. */
    shutdownAction: unknown;
    /** The connection the shutdown helper knows; none when it knows none. */
    connectionId: string | undefined;
    hostPath: string;
    configFile: string;
    /** Whether the window is trusted by the connection itself. */
    trusted: boolean;
    /** Whether the window explores a volume, which its label says instead of a configuration's name. */
    explored?: boolean;
    /** Whether the host user owns a bind source, for a window on a folder of the host. */
    workspaceOwner?: SafeDirectoryPorts['ownerOf'];
  }

  /**
   * The blocking lifecycle commands, with the relay variables, under "Starting server". A failure of the commands is the
   * connect's, as `up`'s was.
   */
  async function blockingHooks(
    relays: Readonly<Record<string, string>>,
    cancellation: AbortSignal,
    alreadyRan?: () => Promise<string | undefined>,
  ): Promise<Failed | undefined> {
    phases.tell({name: 'startingServer'});
    const ranUpTo = await alreadyRan?.();
    if (ranUpTo !== undefined) {
      logger.info(
        `the commands up to ${ranUpTo} already ran in this container: the blocking run is skipped`,
      );
      return undefined;
    }
    const blocking = await lifecycle?.runBlocking(relays, cancellation);
    return blocking === undefined || blocking.kind === 'done'
      ? undefined
      : failureOf(blocking, []);
  }

  /**
   * The `waitFor` the blocking commands of a container that was already running have run up to, by the CLI's own
   * markers; nothing on any doubt, so that the blocking run happens.
   */
  async function blockingCommandsRan(
    prepared: Extract<ContainerOutcome, {kind: 'ready'}>,
    engine: EngineHost,
    rootChannel: HostChannel,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const names = markersNeeded(prepared.mergedConfiguration);
    if (names === undefined) {
      return undefined;
    }
    const waitFor = prepared.mergedConfiguration?.waitFor;
    const ranUpTo =
      typeof waitFor === 'string' ? waitFor : 'updateContentCommand';
    if (names.length === 0) {
      return ranUpTo;
    }
    const inspected = await engine.run(
      markerInspectArguments(prepared.containerId),
      {kind: 'none'},
      {cancellation},
    );
    const facts =
      inspected.kind === 'ran' && inspected.status === 0
        ? parseMarkerInspect(inspected.stdout)
        : undefined;
    return facts !== undefined &&
      (await commandsRan(
        rootChannel,
        {user: prepared.remoteUser, names, ...facts},
        cancellation,
      ))
      ? ranUpTo
      : undefined;
  }

  /** Reads the merged configuration, installs and starts the server, relays its port, and holds the connection. */
  async function connectPrepared(
    context: PreparedContext,
    cancellation: AbortSignal,
  ): Promise<Connected | Failed> {
    const {payload, prepared, engine, bridge, settings, connectionId} = context;
    if (isAborted(cancellation)) {
      return cancelled();
    }
    logger.info(
      `container ${shortId(prepared.containerId)} was ${prepared.created ? 'newly started' : 'already running'}`,
    );
    if (connectionId !== undefined) {
      await tellShutdownContainer(
        connectionId,
        prepared.containerId,
        context.shutdownAction,
        engine,
        cancellation,
      );
    }
    // `up` read the configuration and its merge with the container's metadata; an outcome that did not come from it is read.
    const configuration =
      prepared.configuration === undefined
        ? await bridge.readConfiguration(
            context.cliTarget,
            prepared.containerId,
            logCliEvent,
            cancellation,
          )
        : {
            kind: 'configuration' as const,
            configuration: prepared.configuration,
            mergedConfiguration: prepared.mergedConfiguration,
          };
    const merged =
      configuration.kind === 'configuration'
        ? configuration.mergedConfiguration
        : undefined;
    const defaultExtensions = prepared.created
      ? newContainerExtensions(merged, settings)
      : [];
    let name: string | undefined;
    if (configuration.kind === 'configuration') {
      const written = configuration.configuration.name;
      name = typeof written === 'string' ? written : undefined;
    } else {
      logger.warn(
        `the configuration's name could not be read: ${cliFailureText(configuration)}`,
      );
    }
    const rootChannel = execChannelOf(engine, prepared.containerId, 'root');
    return connectChannel(
      {
        payload,
        channel: execChannelOf(
          engine,
          prepared.containerId,
          prepared.remoteUser,
        ),
        rootChannel,
        ...(prepared.volumeMounted
          ? {
              volumeMounted: true,
              channelAs: (user: string) =>
                execChannelOf(engine, prepared.containerId, user),
            }
          : {volumeMounted: false}),
        remoteUser: prepared.remoteUser,
        created: prepared.created,
        defaultExtensions,
        merged,
        settings,
        trusted: context.trusted,
        pinned: context.pinned,
        name,
        explored: context.explored === true,
        ...(context.workspaceOwner === undefined
          ? {}
          : {workspaceOwner: context.workspaceOwner}),
        relayHost: {
          engine,
          containerId: prepared.containerId,
          containerEnv: containerEnvOf(configuration),
          ...(prepared.waylandTarget === undefined
            ? {}
            : {waylandTarget: prepared.waylandTarget}),
        },
        beforeStart: relays =>
          blockingHooks(
            relays,
            cancellation,
            prepared.created
              ? undefined
              : () =>
                  blockingCommandsRan(
                    prepared,
                    engine,
                    rootChannel,
                    cancellation,
                  ),
          ),
        openRelay: (server, onConnectionClosed, onConnectionOpened) =>
          dependencies.openRelay({
            engine,
            containerId: prepared.containerId,
            remoteUser: prepared.remoteUser,
            nodePath: server.nodePath,
            relayPath: server.relayPath,
            containerPort: server.port,
            onConnectionClosed,
            onConnectionOpened,
          }),
        inspect: signal => inspectedState(engine, prepared.containerId, signal),
        tunnels: async () => {
          const local = engineIsLocal({dockerHost: context.pinned.host});
          return configuration.kind === 'configuration' &&
            isComposeConfiguration(configuration.configuration)
            ? publishedForwards(
                await publishedPortsOf(
                  engine,
                  prepared.containerId,
                  cancellation,
                ),
                local,
              )
            : staticForwards(
                configuration.kind === 'configuration'
                  ? appPortOf(configuration.configuration)
                  : undefined,
                local,
              );
        },
        target: {
          hostPath: context.hostPath,
          remoteWorkspaceFolder: prepared.remoteWorkspaceFolder,
          containerId: prepared.containerId,
          engine,
          shell: context.shell,
          dockerPath: context.dockerPath,
          engineHost: context.engineHost,
          configFile: context.configFile,
          created: prepared.created,
          serviceDockerfile: prepared.serviceDockerfile,
        },
        afterConnect: (relays, personalize, dotfiles) => {
          lifecycle?.startBackground(relays, personalize, dotfiles);
        },
      },
      cancellation,
    );
  }

  /**
   * The machine settings of the personalization: the container's own file narrows the user's values. A file that
   * can't be read narrows nothing, and is logged.
   */
  async function personalizationSettings(
    tail: ChannelTarget,
    files: ServerFiles,
    cancellation: AbortSignal,
  ): Promise<PersonalizationSettings> {
    const read = await readMachineValues(
      tail.channel,
      files.dataFolder,
      cancellation,
    );
    if (read.kind === 'failed') {
      logger.warn(
        `the container's machine settings were not read: ${read.detail}`,
      );
    }
    const settingsRead = personalizationSettingsOf(
      dependencies.settings().personalization,
      read.kind === 'read' ? read.values : {},
    );
    // An attach ignores the location: both files, as for `global`.
    const resolved: PersonalizationSettings =
      tail.attached === true
        ? {...settingsRead, credentialHelperLocation: 'global'}
        : settingsRead;
    if (resolved.credentialHelperLocation === 'none') {
      logger.info('the Git credential helper is not enabled');
    }
    return resolved;
  }

  /**
   * Phase E: the connection's relay host, for the kinds this connect sets up. One that doesn't start is logged, and the
   * connect goes on without its relays.
   */
  async function earlyPersonalization(
    tail: ChannelTarget,
    files: ServerFiles,
    relays: RelayLease,
    cancellation: AbortSignal,
  ): Promise<void> {
    // The `known_hosts` copy needs the channel alone, so it runs beside the settings read and the relay host's start.
    await Promise.all([
      copyKnownHosts({
        channel: tail.channel,
        hostFile: () => dependencies.hostKnownHosts(),
        logger,
        cancellation,
      }),
      (async () => {
        const personalization = await personalizationSettings(
          tail,
          files,
          cancellation,
        );
        relays.personalization = personalization;
        if (tail.relayHost !== undefined) {
          await startEarlyRelays(
            tail,
            files,
            relays,
            personalization,
            cancellation,
          );
        }
      })(),
    ]);
  }

  /** The connection's relay host, for the kinds this connect sets up, and the steps that need its sockets. */
  async function startEarlyRelays(
    tail: ChannelTarget,
    files: ServerFiles,
    relays: RelayLease,
    personalization: PersonalizationSettings,
    cancellation: AbortSignal,
  ): Promise<void> {
    if (tail.relayHost === undefined) {
      return;
    }
    const credentials = personalization.credentialHelperLocation !== 'none';
    const userAsked = credentials
      ? remoteUserId(tail.channel, cancellation)
      : undefined;
    // A rejection that nothing awaits, because the relay host did not start, is not the connect's to report.
    userAsked?.catch(() => undefined);
    const docker = await dockerWanted(tail, personalization, cancellation);
    const gnupg = await gpgTarget(tail, cancellation);
    const sshGnupg = routeHost?.gnupg;
    const host =
      gnupg === undefined
        ? undefined
        : await (sshGnupg === undefined
            ? dependencies.hostKeyring(cancellation)
            : sshGnupg.keyring(cancellation));
    const keyboxdSocket =
      host?.keyboxd === true ? gnupg?.keyboxdSocket : undefined;
    const agent = dependencies.agentRelay();
    const {containerEnv, waylandTarget, ...target} = tail.relayHost;
    const started = await dependencies.startRelayHost({
      ...target,
      remoteUser: tail.remoteUser,
      nodePath: files.nodePath,
      kinds: [
        agent.kind,
        ...(await dependencies.relayKinds(containerEnv, cancellation)),
        ...(credentials || docker ? [dependencies.credentialRelayKind()] : []),
        ...(gnupg === undefined
          ? []
          : [dependencies.gpgRelayKind(gnupg.socket, sshGnupg)]),
        ...(keyboxdSocket === undefined
          ? []
          : [dependencies.keyboxdRelayKind(keyboxdSocket, sshGnupg)]),
      ],
      cancellation,
    });
    if (waylandTarget !== undefined) {
      relays.wayland = await waylandVariablesOf(
        tail.channel,
        waylandTarget,
        containerEnv,
        cancellation,
        line => {
          logger.info(line);
        },
      );
    }
    if (started.kind === 'failed') {
      logger.warn(`the relay host did not start: ${started.detail}`);
      return;
    }
    relays.host = started.host;
    relays.hostAgentPath = agent.hostAgentPath;
    const relayPath = started.host.variables[AGENT_VARIABLE];
    if (relayPath !== undefined && agent.hostAgentPath !== undefined) {
      logger.info(
        `ssh-agent: SSH_AUTH_SOCK in container (${relayPath}) forwarded to local host (${agent.hostAgentPath}).`,
      );
    }
    if (
      gnupg !== undefined &&
      host !== undefined &&
      started.host.kinds.includes('gpg')
    ) {
      relays.gpgLaunch =
        sshGnupg === undefined
          ? launchCancellation =>
              dependencies.launchGpgAgent(launchCancellation)
          : launchCancellation =>
              sshGnupg.launch('gpg-agent', launchCancellation);
      const plan = await keyringPlanOf(
        tail.channel,
        gnupg.home,
        host,
        cancellation,
      );
      await copyKeyring({
        channel: tail.channel,
        home: gnupg.home,
        files: plan.files,
        logger,
        cancellation,
      });
      const keys = plan.importKeys
        ? await (sshGnupg === undefined
            ? dependencies.hostKeys(cancellation)
            : sshGnupg.exportKeys(cancellation))
        : undefined;
      if (keys !== undefined) {
        await importKeys({
          channel: tail.channel,
          home: gnupg.home,
          keys,
          logger,
          cancellation,
        });
      }
    }
    if (!(IPC_VARIABLE in started.host.variables)) {
      return;
    }
    if (userAsked !== undefined) {
      await systemCredentialHelper(
        tail,
        files,
        relays,
        userAsked,
        cancellation,
      );
    }
    if (docker) {
      await dockerCredentialHelper(tail, files, cancellation);
    }
  }

  /** Whether this machine's Docker configuration, or the SSH host's when the window went through one, has a usable source. */
  async function hostHasDockerSource(
    cancellation: AbortSignal,
  ): Promise<boolean> {
    const sources = [
      () => dependencies.hostDockerConfiguration(),
      ...(routeDockerConfiguration === undefined
        ? []
        : [() => routeDockerConfiguration?.(cancellation)]),
    ];
    for (const read of sources) {
      if (hasCredentialSource(dockerConfigurationOf(await read()))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Where GnuPG in the container keeps its agent socket and home folder, when the container has it already: the
   * forwarding is set up for a container that has `gpg` when the connect begins, never for one a hook installs it in.
   * A container without it, or that cannot be asked, is logged and gets no forwarding.
   */
  async function gpgTarget(
    tail: ChannelTarget,
    cancellation: AbortSignal,
  ): Promise<GpgTarget | undefined> {
    const found = await gpgTargetOf(tail.channel, cancellation);
    if (found.kind === 'failed') {
      logger.warn(`GnuPG in the container was not asked: ${found.detail}`);
    }
    return found.kind === 'found' ? found.target : undefined;
  }

  /**
   * Whether this connection registers a Docker credential helper: the setting is not `false`, the host's
   * Docker configuration has a usable credential source, and the remote user's `PATH` holds a `docker`. A check that
   * can't be made is logged and counts as no.
   */
  async function dockerWanted(
    tail: ChannelTarget,
    personalization: PersonalizationSettings,
    cancellation: AbortSignal,
  ): Promise<boolean> {
    if (
      !personalization.dockerCredentialHelper ||
      !(await hostHasDockerSource(cancellation))
    ) {
      return false;
    }
    const found = await dockerOnPath(tail.channel, cancellation);
    if (found.kind === 'failed') {
      logger.warn(`the docker program was not looked for: ${found.detail}`);
      return false;
    }
    return found.value;
  }

  /**
   * Docker credentials: the client goes beside the server as the remote user, the helper that runs it goes in
   * `/usr/local/bin` as root, and the remote user's configuration file names it. A step that fails is logged at warn and
   * never fails the connect.
   */
  async function dockerCredentialHelper(
    tail: ChannelTarget,
    files: ServerFiles,
    cancellation: AbortSignal,
  ): Promise<void> {
    const client = await installRelayIpcScript(
      tail.channel,
      files.dataFolder,
      cancellation,
    );
    if (client.kind === 'failed') {
      logger.warn(
        `the Docker credential helper was not written: ${client.detail}`,
      );
      return;
    }
    const outcome = await setDockerCredentials(
      {
        userChannel: tail.channel,
        rootChannel: tail.rootChannel,
        nodePath: files.nodePath,
        clientPath: relayIpcScriptPath(files.dataFolder),
        value: `${OWN_PREFIX}${dependencies.randomUuid()}`,
      },
      cancellation,
    );
    if (outcome.kind === 'failed') {
      logger.warn(outcome.detail);
    } else if (outcome.value.kind === 'set') {
      logger.info('the Docker credential helper is set');
    }
  }

  /**
   * Git credentials, system level: the client goes beside the server as the remote user, the wrapper that runs it goes
   * in root's folder, and the system configuration names the wrapper, as root. A step that fails is logged at warn and
   * never fails the connect (brief §3.6). The user's id and groups are read by the caller while the relay host starts,
   * since a read needs neither it nor the client.
   */
  async function systemCredentialHelper(
    tail: ChannelTarget,
    files: ServerFiles,
    relays: RelayLease,
    userAsked: ReturnType<typeof remoteUserId>,
    cancellation: AbortSignal,
  ): Promise<void> {
    const client = await installRelayIpcScript(
      tail.channel,
      files.dataFolder,
      cancellation,
    );
    if (client.kind === 'failed') {
      logger.warn(
        `the Git credential helper was not written: ${client.detail}`,
      );
      return;
    }
    const user = await userAsked;
    if (user.kind === 'failed') {
      logger.warn(`the Git credential helper was not written: ${user.detail}`);
      return;
    }
    const outcome = await setSystemHelper(
      tail.rootChannel,
      {
        name: dependencies.randomName(),
        groups: user.groups,
        text: credentialWrapperText({
          userId: user.id,
          nodePath: files.nodePath,
          clientPath: relayIpcScriptPath(files.dataFolder),
        }),
      },
      cancellation,
    );
    if (outcome.kind === 'set') {
      relays.credentialHelper = outcome.helper;
      logger.info('the system Git credential helper is set');
    } else {
      logger.warn(outcome.detail);
    }
  }

  /**
   * Phase P, between `postCreateCommand` and `postStartCommand`: the Git configuration copy and then the global
   * credential helper, as the remote user. It never rejects; a step that fails is logged.
   */
  async function personalizeAfterHooks(
    tail: ChannelTarget,
    relays: RelayLease,
    cancellation: AbortSignal,
  ): Promise<void> {
    if (relays.personalization?.copyGitConfig === true) {
      try {
        relays.gitConfig = await copyGitConfig({
          channel: tail.channel,
          host: dependencies.hostGitConfig(),
          containerXdgHome: containerXdgHomeOf(tail.merged),
          logger,
          cancellation,
        });
      } catch (error) {
        logger.warn(`the Git configuration was not copied: ${String(error)}`);
      }
    }
    if (
      relays.personalization?.credentialHelperLocation === 'global' &&
      relays.credentialHelper !== undefined &&
      relays.gitConfig?.helperAllowed !== false
    ) {
      await globalCredentialHelper(tail, relays.credentialHelper, cancellation);
    }
  }

  /**
   * Git as the remote user may refuse the folder of a bind mount for its owner, and core's Git reads the repository at
   * its first scan: the folder's system safe-directory entry is made before the server starts.
   */
  async function workspaceSafeDirectory(
    tail: ChannelTarget,
    cancellation: AbortSignal,
  ): Promise<void> {
    if (tail.workspaceOwner !== undefined) {
      await addSafeDirectory({
        channel: tail.channel,
        engine: {engine: tail.target.engine, options: {cancellation}},
        container: tail.target.containerId,
        folder: tail.target.remoteWorkspaceFolder,
        ownerOf: tail.workspaceOwner,
        logger,
        cancellation,
      });
    }
  }

  /**
   * The read of who owns a bind source, on the host the engine runs on: this machine's Windows reads the Windows path
   * of the mount's source with PowerShell, the other hosts read it with their `sh`.
   */
  function hostOwnerReadOf(
    tools: Tools,
    cancellation: AbortSignal,
  ): SafeDirectoryPorts['ownerOf'] {
    const windows =
      tools.engineHost === 'local' && dependencies.clientPlatform === 'win32';
    async function run(
      ...[program, argv, environment]: Parameters<HostProgram>
    ): ReturnType<HostProgram> {
      const outcome = await (
        windows ? dependencies.engineFor(program) : tools.shell
      ).run(argv, {kind: 'none'}, {environment, cancellation});
      return outcome.kind === 'ran'
        ? {
            status: outcome.status,
            stdout: outcome.stdout,
            stderr: outcome.stderr,
          }
        : undefined;
    }
    return ownerReadOf(windows ? 'windows' : 'posix', run);
  }

  /** Git credentials, global level: the remote user's global `credential.helper` names the connection's helper. */
  async function globalCredentialHelper(
    tail: ChannelTarget,
    helper: string,
    cancellation: AbortSignal,
  ): Promise<void> {
    try {
      const outcome = await setGlobalHelper(
        tail.channel,
        {helper, containerXdgHome: containerXdgHomeOf(tail.merged)},
        cancellation,
      );
      if (outcome.kind === 'set') {
        logger.info('the global Git credential helper is set');
      } else {
        logger.warn(outcome.detail);
      }
    } catch (error) {
      logger.warn(
        `the global Git credential helper was not set: ${String(error)}`,
      );
    }
  }

  /**
   * Starts the host's GnuPG agent for the connection `connection`, and logs one line when that fails: nothing in the
   * connection waits for it or hears of it.
   */
  async function launchedAgentOf(
    connection: Held,
    launch: NonNullable<RelayLease['gpgLaunch']>,
  ): Promise<void> {
    const outcome = await launch(connection.lifetime.signal);
    if (outcome.kind === 'failed') {
      logger.warn(`the GnuPG agent was not started: ${outcome.detail}`);
    }
  }

  /**
   * The last part of every connect, once there is a channel into the target. A connect that doesn't end in a connection
   * ends the relay host it started.
   */
  async function connectChannel(
    tail: ChannelTarget,
    cancellation: AbortSignal,
  ): Promise<Connected | Failed> {
    const relays: RelayLease = {};
    const result = await connectWithRelays(tail, relays, cancellation);
    if (!('connectionToken' in result)) {
      relays.host?.dispose();
    }
    return result;
  }

  /** The server's files, phase E and the start, the environment, the relay of its port, and the connection the window holds. */
  async function connectWithRelays(
    tail: ChannelTarget,
    relays: RelayLease,
    cancellation: AbortSignal,
  ): Promise<Connected | Failed> {
    const {channel, merged, settings} = tail;
    let startingServerTold = false;
    const server = await dependencies.runServer(
      {
        channel,
        rootChannel: tail.rootChannel,
        ...(tail.volumeMounted
          ? {volumeMounted: true, channelAs: tail.channelAs}
          : {volumeMounted: false}),
        remoteUser: tail.remoteUser,
        defaultExtensions: tail.defaultExtensions,
        ...(tail.previewNoteAlways === true ? {previewNoteAlways: true} : {}),
        ...(tail.extensionsOncePerUser === true
          ? {extensionsOncePerUser: true}
          : {}),
        devPort: devPortOf(merged),
        machineSettings: configurationSettings(merged),
        lateMachineSettings: requireLocalPortSettings(merged),
        mcpConfiguration: layeredMcp(merged),
        created: tail.created,
        beforeStart: async files => {
          startingServerTold = true;
          await earlyPersonalization(tail, files, relays, cancellation);
          await workspaceSafeDirectory(tail, cancellation);
          return tail.beforeStart(relayVariablesOf(relays));
        },
        onPhase: phase => {
          // The blocking commands run under "Starting server" already; the server's own start doesn't say it again.
          if (phase !== 'startingServer' || !startingServerTold) {
            phases.tell({name: phase});
          }
        },
        onDownloadPercent: percent => {
          phases.tell({name: 'serverDownloadPercent', percent});
        },
        cancellation,
      },
      settings,
    );
    if (server.kind === 'failed') {
      return server.failure;
    }
    if (isAborted(cancellation)) {
      return cancelled();
    }
    const mode = probeModeOf(merged);
    const remoteEnvironment = remoteEnvironmentOf(merged);
    for (const name of remoteEnvironment.dropped) {
      logger.warn(`remoteEnv ${name} is neither a string nor null`);
    }
    const probed =
      mode === 'none'
        ? undefined
        : await probedEnvironment(
            channel,
            mode,
            cancellation,
            logger,
            dependencies.clock,
          );
    if (isAborted(cancellation)) {
      return cancelled();
    }
    const owner: {connection?: Held} = {};
    const relay = await tail.openRelay(
      server,
      () => {
        const {connection} = owner;
        if (connection !== undefined && held === connection) {
          void checkAfterClose(connection);
        }
      },
      ordinal => {
        const {connection} = owner;
        const {gpgLaunch} = relays;
        if (
          ordinal === EXTENSION_HOST_CONNECTION &&
          gpgLaunch !== undefined &&
          connection !== undefined &&
          held === connection
        ) {
          void launchedAgentOf(connection, gpgLaunch);
        }
      },
    );
    if (relay.kind === 'failed') {
      return relay.failure;
    }
    const started = await tail.inspect(cancellation);
    if (isAborted(cancellation)) {
      // The window was torn down while the connect finished: give the relay back.
      relay.close();
      return cancelled();
    }
    const tunnels = await tail.tunnels();
    const connected: Connected = {
      address: {host: '127.0.0.1', port: relay.hostPort},
      connectionToken: server.connectionToken,
      extensionHostEnv: extensionHostEnvironmentOf(
        probed,
        relayVariablesOf(relays),
        remoteEnvironment.entries,
      ),
      environmentTunnels: tunnels,
      trusted: tail.trusted,
    };
    held = {
      payload: tail.payload,
      ...tail.target,
      remoteUser: tail.remoteUser,
      startedAt:
        started === 'missing' || started === 'unreachable'
          ? ''
          : started.startedAt,
      inspect: tail.inspect,
      channel,
      server,
      relay,
      identity: {
        name: tail.name,
        context: engineLabelOf(tail.pinned),
        ...routedHost(),
        ...(tail.explored ? {explored: true} : {}),
      },
      connected,
      lifetime: new AbortController(),
      ports: {
        forwardPorts: merged?.forwardPorts,
        portsAttributes: merged?.portsAttributes,
        otherPortsAttributes: merged?.otherPortsAttributes,
      },
    };
    const connection = held;
    owner.connection = connection;
    failedContainer = undefined;
    heldChanges.tell();
    server.afterReady?.(connection.lifetime.signal).catch((caught: unknown) => {
      logger.info(`the extensions cache stopped: ${reasonOf(caught)}`);
    });
    relay.onClosed(() => {
      if (held === connection) {
        lost.tell();
      }
    });
    connection.lifetime.signal.addEventListener(
      'abort',
      () => {
        relays.host?.dispose();
      },
      {once: true},
    );
    tail.afterConnect(
      relayVariablesOf(relays),
      () => personalizeAfterHooks(tail, relays, cancellation),
      relays.personalization?.dotfiles,
    );
    return connected;
  }

  /** Logs a step of the container's preparation. */
  function logStep(step: ContainerStep): void {
    logger.info(step === 'startingContainer' ? 'Starting container' : step);
  }

  /** The options of `up` a clone in a volume gives the lifecycle, beyond its folder, file and labels. */
  function volumeRequestOf(
    request: VolumeContainerRequest,
    configText: string,
    settings: Tools['settings'],
    rebuild: {buildNoCache: boolean} | undefined,
    pinned: PinnedEngine,
  ): ContainerRequest {
    const composeWorkspaceMount = composeWorkspaceMountOf(
      configText,
      request.workspace,
    );
    return {
      folder: request.bootstrapConfiguration?.folder ?? request.folder,
      configFile:
        request.bootstrapConfiguration?.configFile ?? request.configFile,
      idLabels: request.idLabels,
      ...(request.formerIdLabels === undefined
        ? {}
        : {formerIdLabels: request.formerIdLabels}),
      dockerPath: 'docker',
      logLevel: 'info',
      cacheVolume: settings.cacheVolume(),
      extraMounts: dependencies.displayMounts(
        engineIsLocal({dockerHost: pinned.host}),
      ),
      ...engineSettingsOf(settings),
      mountGitWorktreeCommonDir: false,
      features: featureSettingsOf(
        settings.defaultFeatures,
        settings.lockfile,
        undefined,
      ),
      mounts: [],
      runArgs: [],
      windowsClient: dependencies.clientPlatform === 'win32',
      workspaceMount: undefined,
      ...(composeWorkspaceMount === undefined ? {} : {composeWorkspaceMount}),
      pausedRetry: takenPausedRetry,
      // The CLI runs in the Linux bootstrap container, whose ids it would give the account, never the client's.
      updateRemoteUserUidDefault: 'never',
      ...(rebuild === undefined ? {} : {rebuild}),
    };
  }

  /**
   * Connects an explored volume: the host CLI opens the one definition of ours with the volume added by the variable of
   * this run, and the window is untrusted. There is no bootstrap, no clone and no stand-in; the container is found
   * again by the volume and the definition's configuration, and left stopped, never removed, when the window ends.
   */
  async function connectExplored(
    what: {
      volumes: VolumeConnectDependencies;
      payload: string;
      target: DevContainerVolume;
      settings: Tools['settings'];
      engine: EngineHost;
      dockerFile: string;
    },
    launch: {
      environment: Readonly<Record<string, string>>;
      cliEnvironment: Readonly<Record<string, string | undefined>>;
      rebuild: {buildNoCache: boolean} | undefined;
      cancellation: AbortSignal;
      /** The build context of the bootstrap image, made where the engine is. */
      buildContext(): Promise<BuildContext>;
      /** The SSH host of the connect, when it is on one. */
      route?: SshHost;
    },
  ): Promise<Connected | Failed> {
    const {volumes, payload, target, settings, engine, dockerFile} = what;
    const {environment, cliEnvironment, rebuild, cancellation, route} = launch;
    if (!exploredVolumeNameValid(target.volumeName)) {
      logger.info('the volume to explore has no name Docker accepts');
      return containerSetupFailed();
    }
    const existing = await engine.run(
      volumeInspectArguments(target.volumeName),
      {kind: 'none'},
      {cancellation},
    );
    logger.info(
      existing.kind === 'ran' && existing.status === 0
        ? `the volume ${target.volumeName} exists`
        : `the volume ${target.volumeName} does not exist yet, so the mount creates it`,
    );
    const bootstrap = volumes.bootstrapSettings();
    if (bootstrap.image !== '') {
      const ready = await readyImage(
        {
          engine,
          options: {cancellation},
          logger,
          buildContext: () => launch.buildContext(),
        },
        bootstrap,
      );
      if (!ready.succeeded) {
        logger.info(`the explore image is not ready: ${ready.detail}`);
        return containerSetupFailed();
      }
    }
    const definition =
      route === undefined
        ? await volumes.exploreDefinition(bootstrap.image)
        : await ensureExploreDefinition(
            await route.exploreStorage(),
            bootstrap.image,
          );
    const exploreEnvironment = {
      ...cliEnvironment,
      [EXPLORE_VOLUME_VARIABLE]: target.volumeName,
      ...(bootstrap.image === ''
        ? {}
        : {[EXPLORE_IMAGE_VARIABLE]: bootstrap.image}),
    };
    const bridge =
      route === undefined
        ? dependencies.cliFor(exploreEnvironment)
        : route.cliFor(exploreEnvironment);
    const idLabels = exploreIdLabels(target.volumeName, definition.configFile);
    lifecycle = dependencies.lifecycleFor(
      engine,
      bridge,
      dependencies.lifecyclePresenter,
    );
    const prepared = await lifecycle.prepare(
      {
        folder: definition.folder,
        configFile: definition.configFile,
        idLabels,
        dockerPath: dockerFile,
        logLevel: 'info',
        // An explored volume always has the server's volume at /vscode, whatever `dev.containers.cacheVolume` says.
        cacheVolume: true,
        windowsClient: dependencies.clientPlatform === 'win32',
        ...engineSettingsOf(settings),
        mountGitWorktreeCommonDir: false,
        features: featureSettingsOf(
          settings.defaultFeatures,
          settings.lockfile,
          undefined,
        ),
        mounts: [],
        runArgs: [],
        workspaceMount: EXPLORE_WORKSPACE_MOUNT,
        pausedRetry: takenPausedRetry,
        ...(rebuild === undefined ? {} : {rebuild}),
      },
      logStep,
      logCliEvent,
      cancellation,
    );
    if (prepared.kind !== 'ready') {
      return failureOf(prepared, []);
    }
    failedContainer = {containerId: prepared.containerId, paused: false};
    volumeFacts = await exploredFacts(
      {engine, options: {cancellation}, logger},
      prepared.containerId,
    );
    return connectPrepared(
      {
        payload,
        prepared,
        engine,
        shell: dependencies.engineFor('sh'),
        dockerPath: dockerFile,
        engineHost: route === undefined ? 'local' : 'ssh',
        bridge,
        cliTarget: {
          workspaceFolder: definition.folder,
          configFile: definition.configFile,
          dockerPath: dockerFile,
          idLabels,
          mountWorkspaceGitRoot: false,
          mountGitWorktreeCommonDir: false,
          features: featureSettingsOf(
            settings.defaultFeatures,
            settings.lockfile,
          ),
          mounts: [],
          logLevel: 'info',
        },
        settings,
        pinned: target,
        shutdownAction: undefined,
        connectionId: registerConnection(
          {
            volumeName: target.volumeName,
            configFile: definition.configFile,
          },
          {dockerPath: dockerFile, environment},
        ),
        hostPath: '',
        configFile: definition.configFile,
        trusted: false,
        explored: true,
      },
      cancellation,
    );
  }

  /**
   * The engine a clone or an attached container is pinned to, after the checks that come before any container is
   * touched: the settings, the program, the pinned environment and the engine wearing it; or the failure.
   */
  async function pinnedEngineChecked(
    target: PinnedEngine,
    input: ConnectInput,
    cancellation: AbortSignal,
    route?: SshHost,
  ): Promise<
    | Failed
    | {
        settings: ReturnType<typeof dependencies.settings>;
        dockerFile: string;
        environment: Readonly<Record<string, string>>;
        engine: EngineHost;
        rebuild: {buildNoCache: boolean} | undefined;
      }
  > {
    const settings = dependencies.settings();
    const executable = executableOf(
      settings.dockerPath,
      undefined,
      route === undefined ? dependencies.clientPlatform : 'linux',
      undefined,
      dependencies.programSearch,
    );
    if (executable.kind !== 'spawn') {
      logger.info('dev.containers.dockerPath names no program');
      return engineCheckFailed('S339');
    }
    // The engine of a route is the host's: the environment the payload pinned here does not reach it.
    const environment =
      route === undefined
        ? environmentOfPinned(target)
        : (dependencies.sshHosts?.engineSettings() ?? {});
    const engine = withEnvironment(
      route === undefined
        ? dependencies.engineFor(executable.file)
        : route.engineFor(executable.file),
      () => environment,
    );
    const {rebuild, failure} = await takenBeforeCheck(
      input,
      engine,
      settings,
      undefined,
      false,
      cancellation,
    );
    if (failure !== undefined) {
      return failure;
    }
    return {
      settings,
      dockerFile: executable.file,
      environment,
      engine,
      rebuild,
    };
  }

  /**
   * Connects a clone in a volume: the bootstrap container clones and runs `up`, and the CLI on the host, given a stand-in
   * folder, does the reads and the background commands after it, so that the bootstrap can go once connected.
   */
  async function connectVolume(
    volumes: VolumeConnectDependencies,
    payload: string,
    target: DevContainerVolume,
    controller: AbortController,
    input: ConnectInput,
    route?: SshHost,
  ): Promise<Connected | Failed> {
    const cancellation = controller.signal;
    failedContainer = undefined;
    attemptIdentity = undefined;
    volumeFacts = undefined;
    if (
      !target.inspectVolume &&
      !(holdsTemplate(target) && volumes.template(payload)) &&
      !(await volumes.consent(target.repositoryPath))
    ) {
      logger.info("the clone's trust confirmation was refused");
      return cloneConsentRefused();
    }
    const prepared = await pinnedEngineChecked(
      target,
      input,
      cancellation,
      route,
    );
    if ('kind' in prepared) {
      return prepared;
    }
    const {settings, environment, engine, dockerFile, rebuild} = prepared;
    const cliEnvironment =
      route === undefined
        ? {...dependencies.editorEnvironment, ...environment}
        : environment;
    // The paths of a route are the host's, which are POSIX paths.
    function joined(...parts: string[]): string {
      return route === undefined ? join(...parts) : posix.join(...parts);
    }
    function buildContext(): Promise<BuildContext> {
      return route === undefined
        ? volumes.buildContext()
        : route.buildContext(volumes.contextSources());
    }
    if (target.inspectVolume && target.recovery !== true) {
      return connectExplored(
        {volumes, payload, target, settings, engine, dockerFile},
        {
          environment,
          cliEnvironment,
          rebuild,
          cancellation,
          buildContext,
          ...(route === undefined ? {} : {route}),
        },
      );
    }
    const standIn =
      route === undefined ? await volumes.standIn() : await route.standIn();
    /** The CLI on the host and its target, for the runs after `up`: the stand-in folder, the host's Docker program. */
    function hostPassOf(
      request: VolumeContainerRequest,
      configText: string,
    ): {bridge: CliBridge; target: CliTarget} {
      const recovery =
        target.recovery === true || request.hostConfigFile === true;
      return {
        bridge:
          route === undefined
            ? volumes.hostBridge(configText, request.workspace, cliEnvironment)
            : route.volumeBridgeFor(cliEnvironment, {
                configText,
                rewrite: volumes.rewriteFor(cliEnvironment, request.workspace),
              }),
        target: {
          workspaceFolder: standIn.folder,
          configFile: recovery
            ? request.configFile
            : joined(
                standIn.folder,
                request.configFile.slice(request.folder.length + 1),
              ),
          dockerPath: dockerFile,
          idLabels: request.idLabels,
          mountWorkspaceGitRoot: true,
          mountGitWorktreeCommonDir: false,
          features: featureSettingsOf(
            settings.defaultFeatures,
            settings.lockfile,
          ),
          mounts: [],
          logLevel: 'info',
        },
      };
    }
    /**
     * Prepares the dev container: `up` runs in the bootstrap container, or on the host when there is none. The
     * connection counts for the shutdown helper from here, before the existing container is looked up, so an earlier
     * window's check does not stop the container this connect is about to reuse.
     */
    async function prepareContainer(
      bootstrap: BootstrapPass | undefined,
      request: VolumeContainerRequest,
      configText: string,
    ): Promise<ContainerOutcome> {
      registerConnection(
        {volumeName: request.volumeName, folder: target.folder},
        {dockerPath: dockerFile, environment},
      );
      await afterShutdownRegister();
      const pass = hostPassOf(request, configText);
      lifecycle = dependencies.lifecycleFor(
        engine,
        bootstrap === undefined
          ? pass.bridge
          : volumes.bootstrapBridge(
              bootstrap.container,
              bootstrap.placedCli,
              request.workspace,
              cliEnvironment,
              {
                host: engine,
                dockerPath: dockerFile,
                ports: route?.cliPorts,
              },
            ),
        dependencies.lifecyclePresenter,
        {
          // eslint-disable-next-line id-length -- the stage's bridge is named cli, as the lifecycle's own
          cli: pass.bridge,
          // the labels the lifecycle chose stay: a container found by the former labels is used with them
          targetOf: upTarget => ({
            ...upTarget,
            ...pass.target,
            idLabels: upTarget.idLabels,
          }),
          ended: () => {
            // A route's exec server may be gone by now: the folder is left on the host, and that is logged.
            standIn.dispose().catch((caught: unknown) => {
              logger.info(
                `the stand-in folder was not removed: ${caught instanceof Error ? caught.message : String(caught)}`,
              );
            });
          },
        },
      );
      const outcome = await lifecycle.prepare(
        volumeRequestOf(request, configText, settings, rebuild, target),
        logStep,
        logCliEvent,
        cancellation,
      );
      if (
        outcome.kind === 'ready' &&
        outcome.created &&
        target.recovery !== true
      ) {
        await handCloneTo(
          {engine, options: {cancellation}, logger},
          outcome.containerId,
          outcome.remoteUser,
          outcome.remoteWorkspaceFolder,
        );
      }
      return outcome;
    }
    const stepPorts = {
      engine,
      options: {cancellation},
      logger,
      deepenStallMilliseconds: volumes.deepenStallMilliseconds,
      settings: () => volumes.bootstrapSettings(),
      buildContext,
    };
    if (target.recovery === true) {
      // A reload of a recovery window finds its container running; the helper learns of the connection now, so that the
      // check of the old connection finds the new one using it. The identity is the recovery container's own labels, so
      // the dev container a reopen connects to is never taken for it.
      registerConnection(
        {
          volumeName: target.volumeName,
          configFile: volumes.recoveryConfigFile(target.volumeName),
        },
        {dockerPath: dockerFile, environment},
      );
    }
    const resolution =
      target.recovery === true
        ? await resolveRecovery(
            {
              ...stepPorts,
              picked: volumeName => volumes.recoveryPicked(volumeName),
              imageTag: () => volumes.recoveryImageTag(),
              configFileOf: volumeName =>
                volumes.recoveryConfigFile(volumeName),
              standInFolder: standIn.folder,
              writeFile: (file, text) => volumes.writeRecoveryFile(file, text),
              prepare: (request, configText) =>
                prepareContainer(undefined, request, configText),
            },
            target,
          )
        : await resolveVolume(
            {
              ...stepPorts,
              cloneBase: githubCloneBaseOf(process.env),
              typed: typedPayload => volumes.typed(typedPayload),
              fileUriText: posixPath => volumes.fileUriText(posixPath),
              clearTyped: typedPayload => volumes.clearTyped(typedPayload),
              template: templatePayload => volumes.template(templatePayload),
              clearTemplate: templatePayload =>
                volumes.clearTemplate(templatePayload),
              stageGitConfig: bootstrap =>
                stagedGitConfig({
                  enabled: personalizationSettingsOf(
                    dependencies.settings().personalization,
                    {},
                  ).copyGitConfig,
                  channel: execChannelOf(engine, bootstrap, 'root'),
                  host: dependencies.hostGitConfig(),
                  logger,
                  cancellation,
                }),
              startRelay: (bootstrap, node) =>
                startBootstrapRelay(
                  {
                    engine,
                    channelOf: container =>
                      execChannelOf(engine, container, 'root'),
                    startRelayHost: request =>
                      dependencies.startRelayHost(request),
                    kind: dependencies.credentialRelayKind(),
                    agent: dependencies.agentRelay(),
                    hostKnownHosts: () => dependencies.hostKnownHosts(),
                    logger,
                  },
                  bootstrap,
                  node,
                  cancellation,
                ),
              addConfiguration: (bootstrap, folder) =>
                volumes.addConfiguration(bootstrap, folder, {
                  host: engine,
                  dockerPath: dockerFile,
                }),
              copyConfiguration: (bootstrap, external) =>
                volumes.copyConfiguration(bootstrap, external, {
                  host: engine,
                  dockerPath: dockerFile,
                }),
              bootstrapCli: (bootstrap, nodeFound) =>
                volumes.bootstrapCli(
                  execChannelOf(engine, bootstrap, 'root'),
                  nodeFound,
                  cancellation,
                ),
              onCloning: () => {
                logger.info('Cloning Repository');
                phases.tell({name: 'cloningRepository'});
              },
              externalConfiguration: url => volumes.externalConfiguration(url),
              standInFolder: standIn.folder,
              prepareOnHost: (request, configText) =>
                prepareContainer(undefined, request, configText),
              prepare: prepareContainer,
            },
            payload,
            target,
          );
    if (resolution.kind !== 'prepared') {
      await standIn.dispose();
      return resolution.kind === 'failed'
        ? resolution.failure
        : failureOf(resolution.outcome, []);
    }
    volumeFacts = {kind: 'clone', created: resolution.volumeCreated};
    const pass = hostPassOf(resolution.request, resolution.configText);
    const connectionId = registerConnection(
      {volumeName: resolution.volumeName, folder: target.folder},
      {dockerPath: dockerFile, environment},
    );
    const connected = await connectPrepared(
      {
        payload,
        prepared: resolution.outcome,
        engine,
        shell: dependencies.engineFor('sh'),
        dockerPath: dockerFile,
        engineHost: route === undefined ? 'local' : 'ssh',
        bridge: pass.bridge,
        cliTarget: pass.target,
        settings,
        pinned: target,
        shutdownAction: undefined,
        connectionId,
        hostPath: '',
        configFile: resolution.request.configFile,
        trusted: !target.inspectVolume,
      },
      cancellation,
    );
    if (resolution.bootstrap !== undefined) {
      void engine.run(
        bootstrapRemoveArguments(resolution.bootstrap),
        {kind: 'none'},
        {cancellation: new AbortController().signal},
      );
    }
    if ('connectionToken' in connected && resolution.shallow) {
      volumes.showShallow(target.repositoryPath);
    }
    return connected;
  }

  /**
   * The user an attached window works as: the merged `remoteUser`, else the container's own user. A user the container
   * does not have, or one that cannot be told, is none.
   */
  async function attachedUserOf(
    engine: EngineHost,
    containerId: string,
    merged: Record<string, unknown>,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const written = merged.remoteUser;
    let user = typeof written === 'string' && written !== '' ? written : '';
    if (user === '') {
      const asked = await engine.run(
        ['exec', containerId, 'sh', '-c', 'id -un 2>/dev/null || id -u'],
        {kind: 'none'},
        {cancellation},
      );
      user =
        asked.kind === 'ran' && asked.status === 0 ? asked.stdout.trim() : '';
    }
    if (user === '') {
      return undefined;
    }
    const exists = await engine.run(
      ['exec', '--user', 'root', containerId, 'id', '-u', '--', user],
      {kind: 'none'},
      {cancellation},
    );
    return exists.kind === 'ran' && exists.status === 0 ? user : undefined;
  }

  /**
   * Connects an attached container: the pick gate, the engine checks, C12's container step, and then the connection
   * every target ends in, as the container's own user and trusted; the id the container has is recorded once it holds.
   */
  async function connectAttached(
    attached: AttachedConnectDependencies,
    payload: string,
    target: AttachedTarget,
    controller: AbortController,
    input: ConnectInput,
    route?: SshHost,
  ): Promise<Connected | Failed> {
    const cancellation = controller.signal;
    failedContainer = undefined;
    attemptIdentity = undefined;
    attachedFound = undefined;
    if (!(await pickConfirmed(attached, attachPickKeyOf(target)))) {
      return attachWarningRefused();
    }
    const prepared = await pinnedEngineChecked(
      target,
      input,
      cancellation,
      route,
    );
    if ('kind' in prepared) {
      return prepared;
    }
    const {environment, engine, dockerFile} = prepared;
    /** The CLI that runs on the machine the engine is on: the SSH host's for a route, this machine's otherwise. */
    function cliOf(): CliBridge {
      return route === undefined
        ? dependencies.cliFor({
            ...dependencies.editorEnvironment,
            ...environment,
          })
        : route.cliFor(environment);
    }
    const step = await attachedContainerStep(
      {
        engine,
        bridge: cliOf(),
        record: attached.record,
        configFileOf: attached.configFileOf,
        cliTarget: {
          dockerPath: dockerFile,
          logLevel: 'info',
          environment,
        },
        engineCoordinates: target,
        ...(route === undefined ? {} : {host: route.alias}),
        logger,
        onCliEvent: logCliEvent,
      },
      payload,
      target,
      cancellation,
    );
    if (step.kind === 'cancelled') {
      return cancelled();
    }
    attachedFound = step.container;
    attachedEngine = engine;
    if (step.kind === 'failed') {
      return step.failure;
    }
    const {container, mergedConfiguration: merged} = step;
    const connectionId = registerConnection(
      {containerName: container.name},
      {dockerPath: dockerFile, environment},
      false,
    );
    void shutdownOf().send({
      type: 'container',
      connectionId,
      containerId: container.id,
      action: 'none',
    });
    const runsOn: AttachedCliTarget = {
      containerId: container.id,
      ...(step.configFile === undefined ? {} : {configFile: step.configFile}),
      dockerPath: dockerFile,
      logLevel: 'info',
      environment,
    };
    const runsBridge = attachedRunsBridge(
      cliOf(),
      runsOn,
      await ignoredFolderCopy(attached, step.configFile),
    );
    lifecycle = dependencies.lifecycleFor(
      engine,
      runsBridge,
      dependencies.lifecyclePresenter,
    );
    lifecycle.adopt(
      container.id,
      attachedReadyTarget(runsOn),
      logCliEvent,
      hasPostStartStage(merged),
    );
    const remoteUser = await attachedUserOf(
      engine,
      container.id,
      merged,
      cancellation,
    );
    if (remoteUser === undefined) {
      logger.info(`the remote user of ${container.name} was not found`);
      return isAborted(cancellation) ? cancelled() : attachFailed();
    }
    const settings = dependencies.settings();
    const connected = await connectChannel(
      {
        payload,
        channel: execChannelOf(engine, container.id, remoteUser),
        rootChannel: execChannelOf(engine, container.id, 'root'),
        remoteUser,
        volumeMounted: false,
        created: false,
        defaultExtensions: newContainerExtensions(merged, settings),
        previewNoteAlways: true,
        extensionsOncePerUser: true,
        merged,
        settings,
        trusted: true,
        pinned: target,
        name: undefined,
        explored: false,
        attached: true,
        relayHost: {engine, containerId: container.id, containerEnv: {}},
        beforeStart: relays => blockingHooks(relays, cancellation),
        openRelay: (server, onConnectionClosed, onConnectionOpened) =>
          dependencies.openRelay({
            engine,
            containerId: container.id,
            remoteUser,
            nodePath: server.nodePath,
            relayPath: server.relayPath,
            containerPort: server.port,
            onConnectionClosed,
            onConnectionOpened,
          }),
        inspect: signal => inspectedState(engine, container.id, signal),
        tunnels: () => Promise.resolve([]),
        target: {
          hostPath: '',
          remoteWorkspaceFolder: '',
          containerId: container.id,
          engine,
          shell:
            route === undefined
              ? dependencies.engineFor('sh')
              : route.engineFor('sh'),
          dockerPath: dockerFile,
          engineHost: route === undefined ? 'local' : 'ssh',
          configFile: step.configFile ?? '',
          created: false,
          serviceDockerfile: undefined,
        },
        // An attach never runs the dotfiles, whatever the settings say.
        afterConnect: (relays, personalize) => {
          lifecycle?.startBackground(relays, personalize, undefined);
        },
      },
      cancellation,
    );
    if ('connectionToken' in connected) {
      await attached.record.write(payload, container.id);
      return connected;
    }
    return SERVER_SIDE_FAILURES.has(connected.kind)
      ? attachFailed()
      : connected;
  }

  /**
   * The copy the lifecycle runs read when the attach file names a `workspaceFolder` the window ignores, so that they run
   * in the remote user's home as the window does; none when the file names none or an absolute one, or can't be read.
   */
  async function ignoredFolderCopy(
    attached: AttachedConnectDependencies,
    configFile: string | undefined,
  ): Promise<RunWithCopy | undefined> {
    if (configFile === undefined) {
      return undefined;
    }
    const text = await attached.readConfig(configFile);
    if (text === undefined) {
      return undefined;
    }
    const ignored = ignoredWorkspaceFolderOf(text);
    if (ignored === undefined) {
      return undefined;
    }
    logger.info(
      `the workspaceFolder ${ignored} of ${configFile} is ignored: it does not start with /`,
    );
    return attached.withCopyOf(withoutWorkspaceFolderOf(text));
  }

  /**
   * Whether the target named `key` may be connected: the user picked it, or confirmed the attach warning for it now,
   * which records it. Nothing runs in the target before the answer.
   */
  async function pickConfirmed(gate: PickGate, key: string): Promise<boolean> {
    if (gate.picks.includes(key)) {
      return true;
    }
    if (!(await gate.confirm())) {
      logger.info('the attach warning was not confirmed');
      return false;
    }
    await gate.picks.record(key);
    return true;
  }

  /** The user the pod's container runs as: its name, else its numeric id; none when it cannot be told. */
  async function podUserOf(
    channel: HostChannel,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const lines: string[] = [];
    const outcome = await channel.runScript(
      {
        script: 'id -un 2>/dev/null || id -u\n',
        interpreter: 'posixShell',
        environment: {},
        input: {kind: 'text', text: ''},
        cancellation,
      },
      line => lines.push(line),
    );
    const [user] = lines.map(line => line.trim()).filter(line => line !== '');
    return outcome.kind === 'exited' && outcome.status === 0 ? user : undefined;
  }

  /** What a connect to a container reached by its program's `exec` command is made from. */
  interface ExecTargetConnect {
    payload: string;
    /** The name of the target in the record of picks. */
    pickKey: string;
    gate: PickGate;
    /** The program that runs `exec`, as an engine. */
    engine: EngineHost;
    /** The program's name, as the held connection says it. */
    program: string;
    commands: ExecCommands;
    /** What the log calls the target. */
    described: string;
    dialer(nodePath: string, relayScriptPath: string): Dialer;
    inspect: (cancellation: AbortSignal) => Promise<Inspected>;
  }

  /**
   * Connects a container reached by its program's `exec` command (a pod's, an Apple container's): the channel is that
   * command, everything runs as the container's own user, nothing is merged or set up, and nothing is registered with
   * the shutdown helper, since such a container is not ours to stop.
   */
  async function connectExecTarget(
    exec: ExecTargetConnect,
    controller: AbortController,
  ): Promise<Connected | Failed> {
    const cancellation = controller.signal;
    failedContainer = undefined;
    attemptIdentity = undefined;
    if (!(await pickConfirmed(exec.gate, exec.pickKey))) {
      return attachWarningRefused();
    }
    const settings = dependencies.settings();
    phases.tell({name: 'initializing'});
    const channel = execChannelOver(exec.engine, exec.commands);
    const remoteUser = await podUserOf(channel, cancellation);
    if (remoteUser === undefined) {
      logger.info(`the user of ${exec.described} could not be told`);
      return isAborted(cancellation) ? cancelled() : containerSetupFailed();
    }
    const {identity} = exec.commands;
    return connectChannel(
      {
        payload: exec.payload,
        channel,
        rootChannel: channel,
        remoteUser,
        volumeMounted: false,
        created: false,
        defaultExtensions: newContainerExtensions(undefined, settings),
        merged: undefined,
        settings,
        trusted: true,
        pinned: {},
        name: undefined,
        explored: false,
        beforeStart: () => Promise.resolve(undefined),
        openRelay: (server, onConnectionClosed, onConnectionOpened) =>
          dependencies.openRelay({
            engine: exec.engine,
            containerId: identity,
            remoteUser,
            nodePath: server.nodePath,
            relayPath: server.relayPath,
            containerPort: server.port,
            dialer: exec.dialer(server.nodePath, server.relayPath),
            onConnectionClosed,
            onConnectionOpened,
          }),
        inspect: signal => exec.inspect(signal),
        tunnels: () => Promise.resolve([]),
        target: {
          hostPath: '',
          remoteWorkspaceFolder: '',
          containerId: identity,
          engine: exec.engine,
          shell: exec.engine,
          dockerPath: exec.program,
          engineHost: 'local',
          configFile: '',
          created: false,
          serviceDockerfile: undefined,
          podWindow: true,
        },
        afterConnect: () => undefined,
      },
      cancellation,
    );
  }

  /** Connects a pod's container: the channel is `kubectl exec`. */
  function connectPod(
    pods: PodConnectDependencies,
    payload: string,
    target: K8sTarget,
    controller: AbortController,
  ): Promise<Connected | Failed> {
    return connectExecTarget(
      {
        payload,
        pickKey: k8sPickKeyOf(target),
        gate: pods,
        engine: pods.kubectl,
        program: 'kubectl',
        commands: k8sExecCommands(target),
        described: target.podname,
        dialer: (nodePath, relayScriptPath) =>
          k8sDialer(pods.kubectl, target, nodePath, relayScriptPath),
        inspect: signal => inspectedPod(pods.kubectl, target, signal),
      },
      controller,
    );
  }

  /** Connects an Apple container: the channel is `container exec --interactive`, as the container's default user. */
  function connectApple(
    apple: AppleConnectDependencies,
    payload: string,
    target: AppleContainer,
    controller: AbortController,
  ): Promise<Connected | Failed> {
    return connectExecTarget(
      {
        payload,
        pickKey: applePickKeyOf(target),
        gate: apple,
        engine: apple.container,
        program: 'container',
        commands: appleExecCommands(target),
        described: target.name,
        dialer: (nodePath, relayScriptPath) =>
          appleDialer(apple.container, target, nodePath, relayScriptPath),
        inspect: signal =>
          inspectedAppleContainer(apple.container, target, signal),
      },
      controller,
    );
  }

  return {
    async connect(input: ConnectInput): Promise<Connected | Failed> {
      const controller = new AbortController();
      running = controller;
      const began = dependencies.clock();
      if (input.isReconnection) {
        reconnectionAttempts += 1;
      }
      const phase = input.isReconnection
        ? `Reconnection attempt ${String(reconnectionAttempts)}`
        : 'Resolving Remote';
      dependencies.beginAttempt();
      logger.info(phase);
      try {
        const target = input.target as ContainerTarget;
        if (input.isReconnection && held !== undefined) {
          return await reconnect(held, controller.signal);
        }
        releaseHeld();
        if (lastConnectFailed) {
          // A Retry is a new connection: the failed one ends here.
          lastConnectFailed = false;
          await leaveShutdown();
        }
        let route: SshHost | undefined;
        if (
          target.outer === undefined
            ? input.execServer !== undefined
            : target.outer.family !== 'wsl'
        ) {
          const outcome = await sshRouteOf(input, target.outer);
          if ('failed' in outcome) {
            // A refused route has taken the rebuild's intent, as a failed check does: a Retry reconnects without it.
            takenRebuild(input);
            return outcome.failed;
          }
          ({route} = outcome);
        }
        routeAlias = route?.alias;
        routeDockerConfiguration = route
          ? cancellation => route.dockerConfiguration(cancellation)
          : undefined;
        routeHost = route;
        const stored = devContainerTargetOf(target.payload);
        const volume = volumeTargetOf(target.payload);
        const attachedTarget =
          dependencies.attached === undefined
            ? undefined
            : attachedTargetOf(target.payload);
        if (
          route !== undefined &&
          (attachedTarget === undefined || 'malformed' in attachedTarget) &&
          (volume === undefined
            ? 'malformed' in stored
            : dependencies.volumes === undefined)
        ) {
          return remoteEngine();
        }
        if (volume !== undefined && dependencies.volumes !== undefined) {
          const result = await connectVolume(
            dependencies.volumes,
            target.payload,
            volume,
            controller,
            input,
            route,
          );
          if (!('connectionToken' in result)) {
            await failShutdown();
          }
          return result;
        }
        if (
          dependencies.attached !== undefined &&
          attachedTarget !== undefined &&
          !('malformed' in attachedTarget)
        ) {
          const result = await connectAttached(
            dependencies.attached,
            target.payload,
            attachedTarget,
            controller,
            input,
            route,
          );
          if (!('connectionToken' in result)) {
            await failShutdown();
          }
          return result;
        }
        if (dependencies.pods !== undefined) {
          const podTarget = k8sTargetOf(target.payload);
          if (!('malformed' in podTarget)) {
            return await connectPod(
              dependencies.pods,
              target.payload,
              podTarget,
              controller,
            );
          }
          if (podTarget.malformed === 'invalid') {
            logger.info(`the pod's ${podTarget.member} is not a valid name`);
            return malformedAuthority();
          }
        }
        if (dependencies.apple !== undefined) {
          const appleTarget = appleTargetOf(target.payload);
          if (!('malformed' in appleTarget)) {
            return await connectApple(
              dependencies.apple,
              target.payload,
              appleTarget,
              controller,
            );
          }
          if (appleTarget.malformed === 'invalid') {
            logger.info(
              `the Apple container's ${appleTarget.member} is not valid`,
            );
            return malformedAuthority();
          }
        }
        if ('malformed' in stored) {
          return malformedAuthority();
        }
        const decoded = await folderOf(stored);
        if (decoded === undefined) {
          return containerSetupFailed();
        }
        const result = await connectFresh(
          target.payload,
          decoded,
          controller,
          input,
          route,
        );
        if (!('connectionToken' in result)) {
          await failShutdown();
        }
        return result;
      } catch (caught) {
        logger.error(`${phase} failed: ${reasonOf(caught)}`);
        throw caught;
      } finally {
        logger.info(`${phase}: ${String(dependencies.clock() - began)} ms`);
        if (running === controller) {
          running = undefined;
        }
      }
    },
    cancel() {
      running?.abort();
      running = undefined;
      lifecycle?.stopBackground();
      releaseHeld();
    },
    revealDetails() {
      dependencies.revealLog();
    },
    failedContainer: () => failedContainer,
    attachedContainer: () => attachedFound,
    routedAlias: () => routeAlias,
    startAttachedContainer: () =>
      attachedFound === undefined || attachedEngine === undefined
        ? Promise.resolve(false)
        : startAttachedContainer(
            attachedEngine,
            attachedFound,
            new AbortController().signal,
          ),
    heldIdentity: () => held?.identity,
    attemptIdentity: () => attemptIdentity,
    volumeFacts: () => volumeFacts,
    heldPorts: () => held?.ports,
    clearRequireLocalPort: async () => {
      const current = held;
      await current?.server.requireLocalPort?.clear(current.lifetime.signal);
    },
    restoreRequireLocalPort: async () => {
      const current = held;
      await current?.server.requireLocalPort?.restore(current.lifetime.signal);
    },
    heldConnection: () =>
      held === undefined
        ? undefined
        : {
            containerId: held.containerId,
            hostPath: held.hostPath,
            remoteWorkspaceFolder: held.remoteWorkspaceFolder,
            engine: held.engine,
            shell: held.shell,
            dockerPath: held.dockerPath,
            engineHost: held.engineHost,
            remoteUser: held.remoteUser,
            configFile: held.configFile,
            created: held.created,
            ...(held.serviceDockerfile === undefined
              ? {}
              : {serviceDockerfile: held.serviceDockerfile}),
            ...(held.podWindow === true ? {podWindow: true as const} : {}),
          },
    announceShutdown: authority => {
      const payload = windowPayloadOf(authority);
      const decoded =
        payload === undefined ? undefined : devContainerTargetOf(payload);
      if (
        decoded !== undefined &&
        !('malformed' in decoded) &&
        decoded.kind !== 'legacy' &&
        dependencies.trust.isTrusted()
      ) {
        registerWithShutdown(decoded, shutdownToolsOf(decoded));
      }
    },
    leaveShutdown,
    handOverShutdown: async payload => {
      const decoded = devContainerTargetOf(payload);
      if (
        'malformed' in decoded ||
        decoded.kind === 'legacy' ||
        !dependencies.trust.isTrusted()
      ) {
        return;
      }
      const tools = shutdownToolsOf(decoded);
      const identity = {
        hostPath: decoded.hostPath,
        configFile: tools.configFile,
      };
      const key = JSON.stringify(identity);
      if (handedOver?.identity === key) {
        return;
      }
      await releaseHandOver();
      const connectionId = dependencies.newConnectionId();
      handedOver = {identity: key, connectionId};
      await withinRequest(
        shutdownOf().send({
          type: 'register',
          connectionId,
          identity,
          engine: engineCoordinatesOf(decoded, tools),
          handover: true,
        }),
      );
    },
    releaseHandOverShutdown: releaseHandOver,
    canonicalPathOf,
    onHeldChanged: listener => heldChanges.subscribe(listener),
    onPhase: listener => phases.subscribe(listener),
    onTransportLost: listener => lost.subscribe(listener),
    onTransportClosed: listener => closed.subscribe(listener),
  };
}
