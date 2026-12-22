/**
 * @fileoverview The ports of the connect pipeline: one function for each step it runs, with the results the
 * libraries already give. The pipeline knows the order and what a failure means; the steps know how to do the work
 * over the real client, helper, host and editor.
 */

import type {
  ByteStream,
  CliControl,
  CliInstallOutcome,
  CliServeParams,
  GateOutcome,
  HeldServerOutcome,
  MaintenanceOutcome,
  Plan,
  PlanFailure,
  ProbeOutcome,
  ProbedHost,
  RelayOutcome,
  RelaySink,
  ServerLogLine,
  StartedServer,
  StartOutcome,
  TransferOutcome,
  TransferPhase,
} from 'lib-server';
import type {Connected, Failed} from 'lib-authority';
import type {CliBridge} from '../cli/cli-bridge.ts';
import type {AgentLinkPlan} from '../environment/agent-link.ts';
import type {ForwardingPlans} from '../environment/forwarding.ts';
import type {PortRange, TunnelPath} from 'lib-forwarding';
import type {HostChannel, PlatformHint} from 'lib-host';
import type {
  ConnectionNotice,
  FailureHint,
  SessionCheck,
  SharedCliStore,
  SharedRecord,
} from 'lib-ssh';
import type {FailureDetail} from './failure.ts';
import type {RemotePlatform} from './platform.ts';

/** The target of a connect as the authority decoded it: a plain host string, or a host with a user and a port. */
export type ConnectTarget =
  | {kind: 'plain'; text: string}
  | {kind: 'host'; hostName: string; user?: string; port?: number};

/** What the window asks for. */
export interface ConnectInput {
  target: ConnectTarget;
  /** The host string exactly as the authority wrote it. */
  rawHostString: string;
  /** The record key of the connection helper the connect acquires; when absent, the target's connection identity, `payloadOf(sshTargetOf(target))`. */
  connectionKey?: string;
  /** The resolver call of the window: 1 for the first, more for each reconnection. */
  attempt: number;
  isReconnection: boolean;
  windowId: string;
  /** The window's folder or workspace, or none. */
  windowWorkspace: string | undefined;
}

/** The client install lock of a connect's alias, held. */
export interface ClientLockHold {
  /** Ends the hold, which removes the lock file; a second call does nothing. */
  release(): void;
  /** Whether the lock was taken over from a file four minutes old. */
  readonly takenOver: boolean;
}

/** A step that did not work: the failure and whatever the step knows to tell around it. */
export interface StepFailure extends FailureDetail {
  hints?: readonly FailureHint[];
  /** Set only by the pre-connection script, whose own dialog has told the user. */
  userAlreadyNotified?: boolean;
  diagnostics?: readonly string[];
  /** `ssh`'s exit status, or `null` when it ended on a signal, for the log; absent when the step has none. */
  sshExitStatus?: number | null;
}

/** The result of a step: its value, or why it did not work. */
export type StepResult<T> =
  {kind: 'done'; value: T} | {kind: 'failed'; failure: StepFailure};

/** What is decided about a connection before any `ssh` runs: the host's platform and the host's remote command. */
export interface ConnectionTerms {
  /** The platform the scripts are written for; `unknown` while the probe has still to find out. */
  platform: PlatformHint;
  /** Whether the host's own remote command runs for this connection (decided once, when `ssh` is started). */
  remoteCommandInEffect: boolean;
}

/** How long the probe and the tunnel may wait, in milliseconds, from the host's connect timeout. */
export interface ConnectWaits {
  probeMilliseconds: number;
  tunnelMilliseconds: number;
}

