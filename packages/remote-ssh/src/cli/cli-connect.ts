/**
 * @fileoverview The connect's path through the editor's command-line program: place it, start it with a control token,
 * reach its control port through the window's tunnel, check that it requires its token, authenticate, and give the
 * window a local bridge. A window's first resolve waits for the first `serve`, which installs and starts the server, so
 * the connection's notification shows the download and the install while they last; a reconnection resolves at once
 * and its first connection serves. A failure before the control is authenticated falls back to the direct install;
 * a `serve` that fails fails the resolve; one after the resolve closes the window's transport and shows the failure.
 */

import {SERVER_DOWNLOAD_STALL_MILLISECONDS} from '../pipeline/bounds.ts';
import {busyRangeReason} from '../pipeline/port-choice.ts';
import type {Connected, Failed} from 'lib-authority';
import type {Logger} from 'lib-log';
import {
  type CliControl,
  insideSessionLine,
  openCliControl,
  type Plan,
  type ProbedHost,
  type StartedServer,
} from 'lib-server';
import {
  type FailureDetail,
  ofCliDownloadStalled,
  ofCliServe,
  ofStart,
  ofTransfer,
} from '../pipeline/failure.ts';
import type {
  ConnectInput,
  ConnectionLease,
  ConnectSteps,
  TunnelOpening,
} from '../pipeline/steps.ts';
import type {SharedCli, SharedCliStore} from 'lib-ssh';
import type {CliBridgeLoss} from './cli-bridge.ts';

/** The error a CLI that requires a token gives to a challenge with another token. */
const BAD_TOKEN = 'CodeError(AuthChallengeBadToken)';

/** The logger's levels by the CLI's, from trace (0) to critical (5), which the log has no level of its own for. */
const LOG_LEVELS = [
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'error',
] as const;

/** The detail of a CLI that did not require its token: the connect fails rather than use it. */
export const TOKEN_NOT_REQUIRED = 'the CLI did not require its token';

/** What the CLI path gives the connect. */
export type CliConnectResult =
  | {
      kind: 'connected';
      connected: Connected;
      /** The control connection the window's bridge rides on, for the exec server of the window. */
      control: CliControl;
      release(): void;
      onTransport: (listener: (event: 'lost' | 'closed') => void) => () => void;
    }
  | {kind: 'failed'; failure: FailureDetail}
  | {kind: 'fallback'; cause: string};

/** What the CLI path needs besides the steps. */
export interface CliConnectContext {
  input: ConnectInput;
  lease: ConnectionLease;
  host: ProbedHost;
  plan: Extract<Plan, {kind: 'cli'}>;
  steps: ConnectSteps;
  logger: Logger;
  /** The editor's commit and quality, which `serve` names: the CLI expands its server template only for its own. */
  serve: {commit: string; quality: string};
  /** The value of `remote.SSH.useExecServer`, which the reason of a failed start depends on. */
  useExecServer: boolean;
  /** Builds the window's failure from a detail, as the connect does for its own failures. */
  failedOf: (detail: FailureDetail) => Failed;
  /** How long a later window waits for the program its connection shares to take the shared token. */
  takeUpMilliseconds: number;
  /** Called once the window's local port to the program is open, before the server is served: the resolve has completed. */
  onWindowPortOpen: () => void;
  /** Shows a stage of the server's setup, or of the window's connection to it, in the connection's notification. */
  onServerPhase: (
    phase:
      {kind: 'downloading'} | {kind: 'installing'} | {kind: 'settingUpTunnel'},
  ) => void;
  cancellation: AbortSignal;
}

/** A failure as the fallback's log line names it: its kind, and its detail when it has one. */
function causeOf(detail: FailureDetail): string {
  return detail.logDetail === undefined
    ? detail.kind
    : `${detail.kind}: ${detail.logDetail}`;
}

/** What the CLI path needs to reach and authenticate the CLI's control connection. */
export type CliControlContext = Pick<
  CliConnectContext,
  | 'input'
  | 'lease'
  | 'host'
  | 'plan'
  | 'steps'
  | 'logger'
  | 'useExecServer'
  | 'takeUpMilliseconds'
  | 'cancellation'
> &
  Partial<Pick<CliConnectContext, 'onServerPhase'>>;

/** The CLI started, reached and authenticated: its control connection, and what gives everything back. */
interface OpenedControl {
  kind: 'opened';
  control: CliControl;
  server: StartedServer;
  tunnel: TunnelOpening;
  /** Hears the end of the control connection; the listener runs once. */
  onControlEnded: (listener: () => void) => void;
  /** Closes the control connection and the tunnel, and stops the CLI this window started. */
  abandon: () => Promise<void>;
  /** Stops the CLI this window started. */
  stop: () => Promise<void>;
  /**
   * What the window's release does to the CLI: nothing when the connection shares it, since the connection server stops
   * it when it ends; the stop when this window started it and couldn't share it.
   */
  stopAtRelease: () => Promise<void>;
}

