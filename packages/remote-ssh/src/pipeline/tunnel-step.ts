/**
 * @fileoverview The step that opens the window's tunnel to the server: through the connection's SOCKS relay, the path
 * the default settings select, or through a second `ssh` run in its own terminal, to the server's port or to its
 * socket. The second `ssh` owns the window's port, so the step waits for the line that says its forwards are set up,
 * checks that ours was among them, and only then waits for the port to accept a connection.
 */

import type {Scheduler} from 'lib-helper';
import {
  type Dialer,
  type LocalPort,
  openForwardedTunnel,
  openRelayTunnel,
  selectTunnelPath,
  type TunnelPath,
  type TunnelSettings,
  type WaitLimits,
} from 'lib-forwarding';
import {type HostChannel, linesOfScript} from 'lib-host';
import type {Logger} from 'lib-log';
import type {StartedServer} from 'lib-server';
import {
  type Classification,
  connectWaitMilliseconds,
  CLIENT_FORWARDING_DISABLED,
  CONNECTION_CLOSED_TEXT,
  type FailureHint,
  FORWARDING_PROHIBITED_HINT,
  type Forward,
  type LoginTarget,
  type Invocation,
  LineSplitter,
  type LoginTerminals,
  openTunnelSession,
  PromptReader,
  type ConnectWaitSettings,
  type TunnelSession,
  type TerminalEnd,
  type TerminalLogin,
} from 'lib-ssh';
import {isAborted, portOf} from './connect.ts';
import {clientRefusal, ofClassification} from './failure.ts';
import {busyRangeReason, type PortChoice} from './port-choice.ts';
import {logSshLines, withoutAnswer} from './ssh-log.ts';
import type {
  ConnectInput,
  ConnectionLease,
  ConnectSteps,
  StepFailure,
} from './steps.ts';

/** What the window gets besides the tunnel: the variables of its extension host and its environment tunnels. */
interface WindowEnvironment {
  extensionHostEnv: Readonly<Record<string, string | null>>;
  environmentTunnels: readonly unknown[];
}

/** What the step is made of. */
export interface TunnelStepDependencies {
  /** The settings that select the tunnel's path, as they are now. */
  settings: () => TunnelSettings;
  local: LocalPort;
  scheduler: Scheduler;
  limits: WaitLimits;
  /** The dialer through the connection's SOCKS relay on `socksPort`; the extension gives lib-forwarding's `socksDialer`. */
  dialerFor(socksPort: number): Dialer;
  /** The window's port on this machine's loopback, never one of `skipped`, or why none is free. */
  chooseLocalPort(skipped?: ReadonlySet<number>): Promise<PortChoice>;
  /** The window's environment for the connection that is being set up. */
  environment(): WindowEnvironment;
  /** The login terminals of the editor. */
  terminals: LoginTerminals;
  /** Keeps `hint` for the session, as the hint store does. */
  recordHint(hint: FailureHint): void;
  /** The tunnel run for one forward: the local port and where it leads on the host. */
  tunnelInvocation(forward: Forward): Invocation;
  /** The tunnel run's target, whose own login line, not a hop's, lets the tunnel's input be written. */
  tunnelTarget(): LoginTarget;
  /** What the tunnel run is fed on its input at once: its command, when the host's RemoteCommand is in effect. */
  tunnelInput(): string | undefined;
  /** Shows the tunnel login's questions for this connect and answers the terminal; the handle takes an input down. */
  attachQuestions(
    login: TerminalLogin,
    input: ConnectInput,
  ): {onQuestion(text: string): void; dispose(): void};
  /** Whether ssh has warned, in this connect, that it disabled port forwarding itself after a changed host key. */
  warnedForwardingDisabled(): boolean;
  /** Whether ssh has reported, in this connect, that the host's sshd prohibited a forward. */
  prohibitedForwarding(): boolean;
  /** `remote.SSH.showLoginTerminal`, read once per attempt. */
  revealLoginTerminals(): boolean;
  /** What decides the length of the connect wait, which also bounds a question of the tunnel login that nobody can see. */
  connectWait(): ConnectWaitSettings;
  logger: Logger;
}

