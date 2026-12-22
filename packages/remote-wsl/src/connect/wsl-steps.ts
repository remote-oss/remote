/**
 * @fileoverview The steps of a connect that run in the distro: the probe, the server's install or reuse, the start and
 * the check of the server's node. One set of steps serves one connect, so the probe's facts reach the steps after it.
 */
import type {ConnectPhase, Failed} from 'lib-authority';
import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {
  type OverrideValue,
  type ProductProfile,
  serverDataFolderNameOrDefault,
} from 'lib-product';
import type {
  ProbedHost,
  probe,
  ScriptParameters,
  ServerPolicyRecord,
  startOrReuse,
  TransferPhase,
} from 'lib-server';
import {
  readLicenceRecord,
  writeLicenceRecord,
} from '../server/licence-record.ts';
import type {
  ensureServer,
  EnsureServerDependencies,
} from '../server/ensure-server.ts';
import {
  serverPolicyOf,
  type WslServerSettings,
} from '../server/server-policy.ts';
import {
  type ConnectEnginePorts,
  engineFailure,
  type MatchedDistro,
  phaseOf,
  progressTitleOf,
  type ServerReady,
} from './connect-engine.ts';

/** How long a start waits for the server's ready line: longer than the watchdog's silence, which ends a silent start first. */
export const READY_SECONDS = 120;

/** How long the distro's own download of the archive may take. */
const DOWNLOAD_SECONDS = 30 * 60;

/** The variable that holds the path of the node the check runs. */
const NODE_VARIABLE = 'REMOTE_OSS_SERVER_NODE';

/** What the steps of one connect run and read. */
export interface WslStepsEnvironment {
  profile: ProductProfile;
  /** The editor's commit, checked already. */
  commit: string;
  settings: WslServerSettings;
  /** `remote.WSL.serverDownloadUrlTemplate` with its layer, when one is set. */
  override: OverrideValue | undefined;
  /** `%USERPROFILE%`. */
  windowsHome: string;
  /** The client's temporary folder. */
  clientFolder: string;
  /** The distro's channel, under the silence watchdog. */
  channelOf(registered: string): HostChannel;
  /** What `ensureServer` reaches besides the policy, the channel, the parameters and the phases. */
  server: Omit<
    EnsureServerDependencies,
    'policy' | 'channel' | 'installParameters' | 'onPhase'
  >;
  phase(phase: ConnectPhase): void;
  logger: Logger;
  now(): number;
  /** The operations the steps run: lib-server's probe and start, and the package's `ensureServer`; a row substitutes its own. */
  operations: {
    probe: typeof probe;
    startOrReuse: typeof startOrReuse;
    ensureServer: typeof ensureServer;
  };
}

/** The script parameters of a WSL connect with `policy`: the server in the user's home, on a loopback port the server picks. */
export function wslParametersOf(
  environment: Pick<WslStepsEnvironment, 'profile' | 'commit' | 'now'>,
  policy: ServerPolicyRecord,
  start: {licenceAccepted: boolean; fileWatcherPollingMilliseconds: number},
): ScriptParameters {
  const {profile} = environment;
  return {
    installRoot: '',
    dataFolderName: serverDataFolderNameOrDefault(profile),
    launcher: `bin/${profile.serverApplicationName}`,
    commit: environment.commit,
    archiveUrl: '',
    archivePath: '',
    removeArchive: false,
    archiveFormat: 'tar.gz',
    epochMilliseconds: environment.now(),
    installTree: '',
    alpineProbe: true,
    proxy: {http: '', https: ''},
    downloader: {
      useConfigurationFiles: false,
      wgetOnly: true,
      timeoutSeconds: DOWNLOAD_SECONDS,
    },
    lock: {method: 'link', inTemporaryFolder: false, filePrefix: 'remote-lock'},
    environmentSetup: policy.environmentSetup ?? '',
    installUmask: policy.installUmask,
    cleanup: policy.cleanup,
    start: {
      bindHost: '127.0.0.1',
      port: '0',
      licenceAccepted: start.licenceAccepted,
      graceSeconds: 0,
      extensions: [],
      fileWatcherPollingMilliseconds: start.fileWatcherPollingMilliseconds,
      useHostProxy: true,
      forceDisableUserEnv: false,
      disableTelemetry: true,
      requirementsHelper: policy.requirementsCheck === 'bundledHelper',
      readySeconds: READY_SECONDS,
      socketMode: false,
    },
  };
}

/** The connect's phase for a phase of the transfer; none for one the progress does not show. */
export function transferPhaseOf(
  phase: TransferPhase,
  progressTitle: string,
): ConnectPhase | undefined {
  switch (phase.kind) {
    case 'downloadingLocally':
      return phaseOf('downloadingLocally', progressTitle, false);
    case 'copying':
      return phaseOf('unpackingServer', progressTitle, false);
    case 'installing':
      return phaseOf('installing', progressTitle, false);
    case 'progress':
      return phaseOf(
        phase.step === 'unpack' ? 'unpackingPercent' : 'downloadingInDistro',
        progressTitle,
        false,
        phase.percent,
      );
    default:
      return undefined;
  }
}

/** The steps of one connect, with what each step found kept for the steps after it. */
export function wslStepsOf(
  environment: WslStepsEnvironment,
): Pick<
  ConnectEnginePorts,
  'probe' | 'ensureServer' | 'start' | 'nodeExecutable'
