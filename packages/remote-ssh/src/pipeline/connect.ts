/**
 * @fileoverview The connect pipeline (R1): the steps of one connect in their order, with the phase events the
 * window shows, a bound on every wait of the machine's that could otherwise hang, the cancellation between steps,
 * and the one place where a failure of any step becomes the failure the window gets. What the connect has made (the
 * client install lock, the lease on the connection, the window's tunnel) is given back on every failure, also when a step throws or finishes
 * after it was given up on; on success it goes to the window. The waits for the user (the platform question, the
 * login's questions, the licence) have no limit of their own.
 */

import type {Connected, Failed} from 'lib-authority';
import {shouldApplyDefaults} from 'lib-forwarding';
import type {Logger} from 'lib-log';
import type {SessionCheck, SharedRecord} from 'lib-ssh';
import {
  type CliControl,
  insideSessionLine,
  type ProbedHost,
  type StartedServer,
  type TransferPhase,
} from 'lib-server';
import {
  CONNECT_WAIT_TIMEOUT,
  directInstallRefusal,
  execServerNotSetUp,
  type FailureContext,
  type FailureDetail,
  failedWith,
  ofPlan,
  ofProbe,
  ofStart,
  ofTransfer,
} from './failure.ts';
import {connectOverCli, holdOverCli} from '../cli/cli-connect.ts';
import type {ForwardingPlans} from '../environment/forwarding.ts';
import {
  hostPlatformLine,
  loginShellLine,
  listeningLine,
  resolvedLine,
  resolverLine,
} from '../diagnostics/log-content.ts';
import {PLATFORM_OF_PROBE} from './platform.ts';
import type {
  ClientLockHold,
  ConnectInput,
  ConnectionLease,
  ConnectionTerms,
  ConnectSteps,
  ConnectWaits,
  StepFailure,
  StepResult,
  TunnelOpening,
} from './steps.ts';

/** What the window is told while the connect runs, in the order the steps happen. */
export type PhaseEvent =
  | {kind: 'initializing'; quiet?: true}
  | {kind: 'promptShown'}
  /** The stage that has no text: it opens the progress with the host's title alone. */
  | {kind: 'opened'}
  | {kind: 'runningPreconnectScript'}
  | {kind: 'waitingForOtherWindow'}
  /** The host's lock is held by another connect: `retry` is the attempts that found it held. */
  | {kind: 'waitingForHostLock'; retry: number}
  | {kind: 'downloading'}
  | {kind: 'downloadingLocally'}
  | {kind: 'copyingWithScp'}
  | {kind: 'installing'}
  | {kind: 'serverDownloadPercent'; percent: number}
  | {kind: 'settingUpTunnel'}
  | {kind: 'waitingForForwarding'};

/** What one connect is given besides its steps. */
export interface ConnectOptions {
  cancellation: AbortSignal;
  onPhase: (event: PhaseEvent) => void;
  /**
   * Called each time the connection step opens: the host reported its platform, or the window joined a connection
   * whose record holds it. Nothing before it means the host was reached.
   */
  onHostReported?: () => void;
  /** Called once the window's local port to the host's program is open, on the CLI path, before the server is served. */
  onWindowPortOpen?: () => void;
  /** The value of `remote.SSH.maxReconnectionAttempts`, as the user wrote it. */
  maximumReconnectionAttempts: unknown;
  /** How long the pre-connection script may take, with its question to the user. */
  preconnectMilliseconds: number;
  /** How long a later window waits for the command-line program its connection shares to take its token. */
  cliTakeUpMilliseconds: number;
  logger: Logger;
  /** The editor's commit and quality, which the CLI path's `serve` names. */
  serve: {commit: string; quality: string};
  /** The effective value of `remote.SSH.useExecServer`, read when the connect starts: false in the manual bootstrap. */
  useExecServer: boolean;
  /** Whether `remote.SSH.localServerDownload` turns the manual bootstrap on, read when the connect starts. */
  manualBootstrap: boolean;
  /** The lines of the settings listing, as the settings are when the connect starts. */
  settingLines: readonly string[];
  /** Writes the editor version, the extension and the platform to the log when the window has not yet. */
  writeWindowStart: () => void;
}

/** How a bounded step ended when it did not give its value. */
type Interrupted = 'cancelled' | 'timeout';