/** How long the second `ssh`'s port may take to accept a connection once its forwards are set up. */
const FORWARD_READY_MILLISECONDS = 10_000;

/**
 * How long the connection that proves the second `ssh`'s port accepting stays open on a first resolve, before the
 * forward counts as carrying it. A host that refuses the forward has ssh close such a connection within a few
 * milliseconds (measured 10 ms on a local host), so the bound covers a slow link.
 */
const FORWARD_REFUSAL_MILLISECONDS = 500;

/** The failure of a host whose sshd forbids TCP forwarding: the dialog's reason, and the hint the terminal and the record show. */
const FORWARDING_REFUSED: StepFailure = {
  kind: 'forwardingDisabled',
  reason: {id: 'forwardingRefused'},
  hints: [FORWARDING_PROHIBITED_HINT],
};

/** The failure of a connection whose ssh disabled forwarding itself after a changed host key: its own reason and hint, never the server's. */
const FORWARDING_DISABLED_BY_CLIENT: StepFailure = {
  kind: 'forwardingDisabled',
  ...(CLIENT_FORWARDING_DISABLED.reason === undefined
    ? {}
    : {reason: CLIENT_FORWARDING_DISABLED.reason}),
  hints: CLIENT_FORWARDING_DISABLED.hints,
};

/** How long the host may take to say whether the server listens, once the second ssh's proving connection was closed. */
const LISTEN_CHECK_MILLISECONDS = 5_000;

/** The failure of a refused forward that nothing named: the connection closed, with no hint. */
const FORWARD_CLOSED: StepFailure = {
  kind: 'channelClosed',
  reason: {text: CONNECTION_CLOSED_TEXT},
};

/**
 * The failure of a refused forward: the changed host key's own when ssh warned of it, the server's when ssh reported
 * the forward administratively prohibited, else the connection closed.
 */
function refusedFailure(dependencies: {
  warnedForwardingDisabled(): boolean;
  prohibitedForwarding(): boolean;
}): StepFailure {
  if (dependencies.warnedForwardingDisabled()) {
    return FORWARDING_DISABLED_BY_CLIENT;
  }
  return dependencies.prohibitedForwarding()
    ? FORWARDING_REFUSED
    : FORWARD_CLOSED;
}

/** The reason of a tunnel whose port never accepted: "Error establishing tunnel (Max wait time exhausted)." */
const MAX_WAIT_EXHAUSTED = {
  id: 'S067',
  values: [{id: 'S089', values: []}],
} as const;

/**
 * The failure of a tunnel that did not open, on any path: no reason of its own, so the dialog names only the host.
 * The tunnel's own text (S067) comes with the reason that carries values.
 */
const NOT_OPENED: Awaited<ReturnType<ConnectSteps['openTunnel']>> = {
  kind: 'failed',
  failure: {kind: 'unknown'},
};

/** The failure of a tunnel with no local port: the busy range's reason, or none when no range was searched. */
function notOpenedFor(
  chosen: Exclude<PortChoice, {port: number}>,
): TunnelResult {
  return 'busyRange' in chosen
    ? {
        kind: 'failed',
        failure: {kind: 'unknown', reason: busyRangeReason(chosen.busyRange)},
      }
    : NOT_OPENED;
}

/** What the log says of a tunnel terminal that ended before its forwards were ready: how it ended, and whether it printed. */
function endedDetail(end: TerminalEnd): string {
  let ending = 'ended without an exit code';
  if (end.code !== undefined) {
    ending = `exit code ${String(end.code)}`;
  } else if (end.reason !== 'process' && end.reason !== 'unknown') {
    ending = 'ended by the window';
  }
  const output = end.hadOutput ? '' : ', no output';
  return `the tunnel ssh ended before its forwards were ready: ${ending}${output}`;
}

/** What the log says of a window tunnel that did not open and had told the log nothing of why. */
function relayNotOpenedDetail(
  outcome: Exclude<
    Awaited<ReturnType<typeof openRelayTunnel>>,
    {kind: 'open'} | {kind: 'relayRefused'}
  >,
): string {
  if (outcome.kind === 'listenFailed') {
    const code = outcome.code === undefined ? '' : ` (${outcome.code})`;
    return `the window tunnel did not open: its local port could not be listened on: ${outcome.detail}${code}`;
  }
  return 'the window tunnel did not open: no probe of its port worked before the bound';
}