> {
  const found: {host?: ProbedHost; policy?: ServerPolicyRecord} = {};
  /** The policy and start options of `distro`, the licence switch as `licenceAccepted` says. */
  function policyOf(
    distro: MatchedDistro,
    home: string,
    licenceAccepted: boolean,
  ): ReturnType<typeof serverPolicyOf> {
    return serverPolicyOf(
      environment.profile,
      environment.settings,
      {version: distro.version === 1 ? 1 : 2, home},
      licenceAccepted,
    );
  }
  return {
    probe: async (distro, cancellation) => {
      const {policy, start} = policyOf(distro, '', false);
      const probed = await environment.operations.probe(
        environment.channelOf(distro.registeredName),
        wslParametersOf(environment, policy, start),
        cancellation,
      );
      if (probed.kind === 'failed') {
        environment.logger.info(`the probe failed: ${probed.failure.kind}`);
        return engineFailure(probed.failure.kind);
      }
      found.host = probed.host;
      return {kind: 'probed'};
    },
    ensureServer: async (distro, cancellation) => {
      const host = found.host;
      if (host === undefined) {
        return engineFailure('probeFailed');
      }
      const channel = environment.channelOf(distro.registeredName);
      const {policy, start} = policyOf(distro, host.home, false);
      found.policy = policy;
      const outcome = await environment.operations.ensureServer(
        {
          profile: environment.profile,
          host,
          serverDataFolderName: serverDataFolderNameOrDefault(
            environment.profile,
          ),
          launcher: `bin/${environment.profile.serverApplicationName}`,
          windowsHome: environment.windowsHome,
          override: environment.override,
          clientFolder: environment.clientFolder,
          cancellation,
        },
        {
          ...environment.server,
          policy,
          channel,
          installParameters: wslParametersOf(environment, policy, start),
          onPhase: phase => {
            const shown = transferPhaseOf(
              phase,
              progressTitleOf(distro.registeredName),
            );
            if (shown !== undefined) {
              environment.phase(shown);
            }
          },
        },
      );
      switch (outcome.kind) {
        case 'noSource':
          return engineFailure('noServerSource');
        case 'invalidTemplate':
          return engineFailure('invalidServerTemplate');
        case 'licenceDeclined':
          return engineFailure('licenceDeclined', {userAlreadyNotified: true});
        case 'cancelled':
          return engineFailure('cancelled', {silent: true});
        case 'failed':
          environment.logger.info(
            `the server was not installed: ${outcome.failure.kind}`,
          );
          return engineFailure(outcome.failure.kind);
        case 'reused':
          return {
            kind: 'ready',
            installFolder: outcome.installFolder,
            acceptanceFlag:
              outcome.acceptanceFlag ||
              (await readLicenceRecord(
                channel,
                outcome.installFolder,
                cancellation,
              )) === 'present',
            installedBefore: true,
          };
        default:
          if (outcome.acceptanceFlag) {
            await writeLicenceRecord(
              channel,
              outcome.installFolder,
              line => {
                environment.logger.info(line);
              },
              cancellation,
            );
          }
          return {
            kind: 'ready',
            installFolder: outcome.installFolder,
            acceptanceFlag: outcome.acceptanceFlag,
            installedBefore: false,
          };
      }
    },
    start: async (distro, ready: ServerReady, cancellation) => {
      const host = found.host;
      const policy = found.policy;
      if (host === undefined || policy === undefined) {
        return engineFailure('serverStartFailed');
      }
      const {start} = policyOf(distro, host.home, ready.acceptanceFlag);
      const started = await environment.operations.startOrReuse(
        environment.channelOf(distro.registeredName),
        wslParametersOf(environment, policy, start),
        {
          bindHost: '127.0.0.1',
          portRange: '0',
          licenceAccepted: start.licenceAccepted,
          graceSeconds: 0,
          defaultExtensions: [],
          fileWatcherPollingMilliseconds: start.fileWatcherPollingMilliseconds,
          readySeconds: READY_SECONDS,
          socketMode: false,
        },
        policy,
        {lockLoop: environment.server.lockLoop, logger: environment.logger},
        cancellation,
      );
      if (started.kind === 'failed') {
        environment.logger.info(
          `the server was not started: ${started.failure.kind}`,
        );
        return startFailureOf(started.failure.kind);
      }
      const {server} = started;
      if (server.endpoint.kind !== 'port') {
        return engineFailure('serverStartFailed');
      }
      environment.logger.info(
        `server listening on 127.0.0.1:${String(server.endpoint.port)} in the distro`,
      );
      return {
        kind: 'started',
        port: server.endpoint.port,
        processId: server.processId,
        connectionToken: server.connectionToken,
      };
    },
    nodeExecutable: async (distro, installFolder, cancellation) => {
      const outcome = await environment
        .channelOf(distro.registeredName)
        .runScript(
          {
            script: `[ -x "$${NODE_VARIABLE}" ]`,
            interpreter: 'posixShell',
            environment: {[NODE_VARIABLE]: `${installFolder}/node`},
            input: {kind: 'text', text: ''},
            cancellation,
          },
          () => undefined,
        );
      return outcome.kind === 'exited' && outcome.status === 0;
    },
  };
}

/** The connect's failure for a failed start of lib-server. */
function startFailureOf(kind: string): Failed {
  switch (kind) {
    case 'serverStart':
      return engineFailure('serverStartFailed');
    case 'prerequisitesMissing':
      return engineFailure('prerequisiteMissing');
    default:
      return engineFailure(kind);
  }
}
