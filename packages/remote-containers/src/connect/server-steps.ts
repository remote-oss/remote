/**
 * @fileoverview The server of a connection over the container's channel: the probe, the plan with the archive
 * resolution, the licence gate, the transfer with one more try, and the start. One run makes one connection's steps,
 * so the tree the scripts share is decided once.
 */

import type {Failed} from 'lib-authority';
import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {
  type ArchiveResolution,
  type LicenceFacts,
  OVERRIDE_POLICIES,
  type OverridePolicy,
  type OverrideValue,
  type ProductProfile,
  resolveServerArchive,
  serverDataFolderNameOrDefault,
  userRedirectHosts,
} from 'lib-product';
import {settings} from '../identifiers.generated.ts';
import {
  type AcceptanceStore,
  addressForLog,
  archiveKeyOf,
  cacheFolders,
  CLIENT_DOWNLOAD_BOUNDS,
  classifyServerLicence,
  clientArchiveFolder,
  type Clock,
  type ClientFilePort,
  CONTAINERS_POLICY,
  DISCARD_DEADLINE_MILLISECONDS,
  type CredentialsPort,
  type DownloadPort,
  ensureAccepted,
  hostLockLoopOf,
  type LicenceModal,
  type LockWait,
  type KeptArchiveHashes,
  type Plan,
  plan,
  probe,
  type ScriptParameters,
  serverDataFolderOf,
  startOrReuse,
  templatePlatformOf,
  type ProbedHost,
  transfer,
  type TransferFailure,
  unpackDetailOf,
} from 'lib-server';
import {
  folderExistsOver,
  installRelayScript,
  relayScriptPath,
} from '../exec/relay-script.ts';
import {isRecord} from '../extensions/extension-list.ts';
import {withoutRequireLocalPortIn} from '../ports/port-attributes.ts';
import {
  type MachineSettings,
  type MachineSettingsWrite,
  updateMachineSettings,
  writeMachineSettings,
} from '../settings/machine-settings.ts';
import {writeMcpConfiguration} from '../settings/mcp-configuration.ts';
import {
  cancelled,
  noServerSource,
  requirementsNotMet,
  serverFailed,
  containerSetupFailed,
  unsupportedPlatform,
} from './failures.ts';
import {copilotInstructionsText} from '../settings/copilot-instructions.ts';
import {filled} from '../surfaces/filled.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {PREVIEW_TEMPLATES, previewNoteOf} from './preview-note.ts';
import {
  cacheInBackground,
  planExtensions,
  type ExtensionCachePorts,
  GALLERY_QUERY_MILLISECONDS,
} from './extension-cache.ts';
import {prepareVolumeFolders} from './volume-folders.ts';

/** How long the server may take to report its port, in seconds. */
const READY_SECONDS = 15;

/** How long the client's download may take before it ends, in seconds. */
const DOWNLOAD_SECONDS = 30 * 60;

/** How often the host's lock is asked for while another window holds it, and how far apart, in milliseconds. */
const LOCK_ATTEMPTS = 30;
const LOCK_INTERVAL_MILLISECONDS = 1000;

/** The setting where the user adds the hosts a download may be redirected to. */
const REDIRECT_HOSTS_KEY = settings.serverDownloadRedirectHosts.id;

/** What the steps of one connect are made from. */
export interface ServerStepDependencies {
  profile: ProductProfile;
  /** The `remote.serverDownloadBaseUrl` value and the layer it came from, when one is set. */
  override: OverrideValue | undefined;
  /** The value of `remote.serverDownloadFolder`, whatever it is. */
  downloadFolder: unknown;
  /** The user's own value of `remote.serverDownloadRedirectHosts`, whatever it is. */
  redirectHosts: unknown;
  /** The system's temporary folder on the client. */
  temporaryFolder: string;
  /** The cache folder when no setting names one: the user's own, checked; see `client-cache-folder.ts`. */
  defaultCacheFolder: () => string;
  /** Where the kept server archives' hashes are recorded. */
  archiveHashes: KeptArchiveHashes;
  store: AcceptanceStore;
  modal: LicenceModal;
  download: DownloadPort;
  credentials: CredentialsPort;
  files: ClientFilePort;
  clock: Clock;
  newTemporaryToken: () => string;
  /** Posts a query to the product's extension gallery and gives the answer's JSON, or undefined when it gave none. */
  queryGallery: ExtensionCachePorts['queryGallery'];
  ownFile: ExtensionCachePorts['ownFile'];
  /** The text of a client file, or undefined when it can't be read. */
  readText: ExtensionCachePorts['readText'];
  logger: Logger;
  translate: Translate;
}