/** What the step gives when it opens a tunnel. */
type TunnelResult = Awaited<ReturnType<ConnectSteps['openTunnel']>>;

/** The forward the second `ssh` sets up: the server's port on the second-ssh path, its socket on the socket path. */
function forwardFor(
  path: 'secondSsh' | 'socket',
  localPort: number,
  server: StartedServer,
): Forward {
  const {endpoint} = server;
  if (path === 'secondSsh' && endpoint.kind === 'port') {
    return {kind: 'local', localPort, remotePort: endpoint.port};
  }
  if (path === 'socket' && endpoint.kind === 'socket') {
    return {kind: 'socket', localPort, socketPath: endpoint.path};
  }
  throw new Error(
    path === 'secondSsh'
      ? 'the second-ssh path needs a port endpoint'
      : 'the socket path needs a socket endpoint',
  );
}

/** What the tunnel's listeners hear when its `ssh` ends without being asked to. */
const TUNNEL_ENDED = 'the tunnel ssh ended';

/** What the tunnel tells about its own end: once, and only for an end nobody asked for. */
function endOf(session: TunnelSession): {
  asked(): void;
  onClosed(listener: (detail: string) => void): void;
} {
  const listeners: Array<(detail: string) => void> = [];
  const state = {ended: false, asked: false};
  session.onEnd(() => {
    if (state.asked) {
      return;
    }
    state.ended = true;
    for (const listener of listeners.splice(0)) {
      listener(TUNNEL_ENDED);
    }
  });
  return {
    asked: () => {
      state.asked = true;
    },
    onClosed: listener => {
      if (state.ended) {
        listener(TUNNEL_ENDED);
      } else if (!state.asked) {
        listeners.push(listener);
      }
    },
  };
}