/** The port of a server that listens on one; a server on a socket must not reach a path that needs a port. */
export function portOf(server: StartedServer): number {
  if (server.endpoint.kind !== 'port') {
    throw new Error('a socket-mode server reached the port path');
  }
  return server.endpoint.port;
}

/** Whether the signal has been aborted by now; read through a call because it changes while a step runs. */
export function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * Runs `work` with a signal that ends at the caller's cancellation or at the limit; a step with no limit is ended by the
 * cancellation alone. The result does not wait for a step that ignores its signal; what such a step gives later is
 * handed to `discard`, so that it is not leaked.
 */
async function bounded<Value>(
  work: (signal: AbortSignal) => Promise<Value>,
  milliseconds: number | undefined,
  cancellation: AbortSignal,
  discard: (late: Value) => void,
): Promise<{value: Value} | {interrupted: Interrupted}> {
  if (cancellation.aborted) {
    return {interrupted: 'cancelled'};
  }
  const timeout = new AbortController();
  const timer =
    milliseconds === undefined
      ? undefined
      : setTimeout(() => {
          timeout.abort();
        }, milliseconds);
  const signal = AbortSignal.any([cancellation, timeout.signal]);
  const ended = new Promise<'ended'>(resolve => {
    signal.addEventListener('abort', () => {
      resolve('ended');
    });
  });
  const running = work(signal);
  const result = await Promise.race([running.then(value => ({value})), ended]);
  clearTimeout(timer);
  if (result === 'ended') {
    running.then(discard, () => undefined);
    return {interrupted: isAborted(cancellation) ? 'cancelled' : 'timeout'};
  }
  return result;
}

/** The phase a transfer stage is, or none for a stage the window does not show. */
function phaseOfTransfer(phase: TransferPhase): PhaseEvent | undefined {
  switch (phase.kind) {
    case 'downloading':
    case 'downloadingLocally':
    case 'installing':
      return {kind: phase.kind};
    case 'copying':
      return {kind: 'copyingWithScp'};
    default:
      return phase.step === 'download'
        ? {kind: 'serverDownloadPercent', percent: phase.percent}
        : undefined;
  }
}

/** What happened to the connection after the connect: lost (it may come back) or closed (it will not). */
export type TransportEvent = 'lost' | 'closed';

/** A connect that worked: what the window gets, and the end of the connection when the window ends. */
export interface Connection {
  connected: Connected;
  /** The control connection of the command-line program the window's bridge rides on; none for a direct install. */
  control?: CliControl;
  /** The TCP port the server listens on at the host's loopback. */
  serverPort: number;
  /** The window's agent link and display plans, which set its terminals' environment. */
  forwarding: ForwardingPlans;
  /** Asks the connection whether its session still answers, which an attempt does when core starts a reconnection. */
  checkSession(): Promise<SessionCheck>;
  /** Closes the tunnel and gives the lease on the connection back; the connector calls it when the window ends. */
  release(): void;
  /** Hears what happens to the connection's transport; the returned function stops it. */
  onTransport(listener: (event: TransportEvent) => void): () => void;
}

/** A connect that held the command-line program's control connection and no server, for an exec server. */
export interface ControlConnection {
  control: CliControl;
  /** Closes the control connection and the tunnel, and gives the lease back. */
  release(): void;
  /** Hears the loss of the control connection; the returned function stops it. */
  onTransport(listener: (event: TransportEvent) => void): () => void;
}

/** What a connect is for: the window's own server, or the control connection alone. */
type Purpose = 'window' | 'control';

/** What a connect has made so far, to give back when it fails; the tunnel is last, and it is the window's to close. */
interface Held {
  lease?: ConnectionLease | undefined;
  /** The alias's client install lock, from the open of the window's connection until its install phase is over. */
  clientLock?: ClientLockHold | undefined;
  /** Whether an attempt of this connect took the client lock over, which every later attempt of it carries on. */
  tookOver?: boolean | undefined;
}

/** The text of anything a step throws. */
function messageOf(caught: unknown): string {
  return String(caught);
}

/** What the window's failure says around its detail: the attempt, and what the step found. */
function contextOf(
  input: ConnectInput,
  options: ConnectOptions,
  step: StepFailure,
): FailureContext {
  return {
    attempt: input.attempt,
    isReconnection: input.isReconnection,
    maximumReconnectionAttempts: options.maximumReconnectionAttempts,
    userAlreadyNotified: step.userAlreadyNotified ?? false,
    hints: step.hints ?? [],
    diagnostics: step.diagnostics ?? [],
  };
}