/** Where the server's files are, once installed: its own `node` and its data folder. */
export interface ServerFiles {
  nodePath: string;
  dataFolder: string;
}

/** What one connect asks of the steps. */
interface ServerRequestBase {
  channel: HostChannel;
  /** The container's channel as root, for the volume's shared folders (contracts §5.2). */
  rootChannel: HostChannel;
  remoteUser: string;
  /** The extensions the server installs when it starts: the new container's list, empty for a container that is reused. */
  defaultExtensions: readonly string[];
  /** Whether this connect created the container, which is when a preview platform is told in the log. */
  created: boolean;
  /** Whether the preview platform is told in the log whether or not this connect created the target. */
  previewNoteAlways?: boolean;
  /**
   * Whether `defaultExtensions` apply only when the remote user's server data folder is not there yet, so that a
   * container that is attached to is given them once for each user.
   */
  extensionsOncePerUser?: boolean;
  /** The server's port range from the configuration's `devPort`: `port-port` for a fixed port, empty for a dynamic one. */
  devPort: string;
  /** The settings to set in the container's machine settings before the server starts. */
  machineSettings: MachineSettings;
  /** The settings to set in the container's machine settings once the declared forwards have settled; none when there are none. */
  lateMachineSettings: MachineSettings;
  /** The merged MCP configuration to write to the container's User/mcp.json before the server starts. */
  mcpConfiguration: Record<string, unknown>;
  onPhase(phase: 'installing' | 'startingServer'): void;
  /** The share of the server archive downloaded so far, from 0 to 100. */
  onDownloadPercent(percent: number): void;
  /**
   * Runs once the server's files are in place and before it starts: the early personalization and the blocking
   * lifecycle commands. A failure it gives ends the steps with it.
   */
  beforeStart?: (server: ServerFiles) => Promise<Failed | undefined>;
  cancellation: AbortSignal;
}

/**
 * What one connect asks of the steps: a connect whose container mounts the `vscode` volume names the container's
 * channel as `user`, a `uid:gid`, for the owner of a tree moved aside on it (contracts §5.2); one whose container does
 * not mount the volume has none.
 */
export type ServerRequest = ServerRequestBase &
  (
    | {
        channelAs: (user: string) => HostChannel;
        /** Whether the container mounts the `vscode` volume, so that the server installs into its shared tree. */
        volumeMounted: true;
      }
    | {channelAs?: undefined; volumeMounted: false}
  );

/** The server a connect started or found, and the paths the relay needs. */
export interface StartedContainerServer {
  kind: 'started';
  port: number;
  connectionToken: string;
  processId: number;
  reused: boolean;
  /** The installed server's own `node`. */
  nodePath: string;
  relayPath: string;
  /**
   * The step that caches, for the next container, the extensions no cache held yet; the connector runs it once it
   * holds the connection, with a signal that ends with the connection. None when there is nothing to cache.
   */
  afterReady?: (lifetime: AbortSignal) => Promise<void>;
  /**
   * The steps that keep `requireLocalPort` from core while the declared forwards open; the connector runs them around
   * the forwards, each connect: the restoring puts back what the clearing took out, or, when the file held none, the
   * request's late settings. None when the request has no late settings.
   */
  requireLocalPort?: RequireLocalPortSteps;
}

/** The steps that ended in a failure. */
interface FailedResult {
  kind: 'failed';
  failure: Failed;
}

/** The two writes around the declared forwards: the removal of `requireLocalPort` before them, the full entries after. */
interface RequireLocalPortSteps {
  /** Removes `requireLocalPort` from the port attributes of the machine settings file, when it holds any. */
  clear(cancellation: AbortSignal): Promise<void>;
  /** Sets the request's `lateMachineSettings` in the file. */
  restore(cancellation: AbortSignal): Promise<void>;
}

/** How the steps ended. */
export type ServerResult = StartedContainerServer | FailedResult;

function failedWith(failure: Failed): FailedResult {
  return {kind: 'failed', failure};
}

