/**
 * @fileoverview The connect of Remote - SSH assembled from the editor's surfaces and the machine it runs on: the ports
 * of each connect's steps, the connector over them, and the resolver's options. Nothing here imports the editor or
 * Node; the extension passes the real surfaces and the machine, and a test passes fakes.
 */

import path from 'node:path';
import {STEP_RULE} from './diagnostics/session-summary.ts';
import type {Troubleshooting} from './diagnostics/troubleshooting.ts';
import type {TunnelOpener} from './forwarding/default-forwards.ts';
import {
  type DefaultReadEvents,
  waitForDefaultRead,
} from './forwarding/default-forwards-timing.ts';
import type {
  DecodedTarget,
  FailurePresenter,
  ResolverOptions,
} from 'lib-authority';
import {
  findFreePort,
  selectTunnelPath,
  type LocalPort,
  parseRange,
  type PortProber,
  socksDialer,
  SOCKS_HANDSHAKE_MILLISECONDS,
  TUNNEL_WAIT_LIMITS,
} from 'lib-forwarding';
import type {Scheduler} from 'lib-helper';
import type {SettingHost} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import {
  MANUAL_BOOTSTRAP_ARCHIVE,
  OVERRIDE_POLICIES,
  type OverridePolicy,
  type ProductProfile,
  serverDataFolderNameOrDefault,
} from 'lib-product';
import {
  type AcceptanceState,
  type AcceptanceStore,
  CLIENT_DOWNLOAD_BOUNDS,
  type ClientFilePort,
  type Clock,
  type CredentialsPort,
  DISCARD_DEADLINE_MILLISECONDS,
  type DownloadPort,
  hostAlias,
  hostLockLoopOf,
  type LicenceModal,
  type LockFilePort,
} from 'lib-server';
import {
  acquireConnection,
  buildInvocation,
  type ClientEnvironment,
  type ClientPlatform,
  type ConnectionClientEnvironment,
  type HostListResult,
  killConnection,
  type LocalFiles,
  type LoginTerminals,
  type ProcessSpawner,
  SharedSessionChannel,
  SshHostChannel,
  type SshTarget,
  terminalCopierOf,
  type TerminalLogin,
} from 'lib-ssh';
import {
  type DownloadProgressPort,
  serverDownloadProgress,
} from './cli/server-download-progress.ts';
import {announcePlatform} from './connect/platform-notice.ts';
import {warnWindowsBundledClient} from './connect/windows-client-notice.ts';
import type {PlatformPickVariant} from './connect/platform-picker.ts';
import type {RemotePlatform} from './pipeline/platform.ts';
import type {HeldClientLocks} from './pipeline/client-lock-step.ts';
import type {NoticePort} from './surfaces/notice.ts';
import {ownText} from './surfaces/own-strings.ts';
import type {HintRecorder} from './diagnostics/hint-recorder.ts';
import {downloadRefusalHint} from './diagnostics/download-refusal.ts';
import {commandMissingHint} from './diagnostics/command-missing-hint.ts';
import {installFolderHint} from './diagnostics/install-folder-hint.ts';
import {prerequisitesHint} from './diagnostics/prerequisites-hint.ts';
import {serverStartHint} from './diagnostics/server-start-hint.ts';
import {installPathHint} from './diagnostics/install-path-hint.ts';
import {localDownloadHint} from './diagnostics/local-download-hint.ts';
import {localBootstrapHint} from './diagnostics/local-bootstrap-hint.ts';
import {invalidProxyHint} from './diagnostics/invalid-proxy.ts';
import {
  openingAttached,
  type RefusalWatch,
  refusalWatchOf,
} from './diagnostics/forwarding-refusal.ts';
import {
  CLIENT_CHECK_MILLISECONDS,
  HOST_LOCK_ATTEMPTS,
  HOST_LOCK_INTERVAL_MILLISECONDS,
  HELD_SERVER_CHECK_MILLISECONDS,
  PRECONNECT_MILLISECONDS,
  SERVER_BOUNDS,
  SESSION_RUN_LIMITS,
} from './pipeline/bounds.ts';
import {
  agentForwardingOf,
  defaultForwardsOf,
  connectionSettingsOf,
  effectiveUseExecServer,
  localDownloadModeOf,
  overrideOf,
  redirectHostsOf,
  listedSettings,
  serverSettingsOf,
  switchOf,
  terminalModeOf,
  termsSettingsOf,
  textOf,
  tunnelSettingsOf,
  valueOf,
  x11ForwardingOf,
} from './pipeline/connect-settings.ts';
import {settingLines} from './diagnostics/log-content.ts';
import type {ConnectionRequestEnvironment} from './pipeline/connection-request.ts';
import type {LinkTerminals} from './pipeline/forwarding-step.ts';
import {connectorOf, type SshConnector} from './pipeline/connector.ts';
import {loggedChannel} from './pipeline/remote-log.ts';
import type {PortChoice} from './pipeline/port-choice.ts';
import {
  type MaintenanceRun,
  maintenanceConnectionKey,
  maintenanceInputOf,
  runMaintenance,
} from './maintenance/maintenance-run.ts';
import type {ConnectInput, StepFailure} from './pipeline/steps.ts';
import {stepsOf, type WiringPorts} from './pipeline/wiring.ts';
import type {PreconnectApprovals} from './preconnect/approvals.ts';
import type {PreconnectPorts} from './preconnect/ports.ts';
import type {PreconnectDialog} from './surfaces/preconnect-dialog.ts';
import {phaseTitleOf, startTitleOf} from './surfaces/progress-titles.ts';
import {type FailureStringId, textOfId} from './surfaces/failure-strings.ts';
import {
  attachPromptSurface,
  type PromptEditor,
} from './surfaces/prompt-surface.ts';
import type {Translate} from './surfaces/strings.ts';
import {LoginTerminalTracker} from './surfaces/login-terminal-tracker.ts';
import {attachTerminalQuestions} from './surfaces/terminal-questions.ts';