/** A control connection reached through a tunnel, before any token is given. */
interface ReachedControl {
  control: CliControl;
  tunnel: TunnelOpening;
  onControlEnded: (listener: () => void) => void;
}

/** Reaches the control port of the CLI that `server` names through a tunnel; the cause when it can't. */
async function controlOf(
  context: CliControlContext,
  server: StartedServer,
): Promise<ReachedControl | {cause: string}> {
  const {input, lease, steps, cancellation} = context;
  const tunnelResult = await steps.openTunnel(
    input,
    lease,
    server,
    () => undefined,
    cancellation,
  );
  if (tunnelResult.kind === 'failed') {
    return {cause: `no tunnel to the CLI: ${tunnelResult.failure.kind}`};
  }
  const tunnel: TunnelOpening = tunnelResult.value;
  const stream = await steps.connectControl(tunnel.opened.address.port);
  if (stream === undefined) {
    tunnel.close();
    return {cause: 'the CLI refused a control connection'};
  }
  let controlEnded: Array<() => void> = [];
  stream.onClose(() => {
    for (const listener of controlEnded) {
      listener();
    }
    controlEnded = [];
  });
  return {
    control: openCliControl(stream),
    tunnel,
    onControlEnded: listener => {
      controlEnded.push(listener);
    },
  };
}

/** Nothing to do: the stop of a CLI another window or the connection server owns. */
function noStop(): Promise<void> {
  return Promise.resolve();
}

/**
 * The control of the CLI the connection already runs, which `shared` names: reached through a tunnel and given the
 * token the record keeps, within the take-up bound. None when any of that fails, which the log line says, ending
 * with what the window does `otherwise`.
 */
async function takenUp(
  context: CliControlContext,
  shared: SharedCli,
  otherwise: string,
): Promise<OpenedControl | undefined> {
  const server: StartedServer = {
    endpoint: {kind: 'port', port: shared.port},
    processId: 0,
    connectionToken: shared.connectionToken,
    reused: true,
  };
  const reached = await controlOf(context, server);
  if ('cause' in reached) {
    context.logger.info(
      `the CLI the connection shares can't be reached (${reached.cause}): ${otherwise}`,
    );
    return undefined;
  }
  const {control, tunnel} = reached;
  const answer = await withinBound(
    control.authenticate(shared.controlToken),
    context.takeUpMilliseconds,
  );
  if (answer?.kind !== 'authenticated') {
    control.close();
    tunnel.close();
    context.logger.info(
      `the CLI the connection shares didn't take its token (${answer?.kind ?? 'no answer'}): ${otherwise}`,
    );
    return undefined;
  }
  function closeBoth(): Promise<void> {
    control.close();
    tunnel.close();
    return noStop();
  }
  return {
    kind: 'opened',
    control,
    server,
    tunnel,
    onControlEnded: reached.onControlEnded,
    abandon: closeBoth,
    stop: noStop,
    stopAtRelease: noStop,
  };
}

/** What `running` gives, or none when `milliseconds` pass first. */
async function withinBound<Value>(
  running: Promise<Value>,
  milliseconds: number,
): Promise<Value | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const outlasted = new Promise<undefined>(resolve => {
    timer = setTimeout(resolve, milliseconds, undefined);
  });
  const result = await Promise.race([running, outlasted]);
  clearTimeout(timer);
  return result;
}

/**
 * The CLI's control for this connect: the one the connection already shares, when its record names one that takes the
 * shared token; else a new one, placed, started with a control token, reached through a tunnel, checked to require its
 * token, authenticated, and stored in the record for the connection's later windows. A failure before the window
 * resolves falls back to the direct install.
 */
async function openControl(
  context: CliControlContext,
): Promise<
  | OpenedControl
  | {kind: 'failed'; failure: FailureDetail}
  | {kind: 'fallback'; cause: string}