/** The tunnel through a second `ssh` in its own terminal, to the server's port or socket. */
async function openTerminalTunnel(
  dependencies: TunnelStepDependencies,
  path: 'secondSsh' | 'socket',
  given: Parameters<ConnectSteps['openTunnel']>,
): Promise<TunnelResult> {
  const [input, lease, server, onWaiting, cancellation, onSettingUp] = given;
  if (isAborted(cancellation)) {
    return CANCELLED;
  }
  const chosen = await dependencies.chooseLocalPort();
  if (!('port' in chosen)) {
    return notOpenedFor(chosen);
  }
  onSettingUp?.();
  const localPort = chosen.port;
  if (isAborted(cancellation)) {
    return CANCELLED;
  }
  const forward = forwardFor(path, localPort, server);
  const revealed = dependencies.revealLoginTerminals();
  const session = openTunnelSession(
    dependencies.terminals,
    dependencies.tunnelInvocation(forward),
    dependencies.tunnelTarget(),
    localPort,
    revealed,
    dependencies.tunnelInput(),
  );
  let stall: (() => void) | undefined;
  let refuse: ((classified: Classification) => void) | undefined;
  const unreachable = new Promise<'unreachable'>(resolve => {
    stall = () => {
      resolve('unreachable');
    };
  });
  const reader = new PromptReader(
    dependencies.scheduler,
    connectWaitMilliseconds(dependencies.connectWait()),
    {
      onQuestion: text => {
        questions?.onQuestion(text);
      },
      onUnreachable: () => {
        stall?.();
      },
    },
  );
  const questions = revealed
    ? undefined
    : dependencies.attachQuestions({terminal: session, reader}, input);
  const refusedByClient = new Promise<Classification>(resolve => {
    refuse = resolve;
  });
  // The tunnel's terminal holds nothing but ssh, so all of its lines are ssh's own.
  const sshOutput = new LineSplitter(line => {
    logSshLines(dependencies.logger, [withoutAnswer(line)], undefined);
    const refusal = clientRefusal(line);
    if (refusal !== undefined) {
      refuse?.(refusal);
    }
  });
  session.onOutput(text => {
    reader.push(text);
    sshOutput.push(text);
  });
  function takeDown(): void {
    reader.stop();
    questions?.dispose();
  }
  const cancelled = new Promise<'cancelled'>(resolve => {
    cancellation.addEventListener(
      'abort',
      () => {
        resolve('cancelled');
      },
      {once: true},
    );
  });
  const gate = await Promise.race([
    session.gate,
    unreachable,
    cancelled,
    refusedByClient,
  ]);
  takeDown();
  if (gate === 'cancelled') {
    session.stop();
    return CANCELLED;
  }
  if (gate === 'unreachable') {
    session.stop();
    return {kind: 'failed', failure: {kind: 'timeout'}};
  }
  if ('hints' in gate) {
    session.stop();
    gate.hints.forEach(hint => {
      dependencies.recordHint(hint);
    });
    return {kind: 'failed', failure: ofClassification(gate)};
  }
  if (gate.kind === 'forwardFailed') {
    dependencies.logger.warn(`the tunnel's forward failed: ${gate.line}`);
    // The port is never probed or connected, since nothing here listens on it. The window waits as for a port that never
    // accepts, for the same fixed bound whatever the connect timeout is, and fails with the same reason.
    session.stop();
    onWaiting();
    const hold: {cancel?: () => void} = {};
    const elapsed = new Promise<'elapsed'>(resolve => {
      hold.cancel = dependencies.scheduler.setTimer(
        FORWARD_READY_MILLISECONDS,
        () => {
          resolve('elapsed');
        },
      );
    });
    const held = await Promise.race([elapsed, cancelled]);
    hold.cancel?.();
    return held === 'cancelled'
      ? CANCELLED
      : {
          kind: 'failed',
          failure: {kind: 'unknown', reason: MAX_WAIT_EXHAUSTED},
        };
  }
  if (gate.kind === 'ended') {
    return {
      kind: 'failed',
      failure: {kind: 'unknown', logDetail: endedDetail(gate.end)},
    };
  }
  onWaiting();
  const opening = openForwardedTunnel({
    local: dependencies.local,
    scheduler: dependencies.scheduler,
    localPort,
    limits: {
      ...dependencies.limits,
      readyMilliseconds: FORWARD_READY_MILLISECONDS,
    },
    // After a connect has worked the refusal stays a reconnection; on a first resolve a refused forward fails the
    // connect at once, whatever the exec server setting is.
    ...(input.isReconnection
      ? {}
      : {refusalMilliseconds: FORWARD_REFUSAL_MILLISECONDS}),
    stopSession: () => {
      session.stop();
    },
  });
  const outcome = await Promise.race([opening, cancelled]);
  if (outcome === 'cancelled') {
    // The session is the tunnel: stopped, there is nothing left for the wait to hand over, and it ends at its bound.
    session.stop();
    return CANCELLED;
  }
  if (outcome.kind === 'forwardRefused') {
    dependencies.logger.warn(
      'the host refused the forward of the tunnel: the port closed the connection that proved it accepting',
    );
    // Over a socket the refusal is of stream-local forwarding, which the TCP setting does not name: the connection closed.
    return {
      kind: 'failed',
      failure:
        path === 'socket'
          ? FORWARD_CLOSED
          : await secondSshRefusal(dependencies, lease, server, cancellation),
    };
  }
  if (outcome.kind !== 'open') {
    return {
      kind: 'failed',
      failure: {kind: 'unknown', reason: MAX_WAIT_EXHAUSTED},
    };
  }
  const {extensionHostEnv, environmentTunnels} = dependencies.environment();
  const end = endOf(session);
  return {
    kind: 'done',
    value: {
      opened: {
        address: outcome.address,
        extensionHostEnv,
        environmentTunnels,
      },
      close: () => {
        end.asked();
        outcome.close();
      },
      onClosed: listener => {
        end.onClosed(listener);
      },
    },
  };
}

/**
 * The script that tells whether the server's port is in the listening state on one of the addresses `ipv4Addresses` or `ipv6Addresses` name
 * (extended regular expressions over the addresses as the kernel's tables write them: a word each, the bytes of an IPv4
 * address reversed), from `/proc/net/tcp` and `/proc/net/tcp6`. It prints one line, with a marker that no `ssh` output
 * carries.
 */