/** The line the log gets on a Windows client whose `remote.SSH.useLocalServer` is true, which is not used there. */
const WINDOWS_OWN_SSH_LINE =
  'remote.SSH.useLocalServer is not used on a Windows client: each window runs its own ssh and its questions are asked in the editor';

/** The editor's surfaces a connect shows, each over the editor. */
export interface ConnectSurfaces {
  settings: SettingHost;
  /** The hosts of the configuration files in effect, read at each call: the connect's first check. */
  configuredHosts(): HostListResult;
  translate: Translate;
  prompts: PromptEditor;
  /** The editor's login terminals, where terminal mode runs `ssh`. */
  terminals: LoginTerminals;
  /** Asks the user for the host's platform; nothing when the pick closed without one. */
  pickPlatform: (
    alias: string,
    variant: PlatformPickVariant,
    cancellation: AbortSignal,
  ) => Promise<RemotePlatform | undefined>;
  /** Sets the exact key for the alias in `remote.SSH.remotePlatform`, in the user's settings. */
  writePlatform: (alias: string, platform: RemotePlatform) => Promise<void>;
  /** Sets the key in the user's settings; `undefined` removes it. */
  writeUserSetting: (settingId: string, value: unknown) => Promise<void>;
  /** The non-modal notices, and the profile's record of the answers to them. */
  notice: NoticePort;
  noticeState: AcceptanceState;
  /** The recorder of the hints a connect leaves for the session. */
  hints: HintRecorder;
  /** The check that runs when a resolve step ends: the summary in the log and the troubleshooting terminal. */
  troubleshooting: Troubleshooting;
  licenceModal: LicenceModal;
  acceptances: AcceptanceStore;
  /** The question before a pre-connection script runs, and the record of the scripts the user trusts. */
  preconnectDialog: PreconnectDialog;
  preconnectApprovals: PreconnectApprovals;
  presenter: FailurePresenter;
  /** The editor's notifications with a percentage, which the server download shows after the window resolved. */
  downloadProgress: DownloadProgressPort;
  /** Reveals the connection's log. */
  revealLog: () => void;
  /** Writes the editor version, the extension and the platform to the log, once per window. */
  writeWindowStart: () => void;
  /** Tells the user that the host's bind host entry is not valid; does not wait for the user. */
  rejectBindHost: (alias: string, configured: string) => void;
  /** The editor's strict URI parser, which throws for a text that is no URI. */
  parseUri: (text: string) => void;
  /** The editor's terminals that make the agent link after the editor's own checks. */
  linkTerminals: LinkTerminals;
  /** Makes these the only variables the window's terminals get from the extension. */
  applyTerminalEnvironment: (
    variables: Readonly<Record<string, string>>,
  ) => void;
  /** The editor's tunnel service, which the default forwarded ports are opened through. */
  tunnels: TunnelOpener;
  /** The editor's events that tell the default forwards' read that the window has its remote settings. */
  defaultReadEvents: DefaultReadEvents;
}

