/**
 * @fileoverview The fakes of the connector's tests: a `docker` that answers by its arguments, a lifecycle, a CLI, a
 * server and a relay that the test steers, and the connector over them.
 */

import type {ConnectInput, Failed} from 'lib-authority';
import {readSetting} from 'lib-identifiers';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  devContainerPayloadOf,
  type DevContainerFolder,
} from '../../src/authority/payload.ts';
import type {
  AttachedCliTarget,
  CliTarget,
} from '../../src/cli/cli-arguments.ts';
import type {KeyringFile} from '../../src/personalization/gpg-agent.ts';
import type {GpgAgentLaunch} from '../../src/relays/host-gpg.ts';
import type {SshGnupg} from '../../src/relays/ssh-gnupg.ts';
import type {BootstrapCli} from '../../src/cli/bootstrap-cli.ts';
import type {NodeCliPorts} from '../../src/cli/node-cli-ports.ts';
import type {ContainerEnvironment} from '../../src/relays/container-environment.ts';
import type {CliBridge} from '../../src/cli/cli-bridge.ts';
import {markerInspectArguments} from '../../src/cli/cli-markers.ts';
import type {BackgroundStage} from '../../src/lifecycle/container-lifecycle.ts';
import type {CliEvent, SetUpResult} from '../../src/cli/cli-lines.ts';
import {
  type ContainerConnector,
  type ContainerConnectorDependencies,
  type VolumeConnectDependencies,
  type SshConnectDependencies,
  type WslConnectDependencies,
  containerConnectorOf,
  noEngineProgramOf,
} from '../../src/connect/connector.ts';
import type {OpenRelay, RelayRequest} from '../../src/connect/host-relay.ts';
import type {
  ServerRequest,
  ServerResult,
} from '../../src/connect/server-steps.ts';
import type {
  EngineHost,
  EngineOptions,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import type {PreflightDependencies} from '../../src/engine/preflight.ts';
import {cacheVolumeOf} from '../../src/lifecycle/cache-volume.ts';
import {settings} from '../../src/identifiers.generated.ts';
import type {ShutdownRequest} from '../../src/shutdown/protocol.ts';
import {metadataArguments} from '../../src/shutdown/recorded-metadata.ts';
import type {BootstrapSettings} from '../../src/volumes/bootstrap.ts';
import type {ExternalConfiguration} from '../../src/volumes/external-configuration.ts';
import type {
  ContainerLifecycle,
  ContainerOutcome,
  ContainerRequest,
  ContainerStep,
} from '../../src/lifecycle/container-lifecycle.ts';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {storeRebuildIntent} from '../../src/open/rebuild-intent.ts';
import {rebuildHandoffsOn} from './handoff-kinds.fixture.ts';
import type {LocalPersonalizationSettings} from '../../src/settings/personalization-settings.ts';
import type {
  RelayHostRequest,
  RelayHostStart,
  RelayKind,
} from '../../src/relays/relay-host.ts';
import {fakeEngine, type ProcessScript, type SpawnPlan} from './fake-engine.ts';
import {spawnedFrom} from './engine-script.fixture.ts';

/** The extension's global storage folder of the fixture: nothing is ever created in it. */
export const FIXTURE_STORAGE = '/storage-of-the-fixture';

/** The configuration copy an attached run is given, below the fixture's storage. */
export const ATTACH_RUN_COPY = `${FIXTURE_STORAGE}/attach-runs/copy.json`;
/** The connection token of the fixture's server, a secret no log may hold. */
export const SECRET_TOKEN = 'tok-s3cret';

/** The folder a dev container is made for. */
export const FOLDER: DevContainerFolder = {
  kind: 'folder',
  hostPath: '/work/proj',
  localDocker: false,
  configFile: {
    $mid: 1,
    fsPath: '/work/proj/.devcontainer/devcontainer.json',
    external: 'file:///work/proj/.devcontainer/devcontainer.json',
    path: '/work/proj/.devcontainer/devcontainer.json',
    scheme: 'file',
  },
};

/** A Windows client whose `PATH` is the one folder `C:\D`, which holds `docker.exe`: where a scene's bare `docker` is found. */
const DOCKER_ON_PATH = {
  environment: {PATH: 'C:\\D'},
  lookup: {
    windows: true,
    isFile: (file: string) => file === 'C:\\D\\docker.exe',
  },
};

/**
 * Makes the reads that name a container answer `failure`, while the read before the container starts keeps the
 * scene's answer: a connect that goes on past a failed read after the start.
 */
export function containerReadsFail(
  scene: Scene,
  failure: Exclude<
    Awaited<ReturnType<CliBridge['readConfiguration']>>,
    {kind: 'configuration'}
  >,
): void {
  const before = scene.configuration;
  scene.configuration = () => {
    if (scene.configurationReads.at(-1)?.containerId !== undefined) {
      return Promise.resolve(failure);
    }
    return typeof before === 'function' ? before() : Promise.resolve(before);
  };
}

/** The input of a resolve of `payload`. */
export function inputOf(
  payload: string,
  changes: Partial<ConnectInput> = {},
): ConnectInput {
  return {
    target: {payload},
    rawHostString: payload,
    attempt: 1,
    isReconnection: false,
    windowId: 'window-1',
    windowWorkspace: undefined,
    ...changes,
  };
}

/** The payload of the authority of that folder. */
export const PAYLOAD = devContainerPayloadOf(FOLDER);

/** The state `docker inspect` gives the container. */
interface InspectState {
  /** The answer: the state, `missing`, or a failure of the engine. */
  answer:
    | {status: string; startedAt: string}
    | 'missing'
    | 'unreachable'
    | 'refused'
    | 'garbled'
    | 'incomplete';
}

/** What `docker` was asked, by one call. */
interface EngineCall {
  argv: readonly string[];
  environment: Readonly<Record<string, string>> | undefined;
}

/** The relay kind of Git credentials, as the fixture's dependencies give it. */
export const IPC_KIND: RelayKind = {
  kind: 'ipc',
  variables: path => ({REMOTE_CONTAINERS_IPC: path}),
  connect: () => Promise.reject(new Error('unused')),
};

/** The relay kind of the SSH agent, as the fixture's dependencies give it. */
export const AGENT_KIND: RelayKind = {
  kind: 'ssh-agent',
  variables: path => ({SSH_AUTH_SOCK: path}),
  listed: true,
  connect: () => Promise.reject(new Error('unused')),
};

/** What a test steers and reads: the fakes, their answers and what they recorded. */
export interface Scene {
  /** The path of the window's own root folder, or none. */
  windowRoot: string | undefined;
  /** The text of the files of the host that the connector reads, by path. */
  hostFiles: Map<string, string>;
  /** Whether the folder the payload names exists on the machine. */
  folderExists: boolean;
  /** Whether the configuration file exists on this machine. */
  configurationExists: boolean;
  /** The configuration files discovery finds in a folder, in the picker's order. */
  candidates: Array<{file: string}>;
  connector: ContainerConnector;
  /** How many connect attempts began their log. */
  attemptsBegun: number;
  engineCalls: EngineCall[];
  engineFiles: string[];
  /** The system calls each bootstrap bridge was given, none for the client's own. */
  bridgePorts: Array<NodeCliPorts | undefined>;
  cliEnvironments: Array<Readonly<Record<string, string | undefined>>>;
  inspect: InspectState;
  /** What the version query answers: its status and stderr. */
  version: {status: number; stderr: string};
  prepared: ContainerRequest[];
  /** The rebuild intents the extension's storage holds, and the error taking one throws, if any. */
  files: MemoryFiles;
  intentError: Error | undefined;
  /** What the global state holds of the paused retries, and the error its reading throws, if any. */
  retryStore: unknown;
  /** The extension's own store as the container trust record writes it, by key. */
  trustStore: Record<string, unknown>;
  /** What a write to the container trust record rejects with, if anything. */
  trustWriteError: Error | undefined;
  retryError: Error | undefined;
  configurationReads: Array<{
    target: CliTarget;
    containerId: string | undefined;
  }>;
  serverRequests: ServerRequest[];
  relayRequests: RelayRequest[];
  relays: Array<{
    closed: number;
    failListeners: Array<() => void>;
    hostPort: number;
  }>;
  stopped: number;
  /** The lifecycle's runs after `prepare`, in order: `blocking`, then `background`. */
  lifecycleRuns: string[];
  /** The dotfiles each background start was given. */
  backgroundDotfiles: unknown[];
  /** How many engine calls had been made when each blocking lifecycle command run began. */
  callsBeforeBlocking: number[];
  /** The `postStartStage` flags `adopt` was called with, in order. */
  adoptedStages: boolean[];
  /** The attach file that applies to an attached container and its text, none when it can't be read; none by default. */
  attachConfig: {file: string; text: string | undefined} | undefined;
  /** The bridges the lifecycles were made with, in order. */
  lifecycleBridges: CliBridge[];
  /** The targets of the attached lifecycle runs, in order. */
  attachedRuns: AttachedCliTarget[];
  /** The configuration copies the attached runs were given (`copy <text>`) and their removals (`removed`), in order. */
  copySteps: string[];
  /** What the blocking run gives; done by default. */
  blockingResult: Awaited<ReturnType<ContainerLifecycle['runBlocking']>>;
  /** What the engine answers the inspect that reads the container's creation time and environment; `fails` for an error. */
  markerInspect: string;
  /** Whether the markers' root step finds every marker holding the creation time. */
  markersRan: boolean;
  /** The scripts the markers' root step was run with. */
  markerScripts: string[];
  /** The scripts that wired the host's Wayland socket into the container. */
  waylandScripts: string[];
  /** The folder the wiring script prints, which the session's `XDG_RUNTIME_DIR` is. */
  waylandFolder: string;
  /** The exit status of the wiring script. */
  waylandStatus: number;
  /** The relay kinds the connector sets up; none by default. */
  relayKinds: RelayKind[];
  /** Where the machine's SSH agent is, or none. */
  hostAgentPath: string | undefined;
  /** The bytes of the machine's `known_hosts`, or none. */
  hostKnownHosts: Buffer | undefined;
  /** The text of the host's Docker configuration file, none when it is absent. */
  hostDockerConfiguration: string | undefined;
  /** The UUID the connection's Docker credential helper takes its value from. */
  uuid: string;
  /** How many times the remote user's `PATH` was asked for a `docker`, and what the answer's exit status is (none: the process is cut by a signal). */
  dockerChecks: number;
  dockerStatus: number | undefined;
  /** The remote user's home folder, the text of the Docker configuration file there (none when absent) and the exit status of its reading. */
  dockerHome: string;
  dockerConfigFile: string | undefined;
  dockerReadStatus: number;
  /** The exit statuses of the scripts that make the Docker helper and write the Docker configuration file. */
  dockerHelperStatus: number;
  dockerFileStatus: number;
  /** Those two scripts, in order, each with its docker exec command line and environment. */
  dockerScripts: string[];
  /** The exit status of the script that asks the container for its GnuPG (3: none there), and the agent socket and home it names. */
  gpgStatus: number;
  gpgSocket: string;
  gpgHome: string;
  /** The keyboxd socket the container's gpgconf names, or none. */
  gpgKeyboxdSocket: string | undefined;
  /** Whether the machine's GnuPG is in keyboxd mode, and the paths the `keyboxd` kind was made for. */
  hostKeyboxd: boolean;
  keyboxdKindsAsked: string[];
  /** The lines the reading of the container's GnuPG home prints, the host's exported keys (none by default) and how often they were asked, the exit status of the import and the imports' scripts, and the order of the reading, the copies and the import. */
  containerGnupg: string[];
  hostKeysText: string | undefined;
  hostKeysAsked: number;
  gpgImportStatus: number;
  gpgImports: string[];
  gpgOrder: string[];
  /** How many times the container was asked, the exit status of each copy of a keyring file, and those scripts with their command line and environment. */
  gpgAsks: number;
  gpgCopyStatus: number;
  gpgCopies: string[];
  /** The files of the machine's keyring, and the paths the `gpg` kind was made for. */
  hostKeyring: KeyringFile[];
  gpgKindsAsked: string[];
  /** The SSH host each ask for the `gpg` kind and the `keyboxd` kind named, in order: none when the kind is for this machine. */
  gpgKindHosts: Array<SshGnupg | undefined>;
  keyboxdKindHosts: Array<SshGnupg | undefined>;
  /** What starting the machine's GnuPG agent comes to, and how many times it was asked to. */
  gpgLaunch: GpgAgentLaunch;
  gpgLaunches: number;
  /** The `containerEnv` of each ask for the relay kinds, in order. */
  relayKindsAsked: ContainerEnvironment[];
  /** The display mounts a container the connector creates gets; none by default. */
  displayMounts: string[];
  /** Whether the engine was the machine's own, at each ask for the display mounts. */
  displayMountsAsked: boolean[];
  /** How many random names the connector asked for. */
  names: number;
  /** The relay host requests, and how starting one ends: started with no variables by default. */
  relayHostRequests: RelayHostRequest[];
  relayHostStart: RelayHostStart;
  /** How many times a started relay host was ended. */
  relayHostsEnded: number;
  /** When a row sets it, starting a relay host waits for it. */
  relayHostHold: Promise<void> | undefined;
  /** How many times the remote user's id was read. */
  userIdReads: number;
  revealed: number;
  /** What the shutdown helper was told, in order, and how many configuration reads had started at each message. */
  shutdownSent: ShutdownRequest[];
  /** When the helper answers a register: at once, unless a row holds it. */
  registerAnswer: () => Promise<void>;
  /** What the connector's clock reads, in milliseconds. */
  clockNow: number;
  readsAtShutdown: number[];
  /** How many engine calls had been made when each request reached the shutdown helper. */
  engineCallsAtShutdown: number[];
  /** What `docker inspect` prints of the container's metadata label; `fails` for an engine that does not answer. */
  metadata: string;
  /** What `docker inspect` prints of the container's published ports; `fails` for an engine that does not answer. */
  published: string;
  sink: MemorySink;
  /** The outcome of `prepare`; a function to hold it. */
  outcome: ContainerOutcome | (() => Promise<ContainerOutcome>);
  steps: ContainerStep[];
  cliEvents: CliEvent[];
  /** What the configuration read answers; a function to hold it or to change it from one read to the next. */
  configuration:
    | Awaited<ReturnType<CliBridge['readConfiguration']>>
    | (() => ReturnType<CliBridge['readConfiguration']>);
  /** The delay of each timer set, in order. */
  timerDelays: number[];
  /** The callbacks of the timers still pending. */
  timers: Array<() => void>;
  server: ServerResult | (() => Promise<ServerResult>);
  phasesOfServer: Array<'installing' | 'startingServer'>;
  /** The percents of the server download the server step reports. */
  percentsOfServer: number[];
  relayOutcome: 'open' | Failed;
  dockerPath: unknown;
  /** What the settings' `inspect` answers for the two `cacheVolume` settings; nothing, when the scene leaves it absent. */
  cacheVolumeInspect:
    {globalValue?: unknown; workspaceValue?: unknown} | undefined;
  /** The effective values of the workspace mount's consistency and of the worktree setting. */
  workspaceMountConsistency: unknown;
  /** The value of `dev.containers.gpuAvailability`. */
  gpuAvailability: unknown;
  mountGitWorktreeCommonDir: unknown;
  /** The effective values of the settings for the features and the extensions of a new container. */
  defaultFeatures: unknown;
  lockfile: unknown;
  defaultExtensions: unknown;
  /** The user's values of the machine settings the personalization follows. */
  personalization: LocalPersonalizationSettings;
  /** The text of the container's machine settings file, and the scripts that read it. */
  machineSettingsFile: string;
  machineReads: string[];
  /** The scripts that wrote the credential helper's files and set the system helper, in order. */
  helperScripts: string[];
  /** The exit status of the system helper's script. */
  systemHelperStatus: number;
  /** The exit status of the script that writes the relay's client. */
  clientStatus: number;
  /** The scripts that set the remote user's global credential helper, each with its docker exec command line. */
  globalScripts: string[];
  /** The scripts that asked Git as the remote user for the workspace folder's root, each with its environment. */
  safeScripts: string[];
  /** Holds the Git step until the promise it gives settles; none for a step that answers at once. */
  safeHold: (() => Promise<void>) | undefined;
  /** What Git answers it: its exit status and what it prints. */
  safeGit: {status: number; text: string};
  /** The mounts `docker inspect` lists, as JSON. */
  mountsText: string;
  /** What the host's shell prints for the owner read. */
  ownerText: string;
  /** The commands run in the container as root on the safe-directory list, as argv. */
  safeRootCalls: string[][];
  /** The exit status of the global helper's script. */
  globalHelperStatus: number;
  /** What the phase after the first background run was handed; call it to run phase P. */
  personalize: () => Promise<void>;
  /** How many times the connector asked for the host's Git configuration. */
  hostConfigAsked: number;
  /** Whether the host's files fail to be read with an error. */
  hostSourcesFail: boolean;
  /** Whether the host's main file exists and can't be read. */
  hostMainUnreadable: boolean;
  /** The probe and write scripts of the Git configuration copy, in order, with the input each was given. */
  copyScripts: string[];
  /** The scripts that copied the machine's `known_hosts` into the container. */
  knownHostsScripts: string[];
  /** The command line of the docker exec of each probe, which carries its environment. */
  copyEnvironments: string[];
  /** What `id -u` prints for the remote user. */
  remoteUserId: string;
  /** What `id -G` prints for the remote user. */
  remoteGroups: string;
  /** The exit status of the reading script. */
  machineReadStatus: number;
  /** The exit statuses of the next `kill -0` runs. */
  killStatuses: number[];
  /** What the runs over the channel were given on their input, as text. */
  killScripts: string[];
  /** What the environment probe's process does, and the probe scripts it was given. */
  probe: ProcessScript;
  probeScripts: string[];
  /** Holds the opening of the relay until it settles. */
  relayGate: (() => Promise<void>) | undefined;
  /** Whether the editor says the folder is trusted, and what its trust request answers: true, false or a refusal. */
  trusted: boolean;
  trustAnswer: boolean | Error | (() => Promise<boolean>);
  /** What the connect asked of the trust port, of the modal and of the window, in order. */
  trustCalls: string[];
  /** Whether the decline's modal stays open until the test ends it. */
  declinedHeld: boolean;
  /** Whether the decline's modal fails instead of ending with its OK. */
  declinedFails: boolean;
  /** The `setupAgain` calls the trust check made. */
  setupAgains: number;
  /** How many reads of the configuration had run, and how many engine calls had been made, when trust was read. */
  atTrust: {reads: number; engineCalls: number} | undefined;
  /** An answer of the engine for a call of a clone's bootstrap, before the scene's others; none to fall through. */
  bootstrapAnswer: (argv: readonly string[]) => EngineRunOutcome | undefined;
  /** The bootstrap settings the volume dependencies read. */
  bootstrapSettings: BootstrapSettings;
  /** What the connect asked of the volume dependencies, in order. */
  volumeCalls: string[];
  /** Whether the volume dependencies say the payload's source was typed. */
  typedSource: boolean;
  /** Whether the volume dependencies say the command made the payload's volume and filled it with a template. */
  templateRecorded: boolean;
  /** The volumes whose recovery the user asked for. */
  recoveryPicks: string[];
  /** The external configuration the settings give for a clone's URL, by that URL. */
  derived: Record<string, ExternalConfiguration>;
  /** Whether the profile gives the clone's trust confirmation. */
  consentGiven: boolean;
  /** How placing the CLI in a custom image's bootstrap ends. */
  bootstrapCli: BootstrapCli;
  /** The background stages the lifecycles were made with, in order. */
  backgroundStages: Array<BackgroundStage | undefined>;
  /** What the CLI's set-up gives, and the containers it was asked to set up. */
  setUpResult: SetUpResult;
  setUps: string[];
  /** The ids the attached record holds, by payload. */
  attachedIds: Record<string, string>;
  /** The targets the user picked, how many times the attach warning was asked, and what it is answered. */
  attachPicks: string[];
  confirmations: number;
  confirmAnswer: boolean;
}

/** What a probe that worked prints: noise, the markers and two variables. */
const PROBE_OUTPUT =
  'motd\nremote-oss-env-probe-begin\nALPHA=probe\0BRAVO=probe\0\nremote-oss-env-probe-end\n';

/** A container prepared and ready. */
export const READY: Extract<ContainerOutcome, {kind: 'ready'}> = {
  kind: 'ready',
  containerId: 'c1c1c1c1c1c1c1c1',
  remoteUser: 'node',
  remoteWorkspaceFolder: '/workspaces/proj',
  volumeMounted: false,
  created: true,
};

/** A server that started. */
export const STARTED_SERVER: ServerResult = {
  kind: 'started',
  port: 41000,
  connectionToken: SECRET_TOKEN,
  processId: 77,
  reused: false,
  nodePath: '/home/node/.fixture-server/bin/abc123/node',
  relayPath: '/home/node/.fixture-server/relay.js',
};

/** Dialogs that show nothing and answer that nobody chose. */
function silentDialogs() {
  return {
    installInWSL: () => Promise.resolve(),
    revealLog: () => undefined,
    openExternal: () => Promise.resolve(undefined),
    showError: () => Promise.resolve(undefined),
    showModal: () => Promise.resolve(undefined),
  };
}

/** Volume dependencies over the scene's bridge that record what they are asked. */
function volumeDependenciesOf(
  scene: Scene,
  bridge: CliBridge,
): VolumeConnectDependencies {
  return {
    fileUriText: posixPath => `file://${posixPath}`,
    externalConfiguration: url => Promise.resolve(scene.derived[url]),
    bootstrapSettings: () => scene.bootstrapSettings,
    buildContext: () => {
      scene.volumeCalls.push('buildContext');
      return Promise.resolve({
        folder: '/ctx',
        dispose: () => Promise.resolve(),
      });
    },
    contextSources: () => ({
      dockerfile: '/ext/Dockerfile',
      cliFolder: '/ext/cli',
      preload: '/ext/preload.js',
    }),
    rewriteFor: () => text => text,
    typed: payload => {
      scene.volumeCalls.push(`typed ${payload.slice(0, 8)}`);
      return scene.typedSource;
    },
    clearTyped: () => {
      scene.volumeCalls.push('clearTyped');
      return Promise.resolve();
    },
    template: () => {
      scene.volumeCalls.push('template');
      return scene.templateRecorded;
    },
    clearTemplate: () => {
      scene.volumeCalls.push('clearTemplate');
      return Promise.resolve();
    },
    bootstrapCli: (channel, nodeFound) => {
      scene.volumeCalls.push(
        `bootstrapCli ${channel.identity()} ${String(nodeFound)}`,
      );
      return Promise.resolve(scene.bootstrapCli);
    },
    bootstrapBridge: (bootstrap, placedCli, workspace, environment, engine) => {
      scene.volumeCalls.push(
        `bootstrapBridge ${bootstrap} ${placedCli.node} ${workspace.workspaceFolder} ${engine.dockerPath}`,
      );
      scene.bridgePorts.push(engine.ports);
      return bridge;
    },
    hostBridge: (configText, workspace) => {
      scene.volumeCalls.push(
        `hostBridge ${configText} ${workspace.workspaceMount}`,
      );
      return bridge;
    },
    recoveryPicked: volumeName => scene.recoveryPicks.includes(volumeName),
    recoveryConfigFile: volumeName =>
      `/tmp/recovery/${volumeName}/.devcontainer.json`,
    recoveryImageTag: () => Promise.resolve('vsc-0.0.0-recovery'),
    writeRecoveryFile: (file, text) => {
      scene.volumeCalls.push(
        `writeRecoveryFile ${file} ${String(text.length)}`,
      );
      return Promise.resolve();
    },
    standIn: () => {
      scene.volumeCalls.push('standIn');
      return Promise.resolve({
        folder: '/tmp/stand-in',
        dispose: () => {
          scene.volumeCalls.push('standIn disposed');
          return Promise.resolve();
        },
      });
    },
    exploreDefinition: image => {
      scene.volumeCalls.push(
        image === '' ? 'exploreDefinition' : `exploreDefinition ${image}`,
      );
      return Promise.resolve({
        folder: '/t/inspect-volume/1',
        configFile: '/t/inspect-volume/1/.devcontainer/devcontainer.json',
        text: '{}',
      });
    },
    deepenStallMilliseconds: 120_000,
    showShallow: repository => {
      scene.volumeCalls.push(`showShallow ${repository}`);
    },
    consent: () => {
      scene.volumeCalls.push('consent');
      return Promise.resolve(scene.consentGiven);
    },
    addConfiguration: (bootstrap, folder) => {
      scene.volumeCalls.push(`addConfiguration ${bootstrap} ${folder}`);
      return Promise.resolve('written');
    },
    copyConfiguration: (bootstrap, external) => {
      scene.volumeCalls.push(`copyConfiguration ${bootstrap} ${external.file}`);
      return Promise.resolve({
        file: '/tmp/external-configuration/.devcontainer/devcontainer.json',
      });
    },
  };
}

/** The connector over fakes, and the knobs that steer them. */
export function sceneOf(
  overrides: Partial<Pick<Scene, 'dockerPath'>> = {},
  options: {
    volumes?: boolean;
    attached?: boolean;
    pods?: EngineHost;
    apple?: EngineHost;
    /** The WSL engine hosts, made over the scene's own CLI bridge. */
    wslHosts?: (bridge: CliBridge) => WslConnectDependencies;
    /** The SSH side, made over the scene's own engine and CLI bridge. */
    sshHosts?: (
      engine: EngineHost,
      bridge: CliBridge,
    ) => SshConnectDependencies;
    clientPlatform?: string;
    /** The platform and the program search of the resolve-time check, the editor's machine's own. */
    preflight?: Pick<PreflightDependencies, 'platform' | 'programSearch'>;
  } = {},
): Scene {
  const sink = new MemorySink();
  const scene: Scene = {
    connector: undefined as unknown as ContainerConnector,
    folderExists: true,
    configurationExists: true,
    candidates: [],
    attemptsBegun: 0,
    engineCalls: [],
    engineFiles: [],
    bridgePorts: [],
    cliEnvironments: [],
    inspect: {answer: {status: 'running', startedAt: '2026-10-14T10:00:00Z'}},
    version: {status: 0, stderr: ''},
    prepared: [],
    files: new MemoryFiles(),
    intentError: undefined,
    retryStore: undefined,
    trustStore: {},
    trustWriteError: undefined,
    retryError: undefined,
    configurationReads: [],
    serverRequests: [],
    relayRequests: [],
    relays: [],
    stopped: 0,
    lifecycleRuns: [],
    backgroundDotfiles: [],
    callsBeforeBlocking: [],
    adoptedStages: [],
    attachConfig: undefined,
    lifecycleBridges: [],
    attachedRuns: [],
    copySteps: [],
    blockingResult: {kind: 'done'},
    markerInspect: '"2026-11-12T00:00:00.5Z"\n["PATH=/bin"]',
    markersRan: false,
    markerScripts: [],
    waylandScripts: [],
    waylandFolder: '/tmp/user/1000',
    waylandStatus: 0,
    relayKinds: [],
    hostAgentPath: undefined,
    hostKnownHosts: undefined,
    hostDockerConfiguration: undefined,
    uuid: '3526aaa4-84e7-483c-9907-b150715f1e47',
    dockerChecks: 0,
    dockerStatus: 0,
    dockerHome: '/home/node',
    dockerConfigFile: undefined,
    dockerReadStatus: 0,
    dockerHelperStatus: 0,
    dockerFileStatus: 0,
    dockerScripts: [],
    gpgStatus: 3,
    gpgSocket: '/home/node/.gnupg/S.gpg-agent',
    gpgHome: '/home/node/.gnupg',
    gpgKeyboxdSocket: undefined,
    hostKeyboxd: false,
    keyboxdKindsAsked: [],
    containerGnupg: [],
    hostKeysText: undefined,
    hostKeysAsked: 0,
    gpgImportStatus: 0,
    gpgImports: [],
    gpgOrder: [],
    gpgAsks: 0,
    gpgCopyStatus: 0,
    gpgCopies: [],
    hostKeyring: [],
    gpgKindsAsked: [],
    gpgKindHosts: [],
    keyboxdKindHosts: [],
    gpgLaunch: {kind: 'launched'},
    gpgLaunches: 0,
    relayKindsAsked: [],
    displayMounts: [],
    displayMountsAsked: [],
    names: 0,
    relayHostRequests: [],
    relayHostStart: {
      kind: 'started',
      host: {variables: {}, kinds: [], dispose: () => undefined},
    },
    relayHostsEnded: 0,
    relayHostHold: undefined,
    userIdReads: 0,
    revealed: 0,
    shutdownSent: [],
    registerAnswer: () => Promise.resolve(),
    clockNow: 0,
    readsAtShutdown: [],
    engineCallsAtShutdown: [],
    metadata: '',
    published: 'null',
    sink,
    outcome: READY,
    steps: [],
    cliEvents: [],
    windowRoot: undefined,
    hostFiles: new Map(),
    configuration: {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    },
    server: STARTED_SERVER,
    phasesOfServer: ['installing', 'startingServer'],
    percentsOfServer: [],
    relayOutcome: 'open',
    dockerPath: 'docker',
    cacheVolumeInspect: undefined,
    workspaceMountConsistency: undefined,
    gpuAvailability: undefined,
    mountGitWorktreeCommonDir: undefined,
    defaultFeatures: undefined,
    lockfile: undefined,
    defaultExtensions: undefined,
    personalization: {
      copyGitConfig: undefined,
      deprecatedCopyGitConfig: undefined,
      dockerCredentialHelper: undefined,
      gitCredentialHelperConfigLocation: undefined,
      deprecatedGitCredentialHelperConfigLocation: undefined,
      dotfilesRepository: undefined,
      dotfilesInstallCommand: undefined,
      dotfilesTargetPath: undefined,
    },
    machineSettingsFile: '',
    machineReads: [],
    helperScripts: [],
    systemHelperStatus: 0,
    clientStatus: 0,
    globalScripts: [],
    safeScripts: [],
    safeHold: undefined,
    safeGit: {status: 0, text: '/workspaces/work'},
    mountsText: '[]',
    ownerText: 'owner=1000 user=1000',
    safeRootCalls: [],
    globalHelperStatus: 0,
    personalize: () => Promise.resolve(),
    hostConfigAsked: 0,
    hostSourcesFail: false,
    hostMainUnreadable: false,
    copyScripts: [],
    knownHostsScripts: [],
    copyEnvironments: [],
    remoteUserId: '1000',
    remoteGroups: '1000 27',
    machineReadStatus: 0,
    killStatuses: [],
    killScripts: [],
    probe: process => {
      process.print(PROBE_OUTPUT);
      process.exit(0);
    },
    probeScripts: [],
    relayGate: undefined,
    trusted: true,
    trustAnswer: true,
    trustCalls: [],
    declinedHeld: false,
    declinedFails: false,
    setupAgains: 0,
    atTrust: undefined,
    timerDelays: [],
    timers: [],
    bootstrapAnswer: () => undefined,
    bootstrapSettings: {
      image: '',
      pull: false,
      socketPath: '/var/run/docker.sock',
    },
    volumeCalls: [],
    typedSource: true,
    templateRecorded: false,
    recoveryPicks: [],
    derived: {},
    consentGiven: true,
    bootstrapCli: {
      kind: 'placed',
      placedCli: {
        node: '/root/.server/node',
        entry: '/root/cli/devcontainer.js',
        preload: '/root/cli/cli-preload.js',
        editorModules: ['/root/.server/node_modules'],
      },
    },
    backgroundStages: [],
    setUpResult: {kind: 'setUp', mergedConfiguration: {}},
    setUps: [],
    attachedIds: {},
    attachPicks: [],
    confirmations: 0,
    confirmAnswer: true,
    ...overrides,
  };
  const kills = fakeEngine(
    ...Array.from({length: 24}, (): SpawnPlan => async process => {
      await process.stdinEnded;
      const script = process.stdin().toString('utf8');
      if (script.includes('remote-oss-env-probe-begin')) {
        scene.probeScripts.push(script);
        await scene.probe(process);
        return;
      }
      if (script.includes('echo "home=$home"')) {
        scene.copyScripts.push(script);
        scene.copyEnvironments.push(
          `${process.argv.join(' ')} ${JSON.stringify(process.environment)}`,
        );
        process.print('home=/home/node\ngit=1\n');
        process.exit(0);
        return;
      }
      if (script.includes('put() {')) {
        scene.copyScripts.push(script);
        process.print('wrote main\n');
        process.exit(0);
        return;
      }
      if (script.includes('target="$home/.ssh/known_hosts"')) {
        scene.knownHostsScripts.push(script);
        process.exit(0);
        return;
      }
      if (script.trim() === 'id -u && id -G') {
        scene.userIdReads += 1;
        process.print(`${scene.remoteUserId}\n${scene.remoteGroups}\n`);
        process.exit(0);
        return;
      }
      if (script.includes('rev-parse --show-toplevel')) {
        scene.safeScripts.push(
          `${script}\n${process.argv.join(' ')} ${JSON.stringify(process.environment)}`,
        );
        await scene.safeHold?.();
        process.print(`${scene.safeGit.text}\n`);
        process.exit(scene.safeGit.status);
        return;
      }
      if (script.includes('git config --global --replace-all')) {
        scene.globalScripts.push(
          `${script}\n${process.argv.join(' ')} ${JSON.stringify(process.environment)}`,
        );
        process.exit(scene.globalHelperStatus);
        return;
      }
      if (script.includes('WAYLAND_TARGET')) {
        scene.waylandScripts.push(script);
        process.print(`${scene.waylandFolder}\n`);
        process.exit(scene.waylandStatus);
        return;
      }
      if (script.includes('git config --system')) {
        scene.helperScripts.push(script);
        process.exit(scene.systemHelperStatus);
        return;
      }
      if (script.includes('gpgconf --list-dirs agent-socket')) {
        scene.gpgAsks += 1;
        if (scene.gpgStatus === 0) {
          process.print(`socket ${scene.gpgSocket}\nhome ${scene.gpgHome}\n`);
          if (scene.gpgKeyboxdSocket !== undefined) {
            process.print(`keyboxd ${scene.gpgKeyboxdSocket}\n`);
          }
        }
        process.exit(scene.gpgStatus);
        return;
      }
      if (script.includes('public-keys.d/pubring.db')) {
        scene.gpgOrder.push('read');
        for (const line of scene.containerGnupg) {
          process.print(`${line}\n`);
        }
        process.exit(0);
        return;
      }
      if (script.includes('gpg --homedir')) {
        scene.gpgOrder.push('import');
        scene.gpgImports.push(
          `${process.argv.join(' ')} ${JSON.stringify(process.environment)}\n${script}`,
        );
        process.exit(scene.gpgImportStatus);
        return;
      }
      if (script.includes('REMOTE_OSS_GPG_FILE')) {
        scene.gpgOrder.push(
          `copy ${/"REMOTE_OSS_GPG_FILE":"([^"]+)"/u.exec(JSON.stringify(process.environment))?.[1] ?? ''}`,
        );
      }
      if (script.includes('REMOTE_OSS_GPG_HOME')) {
        scene.gpgCopies.push(
          `${process.argv.join(' ')} ${JSON.stringify(process.environment)}\n${script}`,
        );
        process.exit(scene.gpgCopyStatus);
        return;
      }
      if (script.trim() === 'command -v docker >/dev/null 2>&1') {
        scene.dockerChecks += 1;
        process.exit(scene.dockerStatus);
        return;
      }
      if (script.trim() === 'printf "%s\\n" "$HOME"') {
        process.print(`${scene.dockerHome}\n`);
        process.exit(0);
        return;
      }
      if (
        script.includes('echo file:present') &&
        script.includes('.docker/config.json')
      ) {
        if (scene.dockerConfigFile !== undefined) {
          process.print(
            `file:present\n${Buffer.from(scene.dockerConfigFile, 'utf8').toString('base64')}\n`,
          );
        }
        process.exit(scene.dockerReadStatus);
        return;
      }
      if (
        script.includes('cat > "$REMOTE_OSS_HELPER.part"') ||
        script.includes('cat > "$REMOTE_OSS_FILE"')
      ) {
        scene.dockerScripts.push(
          `${process.argv.join(' ')} ${JSON.stringify(process.environment)}\n${script}`,
        );
        process.exit(
          script.includes('REMOTE_OSS_HELPER')
            ? scene.dockerHelperStatus
            : scene.dockerFileStatus,
        );
        return;
      }
      if (script.includes('relay-ipc-')) {
        scene.helperScripts.push(script);
        process.exit(scene.clientStatus);
        return;
      }
      if (script.includes('Machine/settings.json')) {
        scene.machineReads.push(script);
        process.print(
          `${Buffer.from(scene.machineSettingsFile, 'utf8').toString('base64')}\n`,
        );
        process.exit(scene.machineReadStatus);
        return;
      }
      if (script.includes('markers:ran')) {
        scene.markerScripts.push(script);
        if (scene.markersRan) {
          process.print('markers:ran\n');
        }
        process.exit(0);
        return;
      }
      scene.killScripts.push(script);
      process.exit(scene.killStatuses.shift() ?? 0);
    }),
  );
  function runAnswer(argv: readonly string[]): EngineRunOutcome {
    const bootstrapAnswer = scene.bootstrapAnswer(argv);
    if (bootstrapAnswer !== undefined) {
      return bootstrapAnswer;
    }
    if (
      argv[0] === 'inspect' &&
      argv.includes(markerInspectArguments('')[4] ?? '')
    ) {
      return scene.markerInspect === 'fails'
        ? {
            kind: 'ran',
            status: 1,
            stdout: '',
            stderr: 'Error: No such container',
          }
        : {kind: 'ran', status: 0, stdout: scene.markerInspect, stderr: ''};
    }
    if (argv[0] === 'inspect' && argv[2] === '{{json .Mounts}}') {
      return {kind: 'ran', status: 0, stdout: scene.mountsText, stderr: ''};
    }
    if ((argv[0] === '-c' && argv[2] === 'sh') || argv[0] === '-NoProfile') {
      return {
        kind: 'ran',
        status: 0,
        stdout: `${scene.ownerText}\n`,
        stderr: '',
      };
    }
    if (
      argv[0] === 'exec' &&
      argv[2] === 'root' &&
      argv.includes('safe.directory')
    ) {
      scene.safeRootCalls.push([...argv]);
      return {
        kind: 'ran',
        status: argv.includes('--add') ? 0 : 1,
        stdout: '',
        stderr: '',
      };
    }
    if (argv[0] === 'version') {
      return {
        kind: 'ran',
        status: scene.version.status,
        stdout: '',
        stderr: scene.version.stderr,
      };
    }
    if (argv[0] === 'inspect' && argv[4] === metadataArguments('')[4]) {
      return scene.metadata === 'fails'
        ? {
            kind: 'ran',
            status: 1,
            stdout: '',
            stderr: 'Error: No such container',
          }
        : {kind: 'ran', status: 0, stdout: `${scene.metadata}\n`, stderr: ''};
    }
    if (
      argv[0] === 'inspect' &&
      argv[4] === '{{json .NetworkSettings.Ports}}'
    ) {
      if (scene.published === 'unreachable') {
        return {kind: 'failed', detail: 'spawn docker ENOENT'};
      }
      return scene.published === 'fails'
        ? {
            kind: 'ran',
            status: 1,
            stdout: '',
            stderr: 'Error: No such container',
          }
        : {kind: 'ran', status: 0, stdout: `${scene.published}\n`, stderr: ''};
    }
    const {answer} = scene.inspect;
    if (answer === 'unreachable') {
      return {kind: 'failed', detail: 'spawn docker ENOENT'};
    }
    if (answer === 'missing') {
      return {
        kind: 'ran',
        status: 1,
        stdout: '',
        stderr: 'Error: No such container: c1',
      };
    }
    if (answer === 'refused') {
      return {
        kind: 'ran',
        status: 1,
        stdout: '',
        stderr: 'Cannot connect to the Docker daemon',
      };
    }
    if (answer === 'incomplete') {
      return {
        kind: 'ran',
        status: 0,
        stdout: '{"Status":"running"}',
        stderr: '',
      };
    }
    if (answer === 'garbled') {
      return {kind: 'ran', status: 0, stdout: 'not json', stderr: ''};
    }
    return {
      kind: 'ran',
      status: 0,
      stdout: JSON.stringify({
        Status: answer.status,
        StartedAt: answer.startedAt,
      }),
      stderr: '',
    };
  }
  const engine: EngineHost = {
    run: (argv, input, options: EngineOptions) => {
      scene.engineCalls.push({argv, environment: options.environment});
      return Promise.resolve(runAnswer(argv));
    },
    spawn: (argv, options) => {
      scene.engineCalls.push({argv, environment: options.environment});
      if (argv.includes('--progress')) {
        return Promise.resolve(spawnedFrom(runAnswer(argv)));
      }
      return kills.spawn(argv, options);
    },
  };
  const bridge: CliBridge = {
    onClient: true,
    // eslint-disable-next-line id-length -- the bridge's method is named up
    up: () => Promise.reject(new Error('the connector never runs up')),
    runUserCommands: () =>
      Promise.reject(new Error('the connector never runs user commands')),
    readConfiguration: (target, containerId, onEvent) => {
      scene.configurationReads.push({target, containerId});
      for (const event of scene.cliEvents) {
        onEvent(event);
      }
      return typeof scene.configuration === 'function'
        ? scene.configuration()
        : Promise.resolve(scene.configuration);
    },
    setUp: target => {
      scene.setUps.push(target.containerId);
      return Promise.resolve(scene.setUpResult);
    },
    runAttachedUserCommands: target => {
      scene.attachedRuns.push(target);
      return Promise.resolve({kind: 'done'});
    },
    applyTemplate: () =>
      Promise.reject(new Error('the connector never applies a template')),
    outdated: () =>
      Promise.reject(new Error('the connector never checks versions')),
    templateMetadata: () =>
      Promise.reject(new Error('the connector never reads template metadata')),
  };
  const lifecycle: ContainerLifecycle = {
    prepare: async (request, onStep, onCliEvent) => {
      scene.prepared.push(request);
      for (const step of scene.steps) {
        onStep(step);
      }
      for (const event of scene.cliEvents) {
        onCliEvent(event);
      }
      return typeof scene.outcome === 'function'
        ? scene.outcome()
        : scene.outcome;
    },
    adopt: (containerId, target, onCliEvent, postStartStage) => {
      scene.lifecycleRuns.push(`adopt ${containerId}`);
      scene.adoptedStages.push(postStartStage);
    },
    runBlocking: remoteEnvironment => {
      scene.callsBeforeBlocking.push(scene.engineCalls.length);
      scene.lifecycleRuns.push(`blocking ${JSON.stringify(remoteEnvironment)}`);
      return Promise.resolve(scene.blockingResult);
    },
    startBackground: (remoteEnvironment, personalize, dotfiles) => {
      scene.lifecycleRuns.push(
        `background ${JSON.stringify(remoteEnvironment)}`,
      );
      scene.backgroundDotfiles.push(dotfiles);
      scene.personalize = personalize;
    },
    stopBackground: () => {
      scene.stopped += 1;
    },
  };
  /** The profile's picks and the attach warning, which the scene records and answers. */
  const gate = {
    picks: {
      includes: (key: string) => scene.attachPicks.includes(key),
      record: (key: string) => {
        scene.attachPicks.push(key);
        return Promise.resolve();
      },
    },
    confirm: () => {
      scene.confirmations += 1;
      return Promise.resolve(scene.confirmAnswer);
    },
  };
  let connections = 0;
  const dependencies: ContainerConnectorDependencies = {
    noEngineProgram: noEngineProgramOf(FIXTURE_STORAGE),
    clientPlatform: options.clientPlatform ?? 'linux',
    programSearch: DOCKER_ON_PATH,
    ...(options.wslHosts === undefined
      ? {}
      : {wslHosts: options.wslHosts(bridge)}),
    ...(options.sshHosts === undefined
      ? {}
      : {sshHosts: options.sshHosts(engine, bridge)}),
    windowRoot: () => scene.windowRoot,
    readHostText: file => Promise.resolve(scene.hostFiles.get(file)),
    pathExists: place =>
      Promise.resolve(
        place.endsWith('.json')
          ? scene.configurationExists
          : scene.folderExists,
      ),
    discoverConfigurations: () => Promise.resolve(scene.candidates),
    shutdown: {
      send: request => {
        scene.shutdownSent.push(request);
        scene.readsAtShutdown.push(scene.configurationReads.length);
        scene.engineCallsAtShutdown.push(scene.engineCalls.length);
        return request.type === 'register'
          ? scene.registerAnswer()
          : Promise.resolve();
      },
    },
    newConnectionId: () => {
      connections += 1;
      return `connection-${String(connections)}`;
    },
    engineFor: file => {
      if (file !== 'sh') {
        scene.engineFiles.push(file);
      }
      return engine;
    },
    cliFor: environment => {
      scene.cliEnvironments.push(environment);
      return bridge;
    },
    lifecycleFor: (lifecycleEngine, lifecycleBridge, presenter, stage) => {
      scene.backgroundStages.push(stage);
      scene.lifecycleBridges.push(lifecycleBridge);
      return lifecycle;
    },
    ...(options.pods === undefined
      ? {}
      : {pods: {...gate, kubectl: options.pods}}),
    ...(options.apple === undefined
      ? {}
      : {apple: {...gate, container: options.apple}}),
    ...(options.volumes === true
      ? {volumes: volumeDependenciesOf(scene, bridge)}
      : {}),
    ...(options.attached === true
      ? {
          attached: {
            ...gate,
            record: {
              read: payload => scene.attachedIds[payload],
              write: (payload, containerId) => {
                scene.attachedIds[payload] = containerId;
                return Promise.resolve();
              },
            },
            configFileOf: () => Promise.resolve(scene.attachConfig?.file),
            readConfig: () => Promise.resolve(scene.attachConfig?.text),
            withCopyOf: text => async lifecycleRun => {
              scene.copySteps.push(`copy ${text}`);
              try {
                return await lifecycleRun(ATTACH_RUN_COPY);
              } finally {
                scene.copySteps.push('removed');
              }
            },
          },
        }
      : {}),
    lifecyclePresenter: {
      output: () => undefined,
      backgroundStarted: () => undefined,
      ended: () => undefined,
      attachStdin: () => undefined,
      terminalSize: () => ({rows: 24, columns: 80}),
    },
    settings: () => ({
      dockerPath: scene.dockerPath,
      serverDownloadBaseUrl: undefined,
      serverDownloadFolder: undefined,
      serverDownloadRedirectHosts: undefined,
      defaultFeatures: scene.defaultFeatures,
      lockfile: scene.lockfile,
      cacheVolume: () =>
        cacheVolumeOf(
          readSetting(
            {
              inspectSetting: () => ({
                defaultValue: true,
                ...scene.cacheVolumeInspect,
              }),
            },
            settings.cacheVolume,
          ),
        ),
      workspaceMountConsistency: scene.workspaceMountConsistency,
      gpuAvailability: scene.gpuAvailability,
      mountGitWorktreeCommonDir: scene.mountGitWorktreeCommonDir,
      defaultExtensions: scene.defaultExtensions,
      personalization: scene.personalization,
    }),
    preflight: {
      platform: 'linux',
      logger: createLogger(sink, {minimumLevel: () => 'debug'}),
      searchPath: () => '/usr/bin',
      clock: () => scene.clockNow,
      setTimer: (milliseconds, callback) => {
        scene.timerDelays.push(milliseconds);
        scene.timers.push(callback);
        return () => {
          scene.timers = scene.timers.filter(each => each !== callback);
        };
      },
      translate: template => template,
      dialogs: silentDialogs(),
      ...options.preflight,
    },
    get editorEnvironment() {
      return {
        HOME: '/home/u',
        GITHUB_TOKEN: 's3cr3t-token',
      };
    },
    intents: {
      ...rebuildHandoffsOn(scene.files),
      store: {
        ...rebuildHandoffsOn(scene.files).store,
        take: key => {
          if (scene.intentError !== undefined) {
            throw scene.intentError;
          }
          return rebuildHandoffsOn(scene.files).store.take(key);
        },
      },
    },
    pausedRetries: {
      get: () => {
        if (scene.retryError !== undefined) {
          throw scene.retryError;
        }
        return scene.retryStore;
      },
      update: (key, value) => {
        scene.retryStore = value;
        return Promise.resolve();
      },
    },
    trustedContainers: {
      get: key => scene.trustStore[key],
      update: (key, value) => {
        if (scene.trustWriteError !== undefined) {
          return Promise.reject(scene.trustWriteError);
        }
        scene.trustStore[key] = value;
        return Promise.resolve();
      },
    },
    trust: {
      isTrusted: () => {
        scene.trustCalls.push('isTrusted');
        return scene.trusted;
      },
      request: message => {
        scene.atTrust = {
          reads: scene.configurationReads.length,
          engineCalls: scene.engineCalls.length,
        };
        scene.trustCalls.push(`request ${message}`);
        const {trustAnswer} = scene;
        if (typeof trustAnswer === 'function') {
          return trustAnswer();
        }
        return typeof trustAnswer === 'boolean'
          ? Promise.resolve(trustAnswer)
          : Promise.reject(trustAnswer);
      },
    },
    trustNeeds: {
      translate: template => template,
      logger: createLogger(sink, {minimumLevel: () => 'debug'}),
      setupAgain: () => {
        scene.setupAgains += 1;
        return Promise.resolve();
      },
    },
    showDeclined: (message, detail) => {
      scene.trustCalls.push(`showDeclined ${message} | ${detail}`);
      if (scene.declinedHeld) {
        return new Promise<void>(() => undefined);
      }
      return scene.declinedFails
        ? Promise.reject(new Error('the modal failed'))
        : Promise.resolve();
    },
    beginAttempt: () => {
      scene.attemptsBegun += 1;
    },
    reopenLocally: hostPath => {
      scene.trustCalls.push(`reopenLocally ${hostPath}`);
      return Promise.resolve();
    },
    relayKinds: containerEnv => {
      scene.relayKindsAsked.push(containerEnv);
      return scene.relayKinds;
    },
    displayMounts: engineLocal => {
      scene.displayMountsAsked.push(engineLocal);
      return scene.displayMounts;
    },
    credentialRelayKind: () => IPC_KIND,
    hostKnownHosts: () => Promise.resolve(scene.hostKnownHosts),
    agentRelay: () => ({kind: AGENT_KIND, hostAgentPath: scene.hostAgentPath}),
    randomName: () => `n${String((scene.names += 1))}`,
    randomUuid: () => scene.uuid,
    hostDockerConfiguration: () =>
      Promise.resolve(scene.hostDockerConfiguration),
    gpgRelayKind: (socketPath, sshGnupg) => {
      scene.gpgKindsAsked.push(socketPath);
      scene.gpgKindHosts.push(sshGnupg);
      return {
        kind: 'gpg',
        variables: () => ({}),
        exactPath: socketPath,
        connect: () => Promise.reject(new Error('no host agent in a row')),
      };
    },
    hostKeys: () => {
      scene.hostKeysAsked += 1;
      return Promise.resolve(scene.hostKeysText);
    },
    keyboxdRelayKind: (socketPath, sshGnupg) => {
      scene.keyboxdKindsAsked.push(socketPath);
      scene.keyboxdKindHosts.push(sshGnupg);
      return {
        kind: 'keyboxd',
        variables: () => ({}),
        exactPath: socketPath,
        connect: () => Promise.reject(new Error('no host keyboxd in a row')),
      };
    },
    launchGpgAgent: () => {
      scene.gpgLaunches += 1;
      scene.lifecycleRuns.push('gpg launch');
      return Promise.resolve(scene.gpgLaunch);
    },
    hostKeyring: () =>
      Promise.resolve({keyboxd: scene.hostKeyboxd, files: scene.hostKeyring}),
    hostGitConfig: () => {
      scene.hostConfigAsked += 1;
      return {
        home: '/host/home',
        windows: false,
        sources: () => {
          if (scene.hostSourcesFail) {
            return Promise.reject(new Error('the host files are gone'));
          }
          if (scene.hostMainUnreadable) {
            return Promise.resolve({
              main: {
                kind: 'unreadable' as const,
                file: '/host/home/.gitconfig',
                detail: 'EACCES',
              },
              xdgFile: {kind: 'absent' as const},
            });
          }
          return Promise.resolve({
            main: {
              kind: 'read' as const,
              file: '/host/home/.gitconfig',
              bytes: Buffer.from(
                '[user]\n\tname = A\n[core]\n\teditor = vim\n',
              ),
            },
            xdgFile: {kind: 'absent' as const},
          });
        },
        allowedSignersFile: () => Promise.resolve(undefined),
        readAllowList: () => Promise.resolve(undefined),
      };
    },
    startRelayHost: async request => {
      scene.relayHostRequests.push(request);
      scene.lifecycleRuns.push('relay host');
      await scene.relayHostHold;
      const start = scene.relayHostStart;
      return Promise.resolve(
        start.kind === 'failed'
          ? start
          : {
              kind: 'started',
              host: {
                variables: start.host.variables,
                kinds: start.host.kinds,
                dispose: () => {
                  scene.relayHostsEnded += 1;
                },
              },
            },
      );
    },
    runServer: async request => {
      scene.serverRequests.push(request);
      // As the steps do: the install phase before the files, the start's phase only when the server is launched.
      if (scene.phasesOfServer.includes('installing')) {
        request.onPhase('installing');
      }
      for (const percent of scene.percentsOfServer) {
        request.onDownloadPercent(percent);
      }
      scene.lifecycleRuns.push('server files');
      const beforeStart = await request.beforeStart?.({
        nodePath: '/home/node/.server/bin/abc/node',
        dataFolder: '/home/node/.server',
      });
      if (beforeStart !== undefined) {
        return {kind: 'failed', failure: beforeStart};
      }
      if (scene.phasesOfServer.includes('startingServer')) {
        request.onPhase('startingServer');
      }
      scene.lifecycleRuns.push('server start');
      return typeof scene.server === 'function' ? scene.server() : scene.server;
    },
    openRelay: async (request: RelayRequest) => {
      scene.relayRequests.push(request);
      await scene.relayGate?.();
      if (scene.relayOutcome !== 'open') {
        return Promise.resolve({
          kind: 'failed' as const,
          failure: scene.relayOutcome,
        });
      }
      const record = {
        closed: 0,
        failListeners: [] as Array<() => void>,
        hostPort: 41000 + scene.relays.length,
      };
      scene.relays.push(record);
      const relay: OpenRelay = {
        kind: 'open',
        hostPort: record.hostPort,
        close: () => {
          record.closed += 1;
        },
        onClosed: listener => {
          record.failListeners.push(listener);
        },
      };
      return Promise.resolve(relay);
    },
    clock: (() => {
      let now = 0;
      return () => {
        now += 25;
        return now;
      };
    })(),
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    revealLog: () => {
      scene.revealed += 1;
    },
  };
  scene.connector = containerConnectorOf(dependencies);
  return scene;
}

/** Leaves a no-cache rebuild intent for the payload, as the reload of a rebuild command does. */
export async function leaveRebuildIntent(
  scene: Scene,
  payload: string,
): Promise<void> {
  await storeRebuildIntent(rebuildHandoffsOn(scene.files), payload, {
    buildNoCache: true,
  });
}

/**
 * Connects `scene` to `payload` with the helper's answer to its register held, runs `beforeAnswer`, gives the answer,
 * and gives how many containers were prepared before the answer came and once the connect was over.
 */
export async function preparedAroundRegister(
  scene: Scene,
  payload: string,
  beforeAnswer: () => void = () => undefined,
): Promise<[number, number]> {
  const answer = {give: (): void => undefined};
  scene.registerAnswer = () =>
    new Promise<void>(resolve => {
      answer.give = resolve;
    });
  const connecting = scene.connector.connect(inputOf(payload));
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise(setImmediate);
  }
  const before = scene.prepared.length;
  beforeAnswer();
  answer.give();
  await connecting;
  return [before, scene.prepared.length];
}

/** Connects the scene's connector with the standard input and returns the connection that came. */
export async function connected(scene: Scene) {
  const result = await scene.connector.connect(inputOf(PAYLOAD));
  if (!('connectionToken' in result)) {
    throw new Error(`the connect failed: ${JSON.stringify(result)}`);
  }
  return result;
}

/** The lines the connector logged at `level`, as their messages. */
export function loggedAt(scene: Scene, level: string): string[] {
  return scene.sink.lines
    .filter(line => line.level === level)
    .map(line => line.message);
}