function listenScriptOf(ipv4Addresses: string, ipv6Addresses: string): string {
  return [
    'hex=$(printf "%04X" "$SERVER_PORT")',
    'listening="^ *[0-9]+: (%s):$hex [0-9A-F]+:[0-9A-F]+ 0A "',
    `if grep -qiE "$(printf "$listening" "${ipv4Addresses}")" /proc/net/tcp 2>/dev/null ||`,
    `   grep -qiE "$(printf "$listening" "${ipv6Addresses}")" /proc/net/tcp6 2>/dev/null; then`,
    '  echo remote-oss-listening=yes',
    'else',
    '  echo remote-oss-listening=no',
    'fi',
    '',
  ].join('\n');
}

/** Whether the server is up on the host at all: its port listens on any address, which is what a refused forward needs to be told from a gone server. */
export const LISTEN_ANYWHERE_SCRIPT = listenScriptOf('[0-9A-F]+', '[0-9A-F]+');

/**
 * Whether the server listens on an address that `127.0.0.1:<port>` reaches: the IPv4 loopback and the IPv4 wildcard in
 * `tcp`, and in `tcp6` the wildcard and the IPv4-mapped loopback (a dual-stack listener takes IPv4 connections). A
 * server that listens on another address only, the one `remote.SSH.bindHost` names, is not one the second ssh's forward
 * reaches: its connections close because of that address, not because the host forbids forwarding.
 */
export const LISTEN_REACHABLE_SCRIPT = listenScriptOf(
  '0100007F|00000000',
  '00000000000000000000000000000000|0000000000000000FFFF00000100007F',
);