/** Where the extension runs and what it may use there. */
export interface ConnectMachine {
  profile: ProductProfile;
  platform: ClientPlatform;
  homeFolder: string;
  /** The editor process's working directory, which a relative script path resolves against. */
  workingDirectory: string;
  /** The reads of a pre-connection script's file. */
  preconnectFiles: Pick<PreconnectPorts, 'readFile' | 'exists'>;
  /** The editor's environment, given to each process as it is. */
  processEnvironment: Readonly<Record<string, string | undefined>>;
  /** The program search path and Program Files folder the client search reads. */
  clientSearch: ClientEnvironment;
  /** Whether a file exists on this machine: where the search path's first `ssh.exe` is told from. */
  fileExists: (file: string) => boolean;
  spawner: ProcessSpawner;
  /** The window's client of the helpers, with the extension's waits. */
  helpers: ConnectionClientEnvironment['helper'];
  /** A free loopback port, the system's own: bound on the loopback with port 0 and released. The helper's SOCKS forward takes one, and so does a window with no preferred port range. */
  freeSocksPort: () => Promise<number>;
  /** The extension's bundled helper script and askpass program, and the runtime that runs them. */
  bundles: {helperScript: string; askpassProgram: string; runtime: string};
  /** The profile's folder in the extension's global storage, and the user's runtime folder. */
  folders: {registry: string; runtime: string; clientTemporary: string};
  files: LocalFiles;
  clientFiles: ClientFilePort;
  download: DownloadPort;
  credentials: CredentialsPort;
  scheduler: Scheduler;
  clock: Clock;
  /** The client install lock's files. */
  lockFiles: LockFilePort;
  /** The client install locks this extension holds, which its end removes. */
  clientLocks: HeldClientLocks;
  local: LocalPort;
  prober: PortProber;
  /** A new token, different in every window and in every call. */
  newTemporaryToken: () => string;
  /** A cryptographic random integer in 1..999999999, which names an agent link. */
  drawLinkNumber: () => number;
  /** The status a server on this machine's `address` answers a request carrying `connectionToken` with. */
  serverStatus: WiringPorts['serverStatus'];
}

/** The parts of a connect that show the connecting window. */
export interface ConnectAssembly {
  connector: SshConnector;
  options: ResolverOptions;
  /** Ends the local connection server of a host string, reporting the record it looked up; also when none runs. */
  killLocalServer(hostString: string): Promise<'found' | 'none'>;
  /** Runs the kill or the uninstall on a host in a connection of its own, outside any window. */
  maintain(
    action: 'kill' | 'uninstall',
    target: SshTarget,
  ): Promise<MaintenanceRun>;
}

/** The editor environment of the processes of a connect, without the entries the editor leaves unset. */
function definedEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/** `prober`, answering that each port of `skipped` is in use without probing it. */
export function skipping(
  prober: PortProber,
  skipped: ReadonlySet<number>,
): PortProber {
  return {
    probe: port =>
      skipped.has(port) ? Promise.resolve('open') : prober.probe(port),
  };
}

/** How many times the system's own port may be one this connect already failed to listen on before there is none. */
const SYSTEM_PORT_TRIES = 5;

/**
 * The window's local port. With a preferred range, the first free one in it, found by connecting (a port that refuses the
 * connection is free; the search never binds one). With none, the system's own: a port bound on the loopback with port 0
 * and released, which the system never gives from a range it reserves (a random port of 49152-65535 can fall in a range
 * Windows excludes, where a connect is refused and a bind fails with EACCES). Never one of `skipped`; or why there is none.
 */