/** The log text of a transfer that failed: its kind, then what it carries. */
export function transferredDetail(failure: TransferFailure): string {
  switch (failure.kind) {
    case 'scriptFailed':
      return failure.writeFailure === undefined
        ? `scriptFailed (${failure.status})`
        : `scriptFailed (${failure.status}): cannot write ${failure.writeFailure.path}: ${failure.writeFailure.error}`;
    case 'serverDownload':
      return failure.status === undefined
        ? `serverDownload (${failure.cause})`
        : `serverDownload (${failure.cause}, HTTP ${String(failure.status)})`;
    case 'localDownload':
      return `localDownload (${failure.cause}): ${failure.detail}`;
    case 'downloadTimeout':
      return `downloadTimeout (${failure.reason})`;
    case 'verification':
      return `verification (${failure.mismatch})`;
    case 'unpack':
      return unpackDetailOf(failure);
    case 'copy':
    case 'channelFailed':
      return `${failure.kind} (${failure.failure.kind}): ${failure.failure.detail}`;
    case 'retriesExhausted':
      return failure.lockPath === undefined
        ? `retriesExhausted (${String(failure.attempts)} attempts)`
        : `retriesExhausted (${String(failure.attempts)} attempts): lock ${failure.lockPath}`;
    default:
      return failure.kind;
  }
}

/**
 * The log line of a wait for the host's lock by the server `step` (`install` or `start`): an attempt that found it held
 * by another window, or the lock taken after such waits.
 */
export function lockWaitLine(
  step: 'install' | 'start',
  wait: LockWait,
): string {
  const lock = wait.lockPath === undefined ? 'lock' : `lock ${wait.lockPath}`;
  return wait.kind === 'busy'
    ? `the server ${step} waits for the install ${lock} (attempt ${String(wait.attempt)} of ${String(wait.attempts)})`
    : `the server ${step} took the install ${lock} after ${String(wait.attempts)} attempts`;
}

/** The download override's policy of Dev Containers in `policies`; a table without one is a defect. */
export function containersOverridePolicy(
  policies: typeof OVERRIDE_POLICIES = OVERRIDE_POLICIES,
): OverridePolicy {
  const policy = policies['remote-containers'];
  if (policy === undefined) {
    throw new Error(
      'lib-product names no override policy for remote-containers',
    );
  }
  return policy;
}

/** The name an archive is kept under on the client: `<server>-<platform>[-<quality>].tar.gz`, no suffix for stable. */
function archiveNameOf(
  profile: ProductProfile,
  platform: ReturnType<typeof templatePlatformOf>,
): string {
  const suffix = profile.quality === 'stable' ? '' : `-${profile.quality}`;
  return `${profile.serverApplicationName}-${platform.operatingSystem}-${platform.architecture}${suffix}.tar.gz`;
}

/** The parameters of every script of one connect; the tree is the same in all of them but the discovery probe. */
function parametersOf(
  dependencies: ServerStepDependencies,
  request: Pick<InstallRequest, 'remoteUser' | 'installRoot'>,
  installTree: string,
  archiveUrl: string,
): ScriptParameters {
  const {profile} = dependencies;
  return {
    installRoot: request.installRoot ?? '',
    dataFolderName: serverDataFolderNameOrDefault(profile),
    launcher: `bin/${profile.serverApplicationName}`,
    commit: profile.commit,
    archiveUrl,
    archivePath: '',
    removeArchive: false,
    archiveFormat: 'tar.gz',
    epochMilliseconds: dependencies.clock.now(),
    installTree,
    proxy: {http: '', https: ''},
    downloader: {
      useConfigurationFiles: false,
      timeoutSeconds: DOWNLOAD_SECONDS,
    },
    lock: {
      method: 'link',
      inTemporaryFolder: false,
      filePrefix: `remote-lock.${request.remoteUser}`,
    },
    environmentSetup: '',
    installUmask: CONTAINERS_POLICY.installUmask,
    cleanup: CONTAINERS_POLICY.cleanup,
    start: {
      bindHost: '127.0.0.1',
      port: '0',
      licenceAccepted: false,
      graceSeconds: 0,
      extensions: [],
      fileWatcherPollingMilliseconds: 0,
      useHostProxy: false,
      forceDisableUserEnv: false,
      requirementsHelper: false,
      readySeconds: READY_SECONDS,
      socketMode: false,
    },
  };
}

/** Where the client keeps the archive of the server for `platform`: the cache folder of the resolved source, then the archive's name. */
function cachedArchivePathOf(
  dependencies: ServerStepDependencies,
  platform: ReturnType<typeof templatePlatformOf>,
  resolution: Extract<ArchiveResolution, {kind: 'resolved'}>,
): string {
  const {profile} = dependencies;
  return `${clientArchiveFolder(
    cacheRootOf(dependencies),
    profile,
    archiveKeyOf(resolution.step, profile),
  )}/${archiveNameOf(profile, platform)}`;
}