/** Whether the host says that `port` listens; undefined when the check could not be run. */
async function serverListens(
  channel: HostChannel,
  port: number,
  cancellation: AbortSignal,
  script: string,
): Promise<boolean | undefined> {
  const lines = await linesOfScript(channel, {
    script,
    interpreter: 'posixShell',
    environment: {SERVER_PORT: String(port)},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (lines === undefined) {
    return undefined;
  }
  const answer = lines.find(line => line.startsWith('remote-oss-listening='));
  return answer === undefined ? undefined : answer.endsWith('yes');
}

/**
 * The failure of a second ssh whose proving connection was closed: the changed host key's own when ssh warned of it;
 * else the server's, when the host says the server listens (so the sshd forbade the forward); else the connection
 * closed, also when the check failed or ran out of time. The second ssh's terminal carries no line that names the cause.
 */
async function secondSshRefusal(
  dependencies: TunnelStepDependencies,
  lease: ConnectionLease,
  server: StartedServer,
  cancellation: AbortSignal,
): Promise<StepFailure> {
  if (dependencies.warnedForwardingDisabled()) {
    return FORWARDING_DISABLED_BY_CLIENT;
  }
  const bound = new AbortController();
  const timer = dependencies.scheduler.setTimer(
    LISTEN_CHECK_MILLISECONDS,
    () => {
      bound.abort();
    },
  );
  const listens = await serverListens(
    lease.channel,
    portOf(server),
    AbortSignal.any([cancellation, bound.signal]),
    LISTEN_REACHABLE_SCRIPT,
  ).catch(() => undefined);
  timer();
  dependencies.logger.info(
    refusalLine('closedBeforeReply', listens, portOf(server)),
  );
  return listens === true ? FORWARDING_REFUSED : FORWARD_CLOSED;
}

/** The log line of the check that ended a refused-looking run, naming the fact that decided it. */
function refusalLine(
  cause: 'closedBeforeReply' | 'unreachable',
  fact: boolean | undefined,
  port: number,
): string {
  if (cause === 'closedBeforeReply') {
    if (fact === true) {
      return `the relay closed every connection and the server's port ${String(port)} listens on the host: the forward is refused`;
    }
    return fact === false
      ? `the relay closed every connection and the server's port ${String(port)} does not listen on the host: the server is gone`
      : `the relay closed every connection and the check of the server's port ${String(port)} gave no answer: the forward is not taken as refused`;
  }
  return fact === true
    ? "the relay cannot be reached and the connection's ssh is still alive: the forward is missing"
    : "the relay cannot be reached and the connection's ssh has ended: not a refused forward";
}

/** How many times a window port taken before its listen is chosen again, within the range, before the connect fails. */
const LISTEN_RETRIES = 20;

/** The failure of a connect that was cancelled while the tunnel was being opened. */
const CANCELLED: TunnelResult = {kind: 'failed', failure: {kind: 'cancelled'}};

/**
 * The step that names the window tunnel's path and opens the tunnel on it. The path is read from the settings once,
 * the first time it is asked for, and the step opens the tunnel on that path, so the pipeline's bound and the step
 * cannot disagree. The step is made for one connect, so the choice lasts for that connect alone.
 */
export function openTunnelStep(
  dependencies: TunnelStepDependencies,
): Pick<ConnectSteps, 'tunnelPath' | 'openTunnel'> {
  let chosen: TunnelPath | undefined;
  function tunnelPath(): TunnelPath {
    chosen ??= selectTunnelPath(dependencies.settings());
    return chosen;
  }
  async function openTunnel(
    ...given: Parameters<ConnectSteps['openTunnel']>
  ): Promise<TunnelResult> {
    const [, lease, server, onWaiting, cancellation, onSettingUp] = given;
    const path = tunnelPath();
    if (path !== 'socks') {
      return openTerminalTunnel(dependencies, path, given);
    }
    const skipped = new Set<number>();
    let chosen = await dependencies.chooseLocalPort(skipped);
    if (!('port' in chosen)) {
      return notOpenedFor(chosen);
    }
    onSettingUp?.();
    const dialer = dependencies.dialerFor(lease.socksPort);
    let connectionLost = false;
    const stopNotices = lease.onNotice(notice => {
      if (notice.type === 'transportLost' || notice.type === 'helperGone') {
        connectionLost = true;
      }
    });
    function openOn(localPort: number) {
      return openRelayTunnel({
        dialer,
        local: dependencies.local,
        scheduler: dependencies.scheduler,
        target: {kind: 'port', port: portOf(server)},
        localPort,
        limits: dependencies.limits,
        onLine: line => {
          dependencies.logger.info(line);
        },
        onWaiting,
        // One check at the end of the run of closed probes: when its fact does not hold, the probing goes on to the bound.
        confirmRefusal: async cause => {
          const fact =
            cause === 'closedBeforeReply'
              ? await serverListens(
                  lease.channel,
                  portOf(server),
                  cancellation,
                  LISTEN_ANYWHERE_SCRIPT,
                )
              : !connectionLost;
          dependencies.logger.info(refusalLine(cause, fact, portOf(server)));
          return fact === true;
        },
      });
    }
    let outcome = await openOn(chosen.port);
    // Another window can take the chosen port between its search and this listen, as both search by connecting.
    for (
      let retries = 0;
      outcome.kind === 'listenFailed' &&
      outcome.code === 'EADDRINUSE' &&
      retries < LISTEN_RETRIES;
      retries++
    ) {
      skipped.add(chosen.port);
      dependencies.logger.info(
        `the window port ${String(chosen.port)} was taken before its listen (EADDRINUSE): choosing another`,
      );
      chosen = await dependencies.chooseLocalPort(skipped);
      if (!('port' in chosen)) {
        stopNotices();
        return notOpenedFor(chosen);
      }
      outcome = await openOn(chosen.port);
    }
    stopNotices();
    if (outcome.kind === 'relayRefused') {
      return {kind: 'failed', failure: refusedFailure(dependencies)};
    }
    if (outcome.kind !== 'open') {
      return {
        kind: 'failed',
        failure: {kind: 'unknown', logDetail: relayNotOpenedDetail(outcome)},
      };
    }
    const {extensionHostEnv, environmentTunnels} = dependencies.environment();
    let closeRan = false;
    return {
      kind: 'done',
      value: {
        opened: {
          address: outcome.address,
          extensionHostEnv,
          environmentTunnels,
        },
        close: () => {
          if (closeRan) {
            return;
          }
          closeRan = true;
          outcome.close();
        },
        onClosed: outcome.onClosed,
      },
    };
  }
  return {tunnelPath, openTunnel};
}