/** The connection to the host once the login is done: a channel for the server steps, and the end of it. */
export interface ConnectionLease {
  channel: HostChannel;
  /**
   * The waits the connection's host asks for, when the connection step found them itself: the shared step, whose
   * lookup is inside the acquire. None in terminal mode, where the lookup came first.
   */
  waits: ConnectWaits | undefined;
  /** The loopback port of the connection's SOCKS relay, which the window's tunnel rides. */
  socksPort: number;
  /** Whether this connect started the login of the connection: it was told `loginStarted` or `loginOwned`. A connect that joined a login already running, a reload's included, did not. */
  startedLogin: boolean;
  /** What an earlier window of the connection left for reuse; none when nothing was stored. */
  storedRecord: SharedRecord | undefined;
  /**
   * Whether this connect started the connection server, so that its start checked the install folder; a connect that
   * joined one another window started did not. The terminal mode's own session counts as started.
   */
  startedHelper: boolean;
  /** Leaves what a later window needs to reuse the server; true when the connection took it. */
  storeSharedRecord(record: SharedRecord): Promise<boolean>;
  /**
   * Offers the command-line program this window started in place of the one it found, named by its control token, or
   * of none; the connection keeps a program that replaced the one the window found, and names it.
   */
  storeSharedCli(
    record: SharedRecord,
    replacing: string | null,
  ): Promise<SharedCliStore>;
  /**
   * Asks the connection whether its session still answers, when the window's transport was lost: a session that does
   * not is ended. A connection with no helper to ask, the terminal mode's own session, is `unchecked`.
   */
  checkSession(): Promise<SessionCheck>;
  /** Gives the lease back, or ends the direct session; called once, after a failure or when the window ends. */
  release(): void;
  /** Hears the notices of the login; the returned function stops it. */
  onNotice(listener: (notice: ConnectionNotice) => void): () => void;
  /** Gives the answer to one of the login's questions; true when it reached `ssh`. */
  answer(promptId: number, text: string): Promise<boolean>;
  /** Cancels one of the login's questions; true when it was open. */
  refuse(promptId: number): Promise<boolean>;
}

/** What opening the window's tunnel gives: where the window connects, and what it can do over the tunnel. */
type OpenedTunnel = Omit<Connected, 'connectionToken' | 'trusted'>;

/** An open window tunnel and the way to close it. */
export interface TunnelOpening {
  opened: OpenedTunnel;
  /** Closes the tunnel; called once, when the window ends or when the connect is abandoned after the tunnel opened. */
  close(): void;
  /**
   * Calls `listener` once when the tunnel ends without being asked to (its listener failed, or its own session
   * ended), at once if it already has. A `close()` the caller asked for never calls it.
   */
  onClosed(listener: (detail: string) => void): void;
}

/** The server archive a connect downloads for the CLI: its address, and its relay, which reports each share received. */
export interface DelegatedArchive {
  address: string;
  relay(
    sink: RelaySink,
    onPercent: (percent: number) => void,
  ): Promise<RelayOutcome>;
}