async function chooseLocalPort(
  prober: PortProber,
  settingValue: unknown,
  logger: Logger,
  systemPort: () => Promise<number>,
  skipped: ReadonlySet<number>,
): Promise<PortChoice> {
  const parsed = parseRange(settingValue);
  if ('none' in parsed && parsed.reason !== 'empty') {
    logger.info(
      `remote.SSH.preferredLocalPortRange is ignored: ${parsed.reason}`,
    );
  }
  if ('range' in parsed) {
    const found = await findFreePort(skipping(prober, skipped), parsed.range);
    return 'port' in found ? {port: found.port} : {busyRange: parsed.range};
  }
  for (let tries = 0; tries < SYSTEM_PORT_TRIES; tries++) {
    const port = await systemPort().catch(() => undefined);
    if (port === undefined) {
      break;
    }
    if (!skipped.has(port)) {
      return {port};
    }
  }
  return {noPort: true};
}

/** The download override's policy of Remote - SSH in `policies`; a table without one is a defect. */
export function sshOverridePolicy(
  policies: typeof OVERRIDE_POLICIES = OVERRIDE_POLICIES,
): OverridePolicy {
  const policy = policies['remote-ssh'];
  if (policy === undefined) {
    throw new Error('lib-product names no override policy for remote-ssh');
  }
  return policy;
}