/**
 * The fixed script that checks the server folder `SERVER_FOLDER_1` (the volume's tree, else the home's entry) and removes
 * the folders `SERVER_FOLDER_1` and `SERVER_FOLDER_2` when its `node` cannot run in this container: the server was then
 * installed for another platform, and no other window can use it either. A `node` that runs leaves them, since a start
 * can fail for a reason that is not the folder. It prints `result=kept`, `result=removed` or `result=failed`.
 */
const DROP_SCRIPT = [
  'if "$SERVER_FOLDER_1/node" --version >/dev/null 2>&1; then',
  '  echo result=kept',
  '  exit 0',
  'fi',
  'status=0',
  'for folder in "$SERVER_FOLDER_1" "$SERVER_FOLDER_2"; do',
  '  [ -n "$folder" ] || continue',
  '  rm -rf -- "$folder" || status=1',
  'done',
  'if [ $status = 0 ]; then echo result=removed; else echo result=failed; fi',
  '',
].join('\n');

/**
 * Drops what a server that would not start was installed from, when that was not this connect's own download: the
 * archive in the client's cache, and, when the folder's own `node` cannot run in the container, the server folders (the
 * volume's tree and the home's entry), so that the next connect finds neither and downloads the archive again. It logs
 * each step and never fails the connect.
 */