/** The steps of one connect, each over the real thing in the extension and over a fake in a test. */
export interface ConnectSteps {
  /**
   * Moves the legacy `remote.SSH.defaultExtensionsIfInstalledLocally` of the user's settings into the editor's key; the
   * pipeline starts it at every resolve of a window, a reconnection included, before anything else, and does not wait for it: a
   * settings write of a window that is still resolving can wait for the resolve. It never fails.
   */
  migrateLegacySettings(): Promise<void>;
  /**
   * Warns, once at the start of every attempt of a window, that the manual bootstrap is on and the exec server is off;
   * nothing in another mode. It does not wait for the warning.
   */
  warnOfDownloadMode(): void;
  /** The SSH configuration files in effect, read and parsed before anything runs. */
  checkConfigFile(input: ConnectInput): StepResult<undefined>;
  /** The settings that decide how the server starts, checked before anything runs; a window's connect alone runs it. */
  checkStartSettings(input: ConnectInput): StepResult<undefined>;
  /** The target, checked before anything runs. */
  validate(input: ConnectInput): StepResult<undefined>;
  /** The install folder setting, checked before anything runs. */
  checkInstallFolder(input: ConnectInput): StepResult<undefined>;
  /**
   * The proxy settings, checked as URIs only when the connect sets up its own connection: a connect that joins a
   * running one neither checks nor applies them.
   */
  checkProxy(input: ConnectInput): StepResult<undefined>;
  /** The pre-connection script, when one is set; the pipeline calls it on the first attempt only. */
  preconnect(
    input: ConnectInput,
    cancellation: AbortSignal,
  ): Promise<StepResult<undefined>>;
  /**
   * Whether the client is looked up before the connection is opened: in terminal mode, where every connect starts its
   * own `ssh`. In shared mode the lookup runs inside the acquire, only when this window starts the helper, so a reload
   * that reuses a running helper runs no lookup.
   */
  lookupBeforeConnection(): boolean;
  /** Finds the `ssh` client and reads the host's configuration, which decides how long the later waits may take. */
  locateClient(input: ConnectInput): Promise<StepResult<ConnectWaits>>;
  /**
   * What a failed client lookup of the terminal mode ends in: the failure itself at once when the workspace is trusted;
   * otherwise it is held, as the login terminal is, until trust is granted (the failure), the connect wait ends (the
   * wait's failure) or the connect is cancelled.
   */
  holdLookupFailure(
    failure: StepFailure,
    cancellation: AbortSignal,
  ): Promise<StepFailure>;
  /**
   * Decides the platform and the remote command from the settings and the host string alone, and asks the user for
   * the platform when the settings do not say. It runs before any `ssh` does, so a question comes first; the wait
   * for the user's answer has no limit of its own.
   */
  decideTerms(
    input: ConnectInput,
    cancellation: AbortSignal,
  ): Promise<StepResult<ConnectionTerms>>;
  /**
   * Takes the alias's client install lock, waiting while another window of the editor holds it; `onWaiting` is called
   * when the wait begins. The connect holds it until its install phase is over.
   */
  holdClientLock(
    input: ConnectInput,
    onWaiting: () => void,
    cancellation: AbortSignal,
  ): Promise<StepResult<ClientLockHold>>;
  /**
   * Takes a lease from the connection server, or opens a direct session when it is off, and waits for the login.
   * The waits that are the machine's are bounded inside the client; the wait for the user's answers has no limit.
   */
  openConnection(
    input: ConnectInput,
    terms: ConnectionTerms,
    cancellation: AbortSignal,
  ): Promise<StepResult<ConnectionLease>>;
  /**
   * The connection of its own a connect makes after it took the client lock over: the shared mode's own login and
   * forward, kept for this window; none in terminal mode, whose connection is its own already.
   */
  openOwnConnection(
    input: ConnectInput,
    terms: ConnectionTerms,
    cancellation: AbortSignal,
  ): Promise<StepResult<ConnectionLease> | undefined>;
  probe(
    input: ConnectInput,
    lease: ConnectionLease,
    cancellation: AbortSignal,
  ): Promise<ProbeOutcome>;
  /**
   * The window's agent link and display, from the settings and the probe's facts, or the plans the connection's stored
   * record keeps; they make the window's environment for the rest of the connect.
   */
  planForwarding(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    cancellation: AbortSignal,
  ): Promise<ForwardingPlans>;
  /**
   * Makes a `link` plan's link on the host from a hidden terminal, and reads it back over the lease's channel once the
   * terminal ended; returns at once, and only logs a failure.
   */
  linkAgent(lease: ConnectionLease, plan: AgentLinkPlan): void;
  /** The install plan; `direct` plans without the CLI path, as its fallback does. */
  plan(
    input: ConnectInput,
    host: ProbedHost,
    options?: {direct: boolean},
  ):
    | {
        plan: Plan;
        /** The step that resolved the archive's address; none when the plan has no archive to download. */
        step?: 'override' | 'productTemplate' | 'builtInTable' | undefined;
      }
    | {failure: PlanFailure};
  /** Asks for the licence when the server needs it; the wait for the user's answer has no limit. */
  gate(input: ConnectInput, cancellation: AbortSignal): Promise<GateOutcome>;
  transfer(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    plan: Extract<Plan, {kind: 'download'}>,
    onPhase: (phase: TransferPhase) => void,
    cancellation: AbortSignal,
  ): Promise<TransferOutcome>;
  start(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    licenceAccepted: boolean,
    cancellation: AbortSignal,
  ): Promise<StartOutcome>;
  /** Places the CLI on the host, from the archive the plan's host gets, unless it is there already. */
  installCli(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    plan: Extract<Plan, {kind: 'cli'}>,
    onPhase: (phase: TransferPhase) => void,
    cancellation: AbortSignal,
  ): Promise<CliInstallOutcome>;
  /** Starts the placed CLI, which requires `controlToken` of every caller. */
  startCli(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    plan: Extract<Plan, {kind: 'cli'}>,
    controlToken: string,
    cancellation: AbortSignal,
  ): Promise<StartOutcome>;
  /**
   * Ends the CLI `startCli` started, while that process is still the CLI, and only that process: the server it started
   * stays for the host's other connections. It settles within the helper's request bound, whatever the host does.
   */
  stopCli(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    plan: Extract<Plan, {kind: 'cli'}>,
    processId: number,
  ): Promise<void>;
  /** The script that stops the CLI of `processId`, which the connection server runs when it ends. */
  stopCliScript(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    plan: Extract<Plan, {kind: 'cli'}>,
    processId: number,
  ): string;
  /**
   * The server archive the CLI may ask the window to download, as the plan resolved it; nothing when the plan
   * resolved no source.
   */
  delegatedArchive(
    input: ConnectInput,
    cancellation: AbortSignal,
  ): DelegatedArchive | undefined;
  /** Connects to the CLI's control port through a local port the tunnel opened; nothing when it refused. */
  connectControl(localPort: number): Promise<ByteStream | undefined>;
  /**
   * Opens the window's bridge over the authenticated control connection; the configured range when every port of it
   * was busy, and nothing when no other local port could be had. The first `serve` may delegate `archive`'s download.
   */
  openBridge(
    control: CliControl,
    serveParams: CliServeParams,
    events: {
      onServeLog(line: ServerLogLine): void;
      onControlEnded(listener: () => void): void;
    },
    cliDataFolder: string,
    archive?: DelegatedArchive,
  ): Promise<CliBridge | {busyRange: PortRange} | undefined>;
  /** A secret no earlier connect used: a control token, a server's connection token, or a token the CLI must refuse. */
  newSecret(): string;
  /** Shows the failure of a connect that had already given the window its connection. */
  presentLateFailure(failed: Failed): void;
  /**
   * Kills the host's servers, uninstalls them, or prunes the older installs, over the lease's session; the server stays
   * untouched on any failure.
   */
  maintain(
    input: ConnectInput,
    lease: ConnectionLease,
    action: 'kill' | 'uninstall' | 'cleanup',
    cancellation: AbortSignal,
    host?: ProbedHost,
    dataFolder?: string,
  ): Promise<MaintenanceOutcome>;
  /**
   * Whether this connect's plan for `host` is certainly the direct install, read from the plan's own inputs: the setting
   * off, a socket-mode start, a manual bootstrap, or no usable CLI source. False wherever it might be the CLI.
   */
  certainlyDirect(input: ConnectInput, host: ProbedHost): boolean;
  /**
   * Whether the server a shared record holds still runs in `dataFolder`, the record's, read on the host over the lease's
   * session; it starts nothing and takes no lock.
   */
  heldServer(
    input: ConnectInput,
    lease: ConnectionLease,
    host: ProbedHost,
    dataFolder: string,
    cancellation: AbortSignal,
  ): Promise<HeldServerOutcome>;
  /** Installs the default extensions on a server that was already running; a failure never fails the connect. */
  installExtensions(
    input: ConnectInput,
    lease: ConnectionLease,
    cancellation: AbortSignal,
    dataFolder?: string,
  ): Promise<void>;
  /**
   * The path the window's tunnel takes, read once for the connect. The pipeline bounds the tunnel step itself only
   * on the SOCKS path: a second `ssh` has its own bounds, and a login to wait for.
   */
  tunnelPath(): TunnelPath;
  /**
   * Whether the server at `address` answers with `connectionToken` as its own: any reply of the server but its refusal
   * of the token, within a bound of a few seconds. A server that is gone, hangs or refuses the token does not.
   */
  serverAnswers(
    address: {host: string; port: number},
    connectionToken: string,
    cancellation: AbortSignal,
  ): Promise<boolean>;
  /** Opens the window's port to the server through the connection; `onWaiting` fires if the port is slow to answer. */
  openTunnel(
    input: ConnectInput,
    lease: ConnectionLease,
    server: StartedServer,
    onWaiting: () => void,
    cancellation: AbortSignal,
    /** Told once the window's port is chosen, when the tunnel's own work begins: the stage "Setting up SSH tunnel". */
    onSettingUp?: () => void,
  ): Promise<StepResult<TunnelOpening>>;
  /**
   * Asks the user for the host's platform after `ssh` ended in a broken pipe during setup, with the pick's own words;
   * none when the user closed it or the connect was cancelled. It writes nothing: the choice is for one more attempt.
   */
  pickAfterBrokenPipe(
    input: ConnectInput,
    cancellation: AbortSignal,
  ): Promise<RemotePlatform | undefined>;
  /** Writes the platform the host reported to the settings after a connect has worked, where the settings ask for it. */
  rememberPlatform(
    input: ConnectInput,
    reported: ProbedHost['operatingSystem'],
  ): Promise<void>;
  /** Forwards the ports of `remote.SSH.defaultForwardedPorts`, as the setting is when the call is made. */
  applyDefaults(input: ConnectInput): Promise<void>;
}