/** The ports of every connect's steps. */
export function wiringPortsOf(
  surfaces: ConnectSurfaces,
  machine: ConnectMachine,
  logger: Logger,
  refusal?: Pick<RefusalWatch, 'warned' | 'prohibited'>,
): WiringPorts {
  const {settings} = surfaces;
  /** The settings that choose the tunnel's path and whether the shared connection is used, on this machine's platform. */
  function tunnelSettings(): ReturnType<typeof tunnelSettingsOf> {
    return tunnelSettingsOf(settings, machine.platform);
  }
  /** Whether a connect runs in terminal mode on this machine's platform. */
  function terminalMode(): boolean {
    return terminalModeOf(settings, machine.platform);
  }
  /** What every login terminal shares: its questions, and whether it is shown. */
  const loginSurfaces = {
    attachQuestions: (login: TerminalLogin, input: ConnectInput) =>
      attachTerminalQuestions(login, surfaces.prompts, hostAlias(input.target)),
    revealLoginTerminals: () => switchOf(settings, 'showLoginTerminal'),
  };
  /**
   * A loopback port for the window, the tunnel's or the CLI bridge's, in the preferred range when one is set and free, else the
   * system's own, never one of `skipped`: the ports this connect already failed to listen on.
   */
  function chooseWindowPort(
    skipped: ReadonlySet<number> = new Set(),
  ): Promise<PortChoice> {
    return chooseLocalPort(
      machine.prober,
      valueOf(settings, 'preferredLocalPortRange'),
      logger,
      machine.freeSocksPort,
      skipped,
    );
  }
  const processEnvironment = definedEnvironment(machine.processEnvironment);
  const requestEnvironment: ConnectionRequestEnvironment = {
    registryFolder: machine.folders.registry,
    helperScript: machine.bundles.helperScript,
    askpassProgram: machine.bundles.askpassProgram,
    runtime: machine.bundles.runtime,
    runtimeFolder: machine.folders.runtime,
    homeFolder: machine.homeFolder,
    serverDataFolderName: serverDataFolderNameOrDefault(machine.profile),
    platform: machine.platform,
    processEnvironment: machine.processEnvironment,
  };
  return {
    configuredHosts: () => surfaces.configuredHosts(),
    legacySettings: {
      read: key => settings.inspectSetting(key).globalValue,
      write: surfaces.writeUserSetting,
      logger,
    },
    preconnect: {
      ...machine.preconnectFiles,
      spawner: machine.spawner,
      environment: processEnvironment,
      workingDirectory: machine.workingDirectory,
      home: machine.homeFolder,
      platform: machine.platform,
      approvals: surfaces.preconnectApprovals,
      dialog: surfaces.preconnectDialog,
      logger,
      recordHint: hint => {
        surfaces.hints.record(hint);
      },
    },
    settings: {
      preconnect: () => valueOf(settings, 'preconnect'),
      server: () => serverSettingsOf(settings),
      connection: () => connectionSettingsOf(settings),
      override: () => overrideOf(settings),
      redirectHosts: () => redirectHostsOf(settings),
      useExecServer: () => effectiveUseExecServer(settings),
      localDownloadMode: () => localDownloadModeOf(settings),
      agentForwarding: () => agentForwardingOf(settings),
      x11Forwarding: () => x11ForwardingOf(settings),
      defaultForwards: () => defaultForwardsOf(settings),
    },
    warnManualBootstrap: () => {
      void surfaces.notice.showWarning(
        ownText({id: 'S088', values: []}, surfaces.translate),
        [],
      );
    },
    tunnels: surfaces.tunnels,
    serverStatus: machine.serverStatus,
    defaultRead: () =>
      waitForDefaultRead(surfaces.defaultReadEvents, machine.scheduler),
    terms: {
      settings: () => termsSettingsOf(settings, machine.platform),
      pickPlatform: surfaces.pickPlatform,
      writePlatform: surfaces.writePlatform,
      logger,
      scheduler: machine.scheduler,
      announcePlatform: platform => {
        announcePlatform(
          {
            notice: surfaces.notice,
            state: surfaces.noticeState,
            translate: surfaces.translate,
            logger,
          },
          platform,
        );
      },
    },
    locate: {
      settingValue: () => textOf(settings, 'path'),
      ptySetting: () => valueOf(settings, 'permitPtyAllocation'),
      mode: () => (terminalMode() ? 'terminal' : 'shared'),
      environment: machine.clientSearch,
      fileExists: machine.fileExists,
      windowsWarningSuppressed: () =>
        switchOf(settings, 'suppressWindowsSshWarning'),
      warnWindowsBundled: () => {
        warnWindowsBundledClient({
          notice: surfaces.notice,
          writeUserSetting: surfaces.writeUserSetting,
          translate: surfaces.translate,
          logger,
        });
      },
      platform: machine.platform,
      homeFolder: machine.homeFolder,
      spawner: machine.spawner,
      processEnvironment,
      checkMilliseconds: CLIENT_CHECK_MILLISECONDS,
      logger,
    },
    acquire: (request, limits) =>
      acquireConnection<StepFailure>(
        {helper: machine.helpers, freePort: machine.freeSocksPort},
        request,
        limits,
      ),
    requestEnvironment,
    channelFor: (session, channelRun) =>
      loggedChannel(
        new SharedSessionChannel({
          session,
          direct: new SshHostChannel({
            hostString: channelRun.hostString,
            platform: channelRun.terms.platform,
            base: channelRun.base,
            spawner: machine.spawner,
            editorEnvironment: machine.processEnvironment,
            // The copy runs in a login terminal of its own, so no run of this channel asks through askpass.
            askpassEnvironment: {},
            files: machine.files,
            scheduler: machine.scheduler,
            copier: terminalCopierOf({
              terminals: surfaces.terminals,
              scheduler: machine.scheduler,
              invocationFor: copy =>
                buildInvocation({...channelRun.base, purpose: 'copy', copy}),
              connectWait: () => channelRun.connectWait,
              attachQuestions: login =>
                attachTerminalQuestions(
                  login,
                  surfaces.prompts,
                  channelRun.displayHost,
                ),
              revealLoginTerminals: () =>
                switchOf(settings, 'showLoginTerminal'),
            }),
          }),
          files: machine.files,
          ...SESSION_RUN_LIMITS,
        }),
        logger,
      ),
    attachLogin: (login, alias) =>
      attachPromptSurface(login, surfaces.prompts, {
        displayHost: alias,
        logger,
      }),
    trust: surfaces.defaultReadEvents,
    terminal: {
      terminals: surfaces.terminals,
      dynamicForwarding: () => selectTunnelPath(tunnelSettings()) === 'socks',
      freePort: machine.freeSocksPort,
      scheduler: machine.scheduler,
      newMarker: machine.helpers.newNonce,
      terminalName: () => 'install',
      recordHint: hint => {
        surfaces.hints.record(hint);
      },
      ...loginSurfaces,
    },
    server: {
      profile: machine.profile,
      overridePolicy: sshOverridePolicy(),
      clock: () => machine.clock.now(),
      bounds: SERVER_BOUNDS,
      store: surfaces.acceptances,
      modal: surfaces.licenceModal,
      download: machine.download,
      credentials: machine.credentials,
      files: machine.clientFiles,
      onHostDownloadRefused: cause => {
        surfaces.hints.record(downloadRefusalHint(cause, surfaces.translate));
      },
      onInstallFolderInvalid: value => {
        surfaces.hints.record(installPathHint(value, surfaces.translate));
      },
      onInstallFolderRefused: () => {
        surfaces.hints.record(installFolderHint());
      },
      onCommandMissing: program => {
        surfaces.hints.record(commandMissingHint(program));
      },
      onPrerequisitesMissing: () => {
        surfaces.hints.record(prerequisitesHint());
      },
      onServerStartFailed: () => {
        surfaces.hints.record(serverStartHint(surfaces.translate));
      },
      onLocalDownloadFailed: value => {
        surfaces.hints.record(localDownloadHint(value, surfaces.translate));
      },
      bootstrapArchive: path.join(
        machine.homeFolder,
        BOOTSTRAP_FOLDER,
        MANUAL_BOOTSTRAP_ARCHIVE,
      ),
      onLocalBootstrapFailed: failure => {
        surfaces.hints.record(
          localBootstrapHint(
            failure.cause === 'missing'
              ? textOfId('S069', surfaces.translate, [failure.path])
              : failure.detail,
            surfaces.translate,
          ),
        );
      },
      lockLoopFor: onWait =>
        hostLockLoopOf(
          machine.clock,
          HOST_LOCK_ATTEMPTS,
          HOST_LOCK_INTERVAL_MILLISECONDS,
          onWait,
        ),
      clientFolder: machine.folders.clientTemporary,
      archiveCache: {kind: 'none'},
      downloadBounds: CLIENT_DOWNLOAD_BOUNDS,
      newTemporaryToken: machine.newTemporaryToken,
      discardDeadlineMilliseconds: DISCARD_DEADLINE_MILLISECONDS,
      rejectBindHost: surfaces.rejectBindHost,
      parseUri: surfaces.parseUri,
      onProxyRejected: problem => {
        surfaces.hints.record(invalidProxyHint(problem, surfaces.translate));
      },
      logger,
    },
    clientLock: {
      port: machine.lockFiles,
      folder: machine.folders.clientTemporary,
      clock: machine.clock,
      held: machine.clientLocks,
    },
    cliPath: {
      local: machine.local,
      scheduler: machine.scheduler,
      chooseLocalPort: chooseWindowPort,
      newSecret: machine.helpers.newNonce,
      presenter: surfaces.presenter,
      downloadProgress: () =>
        serverDownloadProgress(
          surfaces.downloadProgress,
          textOfId('S045', surfaces.translate),
        ),
    },
    forwarding: {
      draw: machine.drawLinkNumber,
      windowLink: {path: undefined},
      linkTerminals: surfaces.linkTerminals,
    },
    tunnel: {
      terminals: surfaces.terminals,
      recordHint: hint => {
        surfaces.hints.record(hint);
      },
      ...loginSurfaces,
      settings: tunnelSettings,
      local: machine.local,
      scheduler: machine.scheduler,
      limits: TUNNEL_WAIT_LIMITS,
      dialerFor: socksPort =>
        socksDialer({
          local: machine.local,
          socksPort,
          scheduler: machine.scheduler,
          handshakeMilliseconds: SOCKS_HANDSHAKE_MILLISECONDS,
        }),
      chooseLocalPort: chooseWindowPort,
      warnedForwardingDisabled: () => refusal?.warned() ?? false,
      prohibitedForwarding: () => refusal?.prohibited() ?? false,
      logger,
    },
    logger,
  };
}