/** The checks that come first, in the order of their failures. */
const CHECKS = ['checkConfigFile', 'checkStartSettings', 'validate'] as const;

/** One connect: runs the steps in order and returns the connection, or the failure. */
export function connect(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
): Promise<Connection | Failed> {
  return runConnect(input, steps, options, 'window');
}

/**
 * One connect for an exec server: the same steps up to the command-line program's control connection, which it holds
 * and returns. No server is started and no window tunnel is opened, and a host with no command-line program is refused
 * with the reason rather than served by a direct install.
 */
export function connectControl(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
): Promise<ControlConnection | Failed> {
  return runConnect(input, steps, options, 'control');
}

function runConnect(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
  purpose: 'window',
): Promise<Connection | Failed>;
function runConnect(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
  purpose: 'control',
): Promise<ControlConnection | Failed>;
async function runConnect(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
  purpose: Purpose,
): Promise<Connection | ControlConnection | Failed> {
  const held: Held = {};

  function failure(step: StepFailure): Failed {
    held.clientLock?.release();
    held.lease?.release();
    const context = contextOf(input, options, step);
    if (step.sshExitStatus !== undefined) {
      options.logger.warn(
        step.sshExitStatus === null
          ? 'ssh ended on a signal'
          : `ssh exited with status ${String(step.sshExitStatus)}`,
      );
    }
    options.logger.warn(`connect failed: ${step.kind}`);
    if (step.logDetail !== undefined) {
      options.logger.warn(`the ${step.kind} failure: ${step.logDetail}`);
    }
    return failedWith(step, context);
  }

  options.logger.info(
    resolverLine(input.rawHostString, input.attempt, input.isReconnection),
  );
  for (const line of options.settingLines) {
    options.logger.info(line);
  }
  options.writeWindowStart();
  try {
    const result = await runSteps(
      input,
      steps,
      options,
      held,
      failure,
      purpose,
    );
    if ('connected' in result) {
      await new Promise<void>(resolve => setTimeout(resolve, 2500));
      options.logger.info(
        resolvedLine(input.rawHostString, result.connected.address.port),
      );
    }
    return result;
  } catch (caught) {
    return failure({kind: 'unknown', logDetail: messageOf(caught)});
  }
}