> {
  const {input, lease, host, plan, steps, logger, cancellation} = context;
  const sharedCli = lease.storedRecord?.sharedCli;
  if (sharedCli !== undefined) {
    const shared = await takenUp(context, sharedCli, 'starting another');
    if (shared !== undefined) {
      return shared;
    }
  }
  // The script prints its download progress lines only while it fetches the CLI, so the first of them shows the
  // download at that moment, and the step's installing phase follows at the first unpack; a host that already has
  // the CLI prints neither, so it sees neither stage.
  let downloadShown = false;
  let installingShown = false;
  const installed = await steps.installCli(
    input,
    lease,
    host,
    plan,
    phase => {
      if (
        !downloadShown &&
        phase.kind === 'progress' &&
        phase.step === 'download'
      ) {
        downloadShown = true;
        context.onServerPhase?.({kind: 'downloading'});
      } else if (!installingShown && phase.kind === 'installing') {
        installingShown = true;
        context.onServerPhase?.({kind: 'installing'});
      }
    },
    cancellation,
  );
  if (installed.kind === 'failed') {
    return {
      kind: 'fallback',
      cause: causeOf(ofTransfer(installed.failure)),
    };
  }
  const controlToken = steps.newSecret();
  const started = await steps.startCli(
    input,
    lease,
    host,
    plan,
    controlToken,
    cancellation,
  );
  if (started.kind === 'failed') {
    return {
      kind: 'fallback',
      cause: causeOf(
        ofStart(started.failure, {useExecServer: context.useExecServer}),
      ),
    };
  }
  for (const notice of started.notices) {
    if (notice.kind === 'startedInsideSession') {
      logger.warn(insideSessionLine(notice));
    }
  }
  const processId = started.server.processId;
  function stop(): Promise<void> {
    return steps.stopCli(input, lease, host, plan, processId);
  }
  const reached = await controlOf(context, started.server);
  if ('cause' in reached) {
    await stop();
    return {kind: 'fallback', cause: reached.cause};
  }
  const {control, tunnel} = reached;

  async function abandon(): Promise<void> {
    control.close();
    tunnel.close();
    await stop();
  }

  const probe = await control.authenticate(steps.newSecret());
  if (probe.kind !== 'challengeRefused' || probe.message !== BAD_TOKEN) {
    await abandon();
    logger.warn(`the CLI accepted a token it did not issue: ${probe.kind}`);
    return {
      kind: 'failed',
      failure: {kind: 'serverStart', logDetail: TOKEN_NOT_REQUIRED},
    };
  }
  const authenticated = await control.authenticate(controlToken);
  if (authenticated.kind !== 'authenticated') {
    await abandon();
    return {
      kind: 'fallback',
      cause: `the CLI refused its token: ${authenticated.kind}`,
    };
  }
  const shared = await shareCli(context, started.server, controlToken);
  if (shared.kind === 'kept') {
    // Another window shared its program first: this one takes that up, before its first serve, and stops its own.
    const other = await takenUp(
      context,
      shared.sharedCli,
      'this window keeps its own',
    );
    if (other !== undefined) {
      await abandon();
      return other;
    }
  }
  return {
    kind: 'opened',
    control,
    server: started.server,
    tunnel,
    onControlEnded: reached.onControlEnded,
    abandon,
    stop,
    stopAtRelease: shared.kind === 'stored' ? noStop : stop,
  };
}

/**
 * Offers the CLI this window started to the connection's record, in place of the one the window found there, for the
 * connection's later windows and for the connection server, which stops it when it ends. What the connection did
 * with it: a connection that shares another program by then keeps it and names it.
 */
async function shareCli(
  context: CliControlContext,
  server: StartedServer,
  controlToken: string,
): Promise<SharedCliStore> {
  const {input, lease, host, plan, steps, logger} = context;
  if (server.endpoint.kind !== 'port') {
    return {kind: 'declined'};
  }
  // The record keeps what a direct window left in it: the program's part is added beside it.
  const stored = await lease
    .storeSharedCli(
      {
        ...(lease.storedRecord ?? {
          remotePort: 0,
          operatingSystem: host.operatingSystem,
          architecture: host.architecture,
          temporaryFolder: host.temporaryFolder,
          connectionToken: '',
        }),
        sharedCli: {
          port: server.endpoint.port,
          controlToken,
          connectionToken: server.connectionToken,
          stopScript: steps.stopCliScript(
            input,
            lease,
            host,
            plan,
            server.processId,
          ),
        },
      },
      lease.storedRecord?.sharedCli?.controlToken ?? null,
    )
    .catch((): SharedCliStore => ({kind: 'declined'}));
  logger.info(SHARE_LINES[stored.kind]);
  return stored;
}

/** The log line of each outcome of a window's offer of its CLI. */
const SHARE_LINES: Readonly<Record<SharedCliStore['kind'], string>> = {
  stored: 'the CLI is shared with the connection',
  kept: 'another window shared its CLI first: this window takes that one up',
  declined: "the connection didn't take the CLI: this window stops it",
};

/** The failure of a resolve whose first `serve` did not serve. */
function ofFirstServe(loss: CliBridgeLoss): FailureDetail {
  if (loss.kind === 'serveFailed') {
    return ofCliServe(loss.error, loss.errorLine);
  }
  return loss.kind === 'downloadStalled'
    ? ofCliDownloadStalled(SERVER_DOWNLOAD_STALL_MILLISECONDS / 1000)
    : {kind: 'serverStart'};
}