async function dropInstall(
  channel: HostChannel,
  files: ClientFilePort,
  archivePath: string,
  primaryFolder: string,
  secondaryFolder: string,
  logger: Logger,
  cancellation: AbortSignal,
): Promise<void> {
  if (await files.exists(archivePath)) {
    await files.remove(archivePath);
    logger.info(
      `the cached server archive ${archivePath} was removed: the server didn't start from it`,
    );
  }
  const lines: string[] = [];
  await channel.runScript(
    {
      script: DROP_SCRIPT,
      interpreter: 'posixShell',
      environment: {
        SERVER_FOLDER_1: primaryFolder,
        SERVER_FOLDER_2: secondaryFolder,
      },
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => {
      lines.push(line);
    },
  );
  const result = lines.find(line => line.startsWith('result='));
  const folders = [primaryFolder, secondaryFolder]
    .filter(folder => folder !== '')
    .join(', ');
  logger.info(
    result === 'result=kept'
      ? `the server folders were kept: node runs from ${primaryFolder}`
      : result === 'result=removed'
        ? `the server folders ${folders} were removed: node cannot run from them`
        : `the server folders ${folders} were not all removed`,
  );
}

/** The client's cache root: the setting's folder when it is a non-empty text, else the temporary folder's own one. */
function cacheRootOf(dependencies: ServerStepDependencies): string {
  const {downloadFolder} = dependencies;
  return typeof downloadFolder === 'string' && downloadFolder !== ''
    ? downloadFolder
    : dependencies.defaultCacheFolder();
}

/** The failure of a probe that gave no host. */
function probeFailure(
  outcome: Extract<Awaited<ReturnType<typeof probe>>, {kind: 'failed'}>,
  logger: Logger,
): Failed {
  const {failure} = outcome;
  logger.info(`the probe failed: ${failure.kind}`);
  switch (failure.kind) {
    case 'unsupportedPlatform':
      return unsupportedPlatform('S031', failure.reported);
    case 'unsupportedArch':
      return unsupportedPlatform(
        failure.libc === 'musl' ? 'S031' : 'S359',
        failure.reported,
      );
    case 'channelFailed':
      return failure.failure.kind === 'cancelled'
        ? cancelled()
        : serverFailed();
    default:
      return serverFailed();
  }
}

/** The licence facts of a plan that downloads from `resolution`, else those of a reuse. */
function licenceFactsOf(
  profile: ProductProfile,
  resolution: ArchiveResolution,
  chosen: Plan,
): LicenceFacts {
  const base = {
    serverLicenseEmpty: profile.serverLicense.length === 0,
    updateUrl: profile.updateUrl,
  };
  return chosen.kind === 'download' && resolution.kind === 'resolved'
    ? {...base, step: resolution.step, downloadUrl: chosen.address}
    : {...base, step: 'reuse'};
}

/** What the log says once for a failed first try: the address, the cache path and the reason. */
function retryLine(
  failure: Extract<TransferFailure, {kind: 'localDownload'}>,
  address: string,
  cachePath: string,
): string {
  return `the server download failed (${address}, ${cachePath}): ${failure.detail}; retrying once`;
}

/**
 * Logs each server-download setting that has a value, at every connect: the base URL as its scheme, host and path, and
 * the download folder as written.
 */
function logDownloadSettings(dependencies: ServerStepDependencies): void {
  const {override, downloadFolder, logger} = dependencies;
  const {hosts, ignored} = userRedirectHosts(dependencies.redirectHosts);
  if (ignored.length > 0) {
    logger.warn(
      `${REDIRECT_HOSTS_KEY} ignores ${ignored.join(', ')}: not a host name`,
    );
  }
  if (hosts.length > 0) {
    logger.info(
      `server download: ${REDIRECT_HOSTS_KEY} also allows redirects to ${hosts.join(', ')}`,
    );
  }
  if (override !== undefined) {
    logger.info(
      `remote.serverDownloadBaseUrl = ${addressForLog(override.value)}`,
    );
  }
  if (typeof downloadFolder === 'string' && downloadFolder !== '') {
    logger.info(`remote.serverDownloadFolder = ${downloadFolder}`);
  }
}

/**
 * What the install of the server's files asks of a connect: the host's channel, the user, the phases and the signal,
 * and the folder the host's own server is installed under, empty or absent for the default.
 */
type InstallRequest = Pick<
  ServerRequest,
  'channel' | 'remoteUser' | 'cancellation' | 'onPhase' | 'onDownloadPercent'
> & {installRoot?: string};

/** What the probes found of the host, which the install of the server's files starts from. */
interface FoundHost {
  platform: ReturnType<typeof templatePlatformOf>;
  host: ProbedHost;
  /** The tree the server installs into and links to; empty for an install in the data folder. */
  installTree: string;
  /**
   * The channel as root that installs the tree alone, which the server's start then links to; none when the tree is
   * installed and linked over the request's channel.
   */
  treeChannel?: HostChannel;
  dataFolder: string;
}

/** The server's files in place on the host. */
interface InstalledServerFiles {
  kind: 'installed';
  /** The flag the start gives the server for the licence the user accepted. */
  acceptanceFlag: boolean;
  /** The folder of the server's own `node`. */
  nodeFolder: string;
  /** The archive's place in the client's cache; none for a server that was reused. */
  archivePath: string | undefined;
  /** The home's entry of the server. */
  homeEntry: string;
  /** Whether this connect fetched the archive now, and did not find it in the cache. */
  freshlyDownloaded: boolean;
}

/**
 * Plans where the server's files come from, has the licence accepted, and installs them with no start: a server already
 * on the host is found and nothing is transferred.
 */
async function installServerFiles(
  dependencies: ServerStepDependencies,
  request: InstallRequest,
  found: FoundHost,
): Promise<InstalledServerFiles | FailedResult> {
  const {profile, logger} = dependencies;
  const {cancellation} = request;
  const {platform, host, installTree, treeChannel, dataFolder} = found;
  const policy = containersOverridePolicy();
  const resolution = resolveServerArchive(
    profile,
    platform,
    policy,
    dependencies.override,
    {
      hosts: userRedirectHosts(dependencies.redirectHosts).hosts,
      settingKey: REDIRECT_HOSTS_KEY,
    },
  );
  const planned = plan({
    facts: {
      ...platform,
      homeFolder: host.home,
      existingLayouts: [
        ...(host.treeComplete
          ? [{kind: 'tree' as const, commit: profile.commit, path: installTree}]
          : []),
        ...(host.installed
          ? [
              {
                kind: 'bin' as const,
                commit: profile.commit,
                path: host.installFolder,
              },
            ]
          : []),
      ],
    },
    commit: profile.commit,
    serverDataFolderName: serverDataFolderNameOrDefault(profile),
    launcher: `bin/${profile.serverApplicationName}`,
    installPathSetting: undefined,
    placement: CONTAINERS_POLICY.downloadPlacement,
    useExecServerSetting: false,
    installTree,
    source:
      resolution.kind === 'resolved'
        ? {
            kind: 'resolved',
            address: resolution.address,
            redirect: resolution.redirect,
          }
        : resolution.kind === 'noSource'
          ? {kind: 'noSource'}
          : {kind: 'invalidOverride', problem: resolution.problem},
  });
  if ('failure' in planned) {
    logger.info(`the server source was not usable: ${planned.failure.kind}`);
    return failedWith(noServerSource(profile.applicationName));
  }
  const chosen = planned.plan;
  const licence = await ensureAccepted(
    classifyServerLicence(licenceFactsOf(profile, resolution, chosen), {
      serverLicenseEmpty: profile.serverLicense.length === 0,
      serverLicenseUrl: profile.serverLicenseUrl,
    }),
    dependencies.store,
    dependencies.modal,
    logger,
    cancellation,
  );
  if (licence.kind !== 'cleared') {
    return failedWith(cancelled());
  }
  const nodeFolder =
    installTree === '' ? `${dataFolder}/bin/${profile.commit}` : installTree;
  // Only a resolved source gives the archive a place in the client's cache; a reuse of an installed server needs none.
  const archivePath =
    resolution.kind === 'resolved'
      ? cachedArchivePathOf(dependencies, platform, resolution)
      : undefined;
  const homeEntry = `${dataFolder}/bin/${profile.commit}`;
  // The server comes from this connect's own download only when the archive was fetched now and not found in the cache.
  let freshlyDownloaded = false;
  if (chosen.kind === 'download') {
    request.onPhase('installing');
    const downloading = chosen;
    const address = downloading.address;
    // A plan that downloads has a source, so its resolution resolved and the archive has a place in the cache.
    const keptArchive = cachedArchivePathOf(
      dependencies,
      platform,
      resolution as Extract<ArchiveResolution, {kind: 'resolved'}>,
    );
    function attempt(): ReturnType<typeof transfer> {
      return transfer(
        {
          plan: downloading,
          parameters:
            treeChannel === undefined
              ? parametersOf(dependencies, request, installTree, address)
              : {
                  ...parametersOf(
                    dependencies,
                    {...request, remoteUser: 'root'},
                    installTree,
                    address,
                  ),
                  treeOnly: true,
                },
          clientFolder: dependencies.temporaryFolder,
          cache: {
            kind: 'kept',
            archivePath: keptArchive,
            hashes: dependencies.archiveHashes,
          },
          downloadBounds: CLIENT_DOWNLOAD_BOUNDS,
          temporaryToken: dependencies.newTemporaryToken(),
          verification: CONTAINERS_POLICY.verification,
          // Root stages its archive in the settled platform folder, which no other user can write, never in the user's.
          hostFolder:
            treeChannel === undefined
              ? host.temporaryFolder
              : installTree.slice(0, installTree.lastIndexOf('/')),
          cancellation,
          discardDeadlineMilliseconds: DISCARD_DEADLINE_MILLISECONDS,
        },
        {
          channel: treeChannel ?? request.channel,
          download: dependencies.download,
          credentials: dependencies.credentials,
          files: dependencies.files,
          lockLoop: hostLockLoopOf(
            dependencies.clock,
            LOCK_ATTEMPTS,
            LOCK_INTERVAL_MILLISECONDS,
            wait => {
              logger.info(lockWaitLine('install', wait));
            },
          ),
          logger,
          onPhase: phase => {
            if (phase.kind === 'progress' && phase.step === 'download') {
              request.onDownloadPercent(phase.percent);
            }
          },
        },
      );
    }
    let transferred = await attempt();
    if (
      transferred.kind === 'failed' &&
      transferred.failure.kind === 'localDownload' &&
      transferred.failure.cause !== 'unauthorized'
    ) {
      logger.info(retryLine(transferred.failure, address, keptArchive));
      transferred = await attempt();
    }
    if (transferred.kind === 'failed') {
      logger.info(
        `the server was not installed: ${transferredDetail(transferred.failure)}`,
      );
      return failedWith(
        transferred.failure.kind === 'cancelled' ? cancelled() : serverFailed(),
      );
    }
    if (transferred.installedByAnother === true) {
      logger.info(
        `the server ${profile.commit} was installed by another window; this one reuses it`,
      );
    }
    freshlyDownloaded = transferred.fromCache !== true;
  }
  return {
    kind: 'installed',
    acceptanceFlag: licence.acceptanceFlag,
    nodeFolder,
    archivePath,
    homeEntry,
    freshlyDownloaded,
  };
}

/** The server on a remote host, found or installed with no start. */
export interface ServerOnHost {
  kind: 'installed';
  /** The folder of the server's own `node`. */
  nodeFolder: string;
  /** The server's data folder on the host. */
  dataFolder: string;
}

/**
 * The editor's server on the host of `request.channel`, in the host's own data folder: found by the probe when a window
 * already installed it, else installed, and in neither case started.
 */
export async function installedServerOnHost(
  dependencies: ServerStepDependencies,
  request: InstallRequest,
): Promise<ServerOnHost | FailedResult> {
  const {profile, logger} = dependencies;
  const discovered = await probe(
    request.channel,
    parametersOf(dependencies, request, '', ''),
    request.cancellation,
  );
  if (discovered.kind === 'failed') {
    return failedWith(probeFailure(discovered, logger));
  }
  const {host} = discovered;
  const dataFolder = serverDataFolderOf(
    request.installRoot ?? '',
    host.home,
    serverDataFolderNameOrDefault(profile),
  );
  const files = await installServerFiles(dependencies, request, {
    platform: templatePlatformOf(host),
    host,
    installTree: '',
    dataFolder,
  });
  return files.kind === 'failed'
    ? files
    : {kind: 'installed', nodeFolder: files.nodeFolder, dataFolder};
}

/** Runs the steps of one connect. */
export async function runServerSteps(
  dependencies: ServerStepDependencies,
  request: ServerRequest,
): Promise<ServerResult> {
  const {profile, logger} = dependencies;
  logDownloadSettings(dependencies);
  const {channel, cancellation} = request;
  const discovered = await probe(
    channel,
    parametersOf(dependencies, request, '', ''),
    cancellation,
  );
  if (discovered.kind === 'failed') {
    return failedWith(probeFailure(discovered, logger));
  }
  const platform = templatePlatformOf(discovered.host);
  const previewNote = previewNoteOf(platform);
  if (
    (request.created || request.previewNoteAlways === true) &&
    previewNote !== undefined
  ) {
    logger.info(
      filled(dependencies.translate, PREVIEW_TEMPLATES.previewNote, [
        previewNote,
      ]),
    );
  }
  const platformName = `${platform.operatingSystem}-${platform.architecture}`;
  const volumeTree =
    cacheFolders(profile, profile.commit, platformName, request.volumeMounted)
      .serverTree ?? '';
  const unusable = request.volumeMounted
    ? await prepareVolumeFolders(
        request.rootChannel,
        request.channelAs,
        profile,
        platformName,
        logger,
        cancellation,
      )
    : undefined;
  if (unusable !== undefined) {
    logger.info(
      `the server is installed in ${request.remoteUser}'s own folder, not the volume's shared tree, since ${unusable}`,
    );
  }
  // Only a volume root settled by root holds a tree a server may run from, and only root installs it.
  const installTree = unusable === undefined ? volumeTree : '';
  let host = discovered.host;
  if (installTree !== '') {
    const withTree = await probe(
      channel,
      parametersOf(dependencies, request, installTree, ''),
      cancellation,
    );
    if (withTree.kind === 'failed') {
      return failedWith(probeFailure(withTree, logger));
    }
    host = withTree.host;
  }
  const dataFolder = `${host.home}/${serverDataFolderNameOrDefault(profile)}`;
  const firstForUser =
    request.extensionsOncePerUser !== true ||
    !(await folderExistsOver(channel, dataFolder, cancellation));
  const wantedExtensions = firstForUser ? request.defaultExtensions : [];
  const installed = await installRelayScript(channel, dataFolder, cancellation);
  if (installed.kind === 'failed') {
    logger.info(`the relay script was not installed: ${installed.detail}`);
    return failedWith(serverFailed());
  }
  const settingsWrite = await writeMachineSettings(
    channel,
    dataFolder,
    request.machineSettings,
    tools =>
      copilotInstructionsText(
        host.prettyName === '' ? host.release : host.prettyName,
        tools,
        dependencies.translate,
      ),
    cancellation,
  );
  if (settingsWrite.kind === 'failed') {
    logger.info(
      `the machine settings were not written: ${settingsWrite.detail}`,
    );
    return failedWith(containerSetupFailed());
  }
  const mcpWrite = await writeMcpConfiguration(
    channel,
    dataFolder,
    request.mcpConfiguration,
    cancellation,
  );
  if (mcpWrite.kind === 'failed') {
    logger.info(`the MCP configuration was not written: ${mcpWrite.detail}`);
    return failedWith(containerSetupFailed());
  }
  const files = await installServerFiles(dependencies, request, {
    platform,
    host,
    installTree,
    ...(installTree === '' ? {} : {treeChannel: request.rootChannel}),
    dataFolder,
  });
  if (files.kind === 'failed') {
    return files;
  }
  const {nodeFolder, archivePath, homeEntry, freshlyDownloaded} = files;
  const serviceUrl = profile.gallery?.serviceUrl;
  const cachePorts = {
    queryGallery: dependencies.queryGallery,
    download: dependencies.download,
    files: dependencies.files,
    ownFile: dependencies.ownFile,
    readText: dependencies.readText,
    channel,
    newTemporaryToken: dependencies.newTemporaryToken,
    logger,
  };
  const cacheRequest = {
    extensions: wantedExtensions,
    serviceUrl: typeof serviceUrl === 'string' ? serviceUrl : '',
    target: platformName,
    productVersion: profile.version,
    sharedFolder: request.volumeMounted
      ? cacheFolders(profile, profile.commit, platformName, true)
          .extensionsCache
      : undefined,
    clientFolder: `${cacheRootOf(dependencies)}/extensionsCache`,
    ownFolder: `${dataFolder}/extensionsCache`,
    queryMilliseconds: GALLERY_QUERY_MILLISECONDS,
  };
  const extensionPlan =
    wantedExtensions.length === 0 || typeof serviceUrl !== 'string'
      ? {installs: [...wantedExtensions], pending: []}
      : await planExtensions(cachePorts, {...cacheRequest, cancellation});
  const defaultExtensions = extensionPlan.installs;
  const beforeStart = await request.beforeStart?.({
    nodePath: `${nodeFolder}/node`,
    dataFolder,
  });
  if (beforeStart !== undefined) {
    return failedWith(beforeStart);
  }
  const started = await startOrReuse(
    channel,
    parametersOf(dependencies, request, installTree, ''),
    {
      bindHost: '127.0.0.1',
      portRange: request.devPort,
      licenceAccepted: files.acceptanceFlag,
      graceSeconds: 0,
      defaultExtensions,
      fileWatcherPollingMilliseconds: 0,
      readySeconds: READY_SECONDS,
      socketMode: false,
      // The phase shows when a server is launched, not for one that already runs.
      onLaunching: () => {
        request.onPhase('startingServer');
        logger.info('Starting VS Code Server');
      },
    },
    CONTAINERS_POLICY,
    {
      lockLoop: hostLockLoopOf(
        dependencies.clock,
        LOCK_ATTEMPTS,
        LOCK_INTERVAL_MILLISECONDS,
        wait => {
          logger.info(lockWaitLine('start', wait));
        },
      ),
      logger,
    },
    cancellation,
  );
  if (started.kind === 'failed') {
    logger.info(`the server was not started: ${started.failure.kind}`);
    if (
      started.failure.kind === 'serverStart' &&
      !freshlyDownloaded &&
      archivePath !== undefined
    ) {
      await dropInstall(
        channel,
        dependencies.files,
        archivePath,
        installTree === '' ? homeEntry : installTree,
        installTree === '' ? '' : homeEntry,
        logger,
        cancellation,
      );
    }
    return failedWith(
      started.failure.kind === 'prerequisitesMissing'
        ? requirementsNotMet(started.failure.detail)
        : serverFailed(),
    );
  }
  if (
    started.notices.some(notice => notice.kind === 'requirementsHelperMissing')
  ) {
    logger.warn(
      "the server has no requirements helper; the container's requirements weren't checked",
    );
  }
  const {server} = started;
  if (server.endpoint.kind !== 'port') {
    return failedWith(serverFailed());
  }
  logger.info(`server listening on 127.0.0.1:${String(server.endpoint.port)}`);
  if (server.reused) {
    logger.info('reusing the running server');
  }
  /** What the clearing took out of the file, which the restoring puts back; none when the file held no requireLocalPort. */
  let removed: MachineSettings = {};
  /** Logs a write of the port attributes that failed: it never fails the connection, which holds already. */
  async function logged(
    written: Promise<MachineSettingsWrite>,
    done: string,
  ): Promise<void> {
    const outcome = await written;
    if (outcome.kind === 'failed') {
      logger.info(`the port attributes were not ${done}: ${outcome.detail}`);
    }
  }
  return {
    kind: 'started',
    port: server.endpoint.port,
    connectionToken: server.connectionToken,
    processId: server.processId,
    reused: server.reused,
    nodePath: `${nodeFolder}/node`,
    relayPath: relayScriptPath(dataFolder),
    ...(Object.keys(request.lateMachineSettings).length === 0
      ? {}
      : {
          requireLocalPort: {
            clear: async (cancellation: AbortSignal) => {
              await logged(
                updateMachineSettings(
                  channel,
                  dataFolder,
                  current => {
                    const cleared = withoutRequireLocalPortIn(current);
                    removed = Object.fromEntries(
                      Object.keys(cleared).map(key => [
                        key,
                        isRecord(current) ? current[key] : undefined,
                      ]),
                    );
                    return cleared;
                  },
                  cancellation,
                ),
                'cleared',
              );
            },
            restore: async (cancellation: AbortSignal) => {
              await logged(
                updateMachineSettings(
                  channel,
                  dataFolder,
                  () =>
                    Object.keys(removed).length === 0
                      ? request.lateMachineSettings
                      : removed,
                  cancellation,
                ),
                'completed',
              );
            },
          },
        }),
    ...(extensionPlan.pending.length === 0
      ? {}
      : {
          afterReady: (lifetime: AbortSignal) =>
            cacheInBackground(
              cachePorts,
              cacheRequest,
              extensionPlan.pending,
              lifetime,
            ),
        }),
  };
}