/** The folder in the client's home where a manual bootstrap reads the user's server archive. */
const BOOTSTRAP_FOLDER = 'vscode-remote-ssh-bootstrap';

/** The name of the terminal a Kill or an Uninstall logs in with. */
const MAINTENANCE_TERMINAL = 'Uninstall VS Code Server';

/** The ports of a Kill or an Uninstall: those of a connect, with the login in a terminal of its own name. */
export function maintenancePortsOf(ports: WiringPorts): WiringPorts {
  return {
    ...ports,
    terminal: {...ports.terminal, terminalName: () => MAINTENANCE_TERMINAL},
  };
}

/** The host alias of a decoded target; a target that is not an ssh one names none. */
function aliasOf(target: DecodedTarget): string {
  return 'kind' in target.target ? hostAlias(target.target) : '';
}

/** The connector of every window connect, and the resolver's options over it. */
export function connectAssemblyOf(
  surfaces: ConnectSurfaces,
  machine: ConnectMachine,
  logger: Logger,
  connectorFrom: typeof connectorOf = connectorOf,
): ConnectAssembly {
  const tracker = new LoginTerminalTracker(surfaces.terminals);
  /** Whether a connect runs in terminal mode on this machine's platform. */
  function terminalMode(): boolean {
    return terminalModeOf(surfaces.settings, machine.platform);
  }
  const watch = refusalWatchOf(logger, surfaces.hints, surfaces.translate);
  const ports = wiringPortsOf(
    {...surfaces, terminals: tracker},
    machine,
    watch.logger,
    watch,
  );
  const connector = connectorFrom({
    stepsFor: onPhase => {
      watch.begin();
      const steps = stepsOf(ports, onPhase);
      return {
        ...steps,
        openConnection: openingAttached(
          (input, terms, cancellation) =>
            steps.openConnection(input, terms, cancellation),
          watch,
        ),
      };
    },
    options: {
      // A getter, so each connect reads the setting as it is then.
      get maximumReconnectionAttempts() {
        return valueOf(surfaces.settings, 'maxReconnectionAttempts');
      },
      preconnectMilliseconds: PRECONNECT_MILLISECONDS,
      cliTakeUpMilliseconds: HELD_SERVER_CHECK_MILLISECONDS,
      logger: watch.logger,
      serve: {commit: machine.profile.commit, quality: machine.profile.quality},
      get useExecServer() {
        return effectiveUseExecServer(surfaces.settings);
      },
      get manualBootstrap() {
        return localDownloadModeOf(surfaces.settings) === 'manualBootstrap';
      },
      get settingLines() {
        const lines = settingLines(listedSettings(surfaces.settings));
        return machine.platform === 'windows' &&
          switchOf(surfaces.settings, 'useLocalServer')
          ? [...lines, WINDOWS_OWN_SSH_LINE]
          : lines;
      },
      writeWindowStart: surfaces.writeWindowStart,
    },
    revealLog: () => {
      tracker.revealDetails(terminalMode(), surfaces.revealLog);
    },
    terminalMode,
    applyTerminalEnvironment: surfaces.applyTerminalEnvironment,
    resolveEnded: (hints, outcome) => {
      hints.forEach(hint => {
        surfaces.hints.record(hint);
      });
      // The step's text ends with a rule: the log hint keeps it, and the summary of the check follows it.
      watch.logger.info(STEP_RULE);
      surfaces.hints.end();
      surfaces.troubleshooting.check(surfaces.hints.errors(), true, outcome);
    },
  });
  const {translate} = surfaces;
  let shownTitle = '';
  return {
    connector,
    maintain: async (action, target) => {
      const runKey = machine.helpers.newNonce();
      try {
        return await runMaintenance(
          stepsOf(maintenancePortsOf(ports), () => undefined),
          maintenanceInputOf(target, runKey),
          action,
          new AbortController().signal,
        );
      } finally {
        await killConnection(
          {helper: machine.helpers, freePort: machine.freeSocksPort},
          machine.folders.registry,
          maintenanceConnectionKey(target, runKey),
        );
      }
    },
    killLocalServer: hostString =>
      killConnection(
        {helper: machine.helpers, freePort: machine.freeSocksPort},
        machine.folders.registry,
        hostString,
      ),
    options: {
      family: 'ssh-remote',
      connector,
      presenter: surfaces.presenter,
      cancellable: false,
      allowsTrust: false,
      startTitle: target => {
        // A new connect starts here: a stage without a message of its own has nothing before it to keep.
        shownTitle = '';
        const title = startTitleOf(aliasOf(target));
        return textOfId(title.id as FailureStringId, translate, title.values);
      },
      titleOf: phase => {
        if (phase.name === 'opened') {
          // The stage with no text: the progress shows the host alone, whatever stage came before it.
          shownTitle = '';
          return shownTitle;
        }
        const title = phaseTitleOf(phase);
        // A stage without a message of its own keeps the one shown before it.
        if (title !== undefined) {
          shownTitle = textOfId(
            title.id as FailureStringId,
            translate,
            title.values,
          );
        }
        return shownTitle;
      },
    },
  };
}