/** The steps in their order; a failure is returned through `failure`, which gives back what `held` holds. */
async function runSteps(
  input: ConnectInput,
  steps: ConnectSteps,
  options: ConnectOptions,
  held: Held,
  failure: (step: StepFailure) => Failed,
  purpose: Purpose,
): Promise<Connection | ControlConnection | Failed> {
  const {cancellation} = options;

  /** A bounded step that gives a result; a result that is not its value is the failure to return. */
  async function runBounded<Value>(
    work: (signal: AbortSignal) => Promise<StepResult<Value>>,
    milliseconds: number | undefined,
    onTimeout: FailureDetail,
    discard: (late: Value) => void,
  ): Promise<{value: Value} | {failed: Failed}> {
    const result = await bounded(work, milliseconds, cancellation, late => {
      if (late.kind === 'done') {
        discard(late.value);
      }
    });
    if ('interrupted' in result) {
      return {
        failed: failure(
          result.interrupted === 'cancelled' ? {kind: 'cancelled'} : onTimeout,
        ),
      };
    }
    return result.value.kind === 'done'
      ? {value: result.value.value}
      : {failed: failure(result.value.failure)};
  }

  /** Runs a step whose failure must never fail the connect: it is logged and the connect goes on. */
  async function quietly(
    name: string,
    work: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await work();
    } catch (caught) {
      options.logger.warn(`${name} did not work: ${messageOf(caught)}`);
    }
  }

  /** Starts the default forwards of a connect that has worked, unless it is a reconnection; never awaited. */
  function startDefaultForwards(): void {
    if (shouldApplyDefaults(input.isReconnection)) {
      void quietly('the default forwards', () => steps.applyDefaults(input));
    }
  }

  function cancelled(): Failed | undefined {
    return cancellation.aborted ? failure({kind: 'cancelled'}) : undefined;
  }

  /** Ends the install phase: the client lock goes, so that a window of the same alias waiting for it goes on. */
  function installed(): void {
    held.clientLock?.release();
    held.clientLock = undefined;
  }

  if (purpose === 'window') {
    // Not waited for and not tied to the cancellation: a settings write of a window that is still resolving can wait
    // for the resolve, and waiting here held every connect at its first line (acceptance run 43793703309).
    void quietly('the legacy settings move', () =>
      steps.migrateLegacySettings(),
    );
    steps.warnOfDownloadMode();
  }
  options.onPhase({kind: 'initializing', quiet: true});
  for (const check of CHECKS) {
    const invalid = steps[check](input);
    if (invalid.kind === 'failed') {
      return failure(invalid.failure);
    }
  }
  // Shared, the install folder is checked by the start of a connection server, or once a joined one has no live server.
  if (steps.lookupBeforeConnection()) {
    const folder = steps.checkInstallFolder(input);
    if (folder.kind === 'failed') {
      return failure(folder.failure);
    }
  }
  if (input.attempt === 1) {
    const script = await runBounded(
      signal => steps.preconnect(input, signal),
      options.preconnectMilliseconds,
      {kind: 'preconnectFailed'},
      () => undefined,
    );
    if ('failed' in script) {
      return script.failed;
    }
  }
  const terms = await steps.decideTerms(input, cancellation);
  if (terms.kind === 'failed') {
    return failure(terms.failure);
  }
  const undecided = cancelled();
  if (undecided !== undefined) {
    return undecided;
  }
  let waits: ConnectWaits | undefined;
  if (steps.lookupBeforeConnection()) {
    const proxy = steps.checkProxy(input);
    if (proxy.kind === 'failed') {
      return failure(proxy.failure);
    }
    const located = await steps.locateClient(input);
    if (located.kind === 'failed') {
      return failure(
        await steps.holdLookupFailure(located.failure, cancellation),
      );
    }
    const unlocated = cancelled();
    if (unlocated !== undefined) {
      return unlocated;
    }
    waits = located.value;
  }
  /**
   * Opens the connection and probes the host with `attemptTerms`: the step failure to return, a failed connect already
   * given back, or the lease and the host.
   */
  async function connectAndProbe(
    attemptTerms: ConnectionTerms,
  ): Promise<
    | {failed: StepFailure}
    | {ended: Failed}
    | {lease: ConnectionLease; host: ProbedHost; waits: ConnectWaits}
  > {
    const connection = await steps.openConnection(
      input,
      attemptTerms,
      cancellation,
    );
    if (connection.kind === 'failed') {
      return {failed: connection.failure};
    }
    let opened = connection.value;
    held.lease = opened;
    options.onHostReported?.();
    if (opened.storedRecord === undefined) {
      // Nothing stored and live to reuse (a first connect, a retry after a failure): the progress shows from here with
      // the title alone. A reuse stays quiet, so that a reload of a connected window shows no progress.
      options.onPhase({kind: 'opened'});
    }
    const waitsOfLease = waits === undefined;
    waits ??= opened.waits;
    if (waits === undefined) {
      throw new Error('the connection was opened with no waits and no lookup');
    }
    // The lock is taken once the connection is open, so that a window joining another's login answers its question
    // through the connection server; it still covers the probe, the CLI's take-up and the install.
    if (purpose === 'window') {
      const clientLock = await steps.holdClientLock(
        input,
        () => {
          options.onPhase({kind: 'waitingForOtherWindow'});
        },
        cancellation,
      );
      if (clientLock.kind === 'failed') {
        return {ended: failure(clientLock.failure)};
      }
      held.clientLock = clientLock.value;
      // A retry finds the lock free and takes it with no takeover of its own, but it leases the alias's helper no more
      // than the first attempt did: the other window's install is still running behind it.
      held.tookOver = held.tookOver === true || clientLock.value.takenOver;
      if (held.tookOver) {
        const own = await steps.openOwnConnection(
          input,
          attemptTerms,
          cancellation,
        );
        if (own !== undefined) {
          opened.release();
          held.lease = undefined;
          if (own.kind === 'failed') {
            return {failed: own.failure};
          }
          options.logger.info(
            'the client lock was taken over: this connect uses a connection of its own',
          );
          opened = own.value;
          held.lease = opened;
          if (waitsOfLease && opened.waits !== undefined) {
            waits = opened.waits;
          }
        }
      }
    }
    const dropped = cancelled();
    if (dropped !== undefined) {
      return {ended: dropped};
    }
    const probed = await bounded(
      signal => steps.probe(input, opened, signal),
      waits.probeMilliseconds,
      cancellation,
      () => undefined,
    );
    if ('interrupted' in probed) {
      return {
        ended: failure(
          probed.interrupted === 'cancelled'
            ? {kind: 'cancelled'}
            : CONNECT_WAIT_TIMEOUT,
        ),
      };
    }
    if (probed.value.kind === 'failed') {
      return {failed: ofProbe(probed.value.failure)};
    }
    return {lease: opened, host: probed.value.host, waits};
  }

  let attempt = await connectAndProbe(terms.value);
  if ('failed' in attempt && attempt.failed.kind === 'brokenPipe') {
    // Ssh ended in its Linux broken pipe: the platform is asked before the failure is shown, once per connect, and the
    // choice is tried at once and kept nowhere.
    held.lease?.release();
    held.lease = undefined;
    // The first attempt's client lock goes with its lease: the retry takes the lock again, and would wait on this
    // window's own file while it stayed held.
    installed();
    const picked = await steps.pickAfterBrokenPipe(input, cancellation);
    const stopped = cancelled();
    if (stopped !== undefined) {
      return stopped;
    }
    if (picked === undefined) {
      return failure(attempt.failed);
    }
    attempt = await connectAndProbe({...terms.value, platform: picked});
  }
  if ('ended' in attempt) {
    return attempt.ended;
  }
  if ('failed' in attempt) {
    return failure(attempt.failed);
  }
  const {lease, host} = attempt;
  const tunnelWaits = attempt.waits;
  options.logger.info(hostPlatformLine(host));
  if (terms.value.platform === 'unknown') {
    options.logger.info(`Platform: ${PLATFORM_OF_PROBE[host.operatingSystem]}`);
  }
  const shellLine = loginShellLine(host);
  if (shellLine !== undefined) {
    options.logger.info(shellLine);
  }
  const forwarding = await steps.planForwarding(
    input,
    lease,
    host,
    cancellation,
  );

  /** Opens the window's tunnel to `server`, with the phases of its wait and its setup. */
  function tunnelTo(server: StartedServer, signal: AbortSignal) {
    return steps.openTunnel(
      input,
      lease,
      server,
      () => {
        options.onPhase({kind: 'waitingForForwarding'});
      },
      signal,
      () => {
        options.onPhase({kind: 'settingUpTunnel'});
      },
    );
  }

  /** The bound of the tunnel step: on the SOCKS path only, since a second `ssh` has bounds of its own and a login to wait for. */
  function tunnelBound(): number | undefined {
    return steps.tunnelPath() === 'socks'
      ? tunnelWaits.tunnelMilliseconds
      : undefined;
  }

  /** The window's connection over `tunnel` to `server`, with the settings write and the forwards of a connect that worked. */
  function connectionOver(
    tunnel: TunnelOpening,
    server: StartedServer,
  ): Connection {
    void quietly('the platform setting', () =>
      steps.rememberPlatform(input, host.operatingSystem),
    );
    startDefaultForwards();
    steps.linkAgent(lease, forwarding.agentLink);
    return {
      connected: {
        ...tunnel.opened,
        connectionToken: server.connectionToken,
        trusted: false,
      },
      serverPort: server.endpoint.kind === 'port' ? server.endpoint.port : 0,
      forwarding,
      checkSession: () => lease.checkSession(),
      release: () => {
        tunnel.close();
        lease.release();
      },
      onTransport: listener => {
        let tunnelEndActive = true;
        const stopLease = lease.onNotice(notice => {
          if (notice.type === 'transportLost') {
            listener('lost');
          } else if (notice.type === 'helperGone') {
            listener('closed');
          }
        });
        tunnel.onClosed(detail => {
          if (!tunnelEndActive) {
            return;
          }
          options.logger.warn(`the window tunnel ended: ${detail}`);
          listener('lost');
        });
        return () => {
          tunnelEndActive = false;
          stopLease();
        };
      },
    };
  }

  /**
   * The window's connection to the server a running connection server holds, when the host says it still runs on the
   * record's port in the record's data folder and it answers with the record's token; the old installs are pruned
   * there, as every direct install prunes, since only a direct install stores the record. None when any of that fails,
   * so that the full setup follows at the current settings.
   */
  async function heldServerConnection(
    record: SharedRecord,
  ): Promise<Connection | Failed | undefined> {
    const {dataFolder} = record;
    if (dataFolder === undefined) {
      options.logger.info(
        'the shared record names no data folder: setting the server up anew',
      );
      return undefined;
    }
    const held = await steps.heldServer(
      input,
      lease,
      host,
      dataFolder,
      cancellation,
    );
    if (held.kind !== 'alive' || held.port !== record.remotePort) {
      options.logger.info(
        `the held server is not running on port ${String(record.remotePort)} (${held.kind === 'alive' ? `its log names port ${String(held.port)}` : held.reason}): setting the server up anew`,
      );
      return cancelled();
    }
    const server: StartedServer = {
      endpoint: {kind: 'port', port: record.remotePort},
      processId: 0,
      connectionToken: record.connectionToken,
      reused: true,
    };
    const tunnel = await bounded(
      signal => tunnelTo(server, signal),
      tunnelBound(),
      cancellation,
      late => {
        if (late.kind === 'done') {
          late.value.close();
        }
      },
    );
    if ('interrupted' in tunnel || tunnel.value.kind !== 'done') {
      options.logger.info(
        "the held server's tunnel did not open: setting the server up anew",
      );
      return cancelled();
    }
    const opening = tunnel.value.value;
    const answers = await steps.serverAnswers(
      opening.opened.address,
      record.connectionToken,
      cancellation,
    );
    if (!answers) {
      opening.close();
      options.logger.info(
        'the held server did not answer with its token: setting the server up anew',
      );
      return cancelled();
    }
    options.logger.info(
      `the held server on port ${String(record.remotePort)} answered: using it`,
    );
    options.logger.info(listeningLine(record.remotePort));
    await afterReuse(dataFolder);
    installed();
    return connectionOver(opening, server);
  }

  /**
   * What a connect does on a server that was already running, in `dataFolder`, the folder it was installed in: prunes
   * the old installs there, then installs the default extensions the host lacks, before the window's remote extension
   * host starts.
   */
  async function afterReuse(dataFolder: string): Promise<void> {
    await pruneOldInstalls(dataFolder);
    await quietly('the default extensions', () =>
      steps.installExtensions(input, lease, cancellation, dataFolder),
    );
  }

  /**
   * Prunes the installs older than the five newest in `dataFolder`, or in the settings' data folder when none is given,
   * taking the locks as an install does (the host's system decides the method). A failure is only logged.
   */
  async function pruneOldInstalls(dataFolder?: string): Promise<void> {
    await quietly('the clean-up of old installs', async () => {
      const outcome = await steps.maintain(
        input,
        lease,
        'cleanup',
        cancellation,
        host,
        dataFolder,
      );
      if (outcome.kind !== 'done') {
        options.logger.warn(
          `the clean-up of old installs ended with ${outcome.kind}`,
        );
      }
    });
  }

  // A connection server another window started: its live server is used as it is when this connect is certainly a direct
  // install, as the held server is; else the folder is checked here and the full setup follows at the current settings.
  if (!steps.lookupBeforeConnection() && !lease.startedHelper) {
    if (
      purpose === 'window' &&
      lease.storedRecord !== undefined &&
      steps.certainlyDirect(input, host)
    ) {
      const takenUp = await heldServerConnection(lease.storedRecord);
      if (takenUp !== undefined) {
        return takenUp;
      }
    }
    const folder = steps.checkInstallFolder(input);
    if (folder.kind === 'failed') {
      return failure(folder.failure);
    }
  }
  let planned = steps.plan(input, host);
  if ('failure' in planned) {
    return failure(ofPlan(planned.failure));
  }
  const gate = await steps.gate(input, cancellation);
  const stopped = cancelled();
  if (stopped !== undefined) {
    return stopped;
  }
  if (gate.kind === 'licenceDeclined') {
    return failure({kind: 'licenceDeclined', reason: {id: 'S027'}});
  }
  if (gate.kind === 'cancelled') {
    return failure({kind: 'cancelled'});
  }
  if (purpose === 'control') {
    if (planned.plan.kind !== 'cli') {
      return failure(directInstallRefusal(options));
    }
    const holding = await holdOverCli({
      input,
      lease,
      host,
      plan: planned.plan,
      steps,
      logger: options.logger,
      useExecServer: options.useExecServer,
      takeUpMilliseconds: options.cliTakeUpMilliseconds,
      cancellation,
    });
    if (holding.kind === 'held') {
      const {control, release, onTransport} = holding;
      return {control, release, onTransport};
    }
    return (
      cancelled() ??
      failure(
        holding.kind === 'failed'
          ? holding.failure
          : execServerNotSetUp(holding.cause),
      )
    );
  }
  if (planned.plan.kind === 'cli') {
    const overCli = await connectOverCli({
      input,
      lease,
      host,
      plan: planned.plan,
      steps,
      logger: options.logger,
      serve: options.serve,
      useExecServer: options.useExecServer,
      failedOf: detail => failedWith(detail, contextOf(input, options, detail)),
      onWindowPortOpen: () => {
        options.onWindowPortOpen?.();
      },
      onServerPhase: options.onPhase,
      takeUpMilliseconds: options.cliTakeUpMilliseconds,
      cancellation,
    });
    if (overCli.kind === 'connected') {
      installed();
      void quietly('the platform setting', () =>
        steps.rememberPlatform(input, host.operatingSystem),
      );
      startDefaultForwards();
      steps.linkAgent(lease, forwarding.agentLink);
      return {
        connected: overCli.connected,
        control: overCli.control,
        serverPort: 0,
        forwarding,
        release: () => {
          overCli.release();
        },
        onTransport: listener => overCli.onTransport(listener),
      };
    }
    if (overCli.kind === 'failed') {
      return failure(overCli.failure);
    }
    const dropped = cancelled();
    if (dropped !== undefined) {
      return dropped;
    }
    options.logger.warn(
      `the CLI path failed (${overCli.cause}); installing the server directly`,
    );
    planned = steps.plan(input, host, {direct: true});
    if ('failure' in planned) {
      return failure(ofPlan(planned.failure));
    }
  }
  if (planned.plan.kind === 'download') {
    const transferred = await steps.transfer(
      input,
      lease,
      host,
      planned.plan,
      phase => {
        const event = phaseOfTransfer(phase);
        if (event !== undefined) {
          options.onPhase(event);
        }
      },
      cancellation,
    );
    if (transferred.kind === 'failed') {
      return failure(
        ofTransfer(transferred.failure, {
          step: planned.step,
          architecture: host.architecture,
          address: planned.plan.address,
        }),
      );
    }
  }
  const interrupted = cancelled();
  if (interrupted !== undefined) {
    return interrupted;
  }
  const started = await steps.start(
    input,
    lease,
    host,
    gate.acceptanceFlag,
    cancellation,
  );
  if (started.kind === 'failed') {
    return failure(
      ofStart(started.failure, {useExecServer: options.useExecServer}),
    );
  }
  installed();
  if (
    started.notices.some(notice => notice.kind === 'requirementsHelperMissing')
  ) {
    options.logger.warn(
      "the server has no requirements helper; the host's requirements weren't checked",
    );
  }
  for (const notice of started.notices) {
    if (notice.kind === 'startedInsideSession') {
      options.logger.warn(insideSessionLine(notice));
    }
  }
  if (started.server.endpoint.kind === 'port') {
    options.logger.info(listeningLine(started.server.endpoint.port));
  }
  // The direct install, which is the legacy mode and the exec server mode of an editor that names no CLI source, prunes
  // the old installs on every connect and reload, once this connect's server runs; a connect over the CLI never gets
  // here.
  if (started.server.reused) {
    await afterReuse(planned.plan.dataFolder);
  } else {
    await pruneOldInstalls();
  }
  const tunnel = await runBounded(
    signal => tunnelTo(started.server, signal),
    tunnelBound(),
    {kind: 'timeout'},
    late => {
      late.close();
    },
  );
  if ('failed' in tunnel) {
    return tunnel.failed;
  }
  const {endpoint} = started.server;
  if (endpoint.kind === 'port') {
    await quietly('the shared record', async () => {
      const stored = await lease.storeSharedRecord({
        remotePort: endpoint.port,
        operatingSystem: host.operatingSystem,
        architecture: host.architecture,
        temporaryFolder: host.temporaryFolder,
        connectionToken: started.server.connectionToken,
        agentLink: forwarding.agentLink,
        display: forwarding.display,
        dataFolder: planned.plan.dataFolder,
      });
      options.logger.info(
        `the shared record was ${stored ? 'stored' : 'declined by the connection'}`,
      );
    });
  } else {
    options.logger.info(
      `no shared record is stored: the server's endpoint is a ${endpoint.kind}`,
    );
  }
  return connectionOver(tunnel.value, started.server);
}