/** Runs the CLI path. */
export async function connectOverCli(
  context: CliConnectContext,
): Promise<CliConnectResult> {
  const {lease, steps, logger} = context;
  const opened = await openControl(context);
  if (opened.kind !== 'opened') {
    return opened;
  }
  const {control, server, tunnel, abandon, stopAtRelease} = opened;
  const serveParams = {
    commit: context.serve.commit,
    quality: context.serve.quality,
    connectionToken: server.connectionToken,
    useLocalDownload: false,
  };
  const resolving = !context.input.isReconnection;
  // A relay the first serve no longer waits for is of no use to the program.
  const firstServeEnded = new AbortController();
  const archive = resolving
    ? steps.delegatedArchive(
        context.input,
        AbortSignal.any([context.cancellation, firstServeEnded.signal]),
      )
    : undefined;
  const bridge = await steps.openBridge(
    control,
    serveParams,
    {
      onServeLog: line => {
        logger[LOG_LEVELS[line.level] ?? 'info'](line.text);
      },
      onControlEnded: opened.onControlEnded,
    },
    context.plan.cliDataFolder,
    archive,
  );
  if (bridge !== undefined && 'busyRange' in bridge) {
    await abandon();
    return {
      kind: 'failed',
      failure: {kind: 'unknown', reason: busyRangeReason(bridge.busyRange)},
    };
  }
  if (bridge === undefined) {
    await abandon();
    return {kind: 'fallback', cause: 'no local port for the bridge'};
  }
  context.onWindowPortOpen();
  if (resolving) {
    const served = await bridge.firstServe().finally(() => {
      firstServeEnded.abort();
    });
    if (served.kind !== 'serving') {
      await abandon();
      return {kind: 'failed', failure: ofFirstServe(served)};
    }
    context.onServerPhase({kind: 'settingUpTunnel'});
  }
  let released = false;
  function giveBack(): void {
    lease.release();
  }
  return {
    kind: 'connected',
    control,
    connected: {
      ...tunnel.opened,
      address: bridge.address,
      connectionToken: serveParams.connectionToken,
      trusted: false,
    },
    release: () => {
      if (released) {
        return;
      }
      released = true;
      bridge.close();
      tunnel.close();
      // The lease goes back once the stop has settled, which the step bounds: the stop runs over the lease's channel.
      void stopAtRelease().then(giveBack, giveBack);
    },
    onTransport: listener => {
      let active = true;
      bridge.onLost((cause: CliBridgeLoss) => {
        if (!active) {
          return;
        }
        if (cause.kind === 'serveFailed') {
          const detail = ofCliServe(cause.error, cause.errorLine);
          logger.warn(
            `the CLI could not serve: ${cause.error.kind}: ${cause.errorLine ?? JSON.stringify(cause.error)}`,
          );
          steps.presentLateFailure(context.failedOf(detail));
          listener('closed');
        } else {
          listener('lost');
        }
      });
      tunnel.onClosed(detail => {
        if (active) {
          logger.warn(`the tunnel to the CLI ended: ${detail}`);
          listener('lost');
        }
      });
      return () => {
        active = false;
      };
    },
  };
}

/** What the CLI path gives an exec server: the control connection held, with no server and no window tunnel. */
export type CliHoldResult =
  | {
      kind: 'held';
      control: CliControl;
      release: () => void;
      onTransport: (listener: (event: 'lost' | 'closed') => void) => () => void;
    }
  | {kind: 'failed'; failure: FailureDetail}
  | {kind: 'fallback'; cause: string};

/**
 * Runs the CLI path as far as the authenticated control connection and holds it, for an exec server: no `serve`, since
 * no VS Code server on the host belongs to this window, and no bridge. The control connection's end, or the end of the
 * tunnel it rides on, is the lost transport.
 */
export async function holdOverCli(
  context: CliControlContext,
): Promise<CliHoldResult> {
  const {lease, logger} = context;
  const opened = await openControl(context);
  if (opened.kind !== 'opened') {
    return opened;
  }
  let released = false;
  const listeners: Array<() => void> = [];
  function ended(): void {
    if (!released) {
      for (const listener of listeners) {
        listener();
      }
    }
  }
  opened.onControlEnded(ended);
  opened.tunnel.onClosed(detail => {
    logger.warn(`the tunnel to the CLI ended: ${detail}`);
    ended();
  });
  function giveBack(): void {
    lease.release();
  }
  return {
    kind: 'held',
    control: opened.control,
    release: () => {
      if (released) {
        return;
      }
      released = true;
      opened.control.close();
      opened.tunnel.close();
      // The lease goes back once the stop has settled, which the step bounds: the stop runs over the lease's channel.
      void opened.stopAtRelease().then(giveBack, giveBack);
    },
    onTransport: listener => {
      function wrapped(): void {
        listener('lost');
      }
      listeners.push(wrapped);
      return () => {
        listeners.splice(listeners.indexOf(wrapped), 1);
      };
    },
  };
}
