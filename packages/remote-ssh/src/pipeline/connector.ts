/**
 * @fileoverview The connector the resolver host runs: one pipeline connect for each resolve, its stages told to the
 * window, and the connection that worked held until the window ends or connects again, with what happens to its
 * transport passed on.
 */

import type {
  ConnectInput as HostConnectInput,
  ConnectPhase,
  Connected,
  Connector,
  DecodedTarget,
  Failed,
  FailureHint,
} from 'lib-authority';
import {
  type ExecServer,
  execServerOf,
  type WatchedExecServer,
  watchedExecServer,
} from 'lib-server';
import {forwardingEnvironment} from '../environment/forwarding.ts';
import {
  connect,
  connectControl,
  type Connection,
  type ConnectOptions,
  type ControlConnection,
  type PhaseEvent,
} from './connect.ts';
import {EXEC_SERVER_LOST, directInstallRefusal, failedWith} from './failure.ts';
import type {CancelSource} from 'lib-authority';
import type {SshTarget} from 'lib-ssh';
import {sshTargetOf} from './host-settings.ts';
import type {ConnectInput, ConnectSteps} from './steps.ts';

/** How a connect's resolve step ended: it connected, it failed, or it was cancelled (the user's Cancel or the window's end). */
export type ResolveOutcome = 'succeeded' | 'failed' | 'cancelled';

/** What the connector is made of. */
export interface ConnectorDependencies {
  /** Makes the steps of one connect, so what they share lives for that connect alone. */
  stepsFor: (onPhase: (event: PhaseEvent) => void) => ConnectSteps;
  /** Whether a connect runs in terminal mode (each window its own `ssh`); read once when the connect starts. */
  terminalMode: () => boolean;
  /** The options of one connect, except its cancellation and its phase listener, which the connector supplies. */
  options: Omit<
    ConnectOptions,
    'cancellation' | 'onPhase' | 'onHostReported' | 'onPlanned'
  >;
  /** Reveals the connection's log: what the progress's details link shows. */
  revealLog(): void;
  /** Makes these the only variables the window's terminals get from the extension, for the connect that worked. */
  applyTerminalEnvironment(variables: Readonly<Record<string, string>>): void;
  /** Told when a connect's resolve step has ended, with the hints of its failure (none when it worked) and how it ended. */
  resolveEnded?: (
    hints: readonly FailureHint[],
    outcome: ResolveOutcome,
  ) => void;
}

/** A set of listeners that each hear an event; one that throws does not keep it from the others. */
class Listeners<Event> {
  private readonly listeners = new Set<(event: Event) => void>();

  /** Adds `listener` and returns what removes it. */
  subscribe(listener: (event: Event) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Tells every listener. */
  tell(event: Event): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A listener's fault is its own; the others and the connect go on.
      }
    }
  }
}

/**
 * The stage the window is shown for a pipeline phase. The details link goes with `initializing`, with
 * `waitingForHostLock` and, in terminal mode, with `settingUpTunnel`, whatever the order of the stages; no other stage
 * carries it.
 */
function phaseOf(
  event: Exclude<PhaseEvent, {kind: 'promptShown'}>,
  terminalMode: boolean,
): ConnectPhase {
  if (event.kind === 'serverDownloadPercent') {
    return {name: event.kind, percent: event.percent};
  }
  if (event.kind === 'waitingForHostLock') {
    return {name: event.kind, retry: event.retry, details: true};
  }
  const details =
    event.kind === 'initializing' ||
    (event.kind === 'settingUpTunnel' && terminalMode);
  const quiet =
    (event.kind === 'initializing' && event.quiet === true) ||
    event.kind === 'settingUpTunnel';
  return {
    name: event.kind,
    ...(details ? {details: true as const} : {}),
    ...(quiet ? {quiet: true as const} : {}),
  };
}

/** The stage again, as a prompt is about to be shown: the same text, and not quiet. */
function promptedStage(stage: ConnectPhase): ConnectPhase {
  return {
    name: stage.name,
    ...(stage.percent === undefined ? {} : {percent: stage.percent}),
    ...(stage.retry === undefined ? {} : {retry: stage.retry}),
    ...(stage.details === true ? {details: true as const} : {}),
  };
}

/**
 * The pipeline's input for the host's, or nothing when the target is not an ssh-remote one: the host decodes with the
 * family's codec, so an ssh-remote resolver only gets ssh targets, and the other shapes have no `kind`.
 */
function pipelineInputOf(input: HostConnectInput): ConnectInput | undefined {
  const {target} = input;
  return 'kind' in target ? {...input, target} : undefined;
}

/** The failure of a target that is not an ssh-remote one: the window names the host, with no reason of its own. */
const NOT_SSH_TARGET: Failed = {
  kind: 'unknown',
  retryable: false,
  silent: false,
  userAlreadyNotified: false,
  hints: [],
  diagnostics: [],
};

/** The connection the window holds, the end of hearing its transport, and whether its transport was lost. */
interface Held {
  connection: Connection;
  target: SshTarget;
  terminalMode: boolean;
  stop: () => void;
  lost: boolean;
}

/** The control connection a nested window holds for its exec server, and its exec server. */
interface HeldExec {
  connection: ControlConnection;
  server: WatchedExecServer;
  stop: () => void;
  ended: boolean;
}

/** The connector of Remote - SSH, with what the window's commands read of its connection. */
export interface SshConnector extends Connector {
  /** The exec server of the window, which this connector always serves. */
  execServer: NonNullable<Connector['execServer']>;
  /**
   * The TCP port of the server of the connection the window holds; `none` while it holds none or its transport was
   * lost, since a reconnection's server may listen elsewhere. It never throws.
   */
  serverPort(): number | 'none';
  /**
   * The host of the connection the window holds and whether it was made in terminal mode; nothing while the window
   * holds none or its transport was lost.
   */
  heldHost(): {target: SshTarget; terminalMode: boolean} | undefined;
  /** Whether a connect is in progress: from its start until it ends, in any way. */
  connecting(): boolean;
  /**
   * Calls `listener` with the connect's target each time a connect's host reported its platform; gives back what
   * removes it.
   */
  onHostReported(listener: (target: DecodedTarget) => void): () => void;
}

function isConnection(result: Connection | Failed): result is Connection {
  return 'connected' in result;
}

/** The line a step of the connect's notification gives the log, or its percent for the server download. */
function progressLine(
  event: Exclude<PhaseEvent, {kind: 'promptShown'}>,
): string {
  switch (event.kind) {
    case 'serverDownloadPercent':
      return `Downloading VS Code Server: ${String(event.percent)}%`;
    case 'waitingForHostLock':
      return `Progress: ${event.kind} retry ${String(event.retry)}`;
    default:
      return `Progress: ${event.kind}`;
  }
}

/** How the log says what cancelled a connect. */
const CANCEL_SOURCES: Readonly<Record<CancelSource, string>> = {
  progress: "the user's Cancel on the progress notification",
  dispose: "the window's resolver is disposed",
};

/** The connector of Remote - SSH over its pipeline. */
export function connectorOf(dependencies: ConnectorDependencies): SshConnector {
  const phases = new Listeners<ConnectPhase>();
  const hostReported = new Listeners<DecodedTarget>();
  const lost = new Listeners<undefined>();
  const closed = new Listeners<undefined>();
  let running: AbortController | undefined;
  let held: Held | undefined;
  let heldExec: HeldExec | undefined;
  /** The exec server of the window's own connection, made on the first request and dropped with the connection. */
  let windowExec: {connection: Connection; server: ExecServer} | undefined;
  const execEnded = new Listeners<undefined>();

  /** Gives back the connection the window holds, and stops hearing its transport; `reason` is the log's reason. */
  function releaseHeld(reason: string): void {
    const current = held;
    held = undefined;
    if (current !== undefined) {
      dependencies.options.logger.info(
        `the held connection is given back: ${reason}`,
      );
      current.stop();
      current.connection.release();
    }
    windowExec = undefined;
  }

  /**
   * Core started a reconnection, so the window's transport was lost: asks the helper of the connection the window
   * holds whether its shared session still answers, and says what it found. A session that does not answer is ended,
   * so this attempt starts a fresh one instead of joining it.
   */
  async function checkHeldSession(): Promise<void> {
    const current = held;
    if (current === undefined) {
      return;
    }
    const found = await current.connection.checkSession();
    dependencies.options.logger.info(
      found === 'unchecked'
        ? 'the held connection could not be checked: its helper did not answer the check'
        : `the held connection was checked: ${found === 'alive' ? 'its session answers' : 'no live session answered: it did not within the bound and was ended, or there was none'}`,
    );
  }

  /** Gives back the control connection a nested window holds. */
  function releaseHeldExec(reason: string): void {
    const current = heldExec;
    heldExec = undefined;
    if (current !== undefined) {
      dependencies.options.logger.info(
        `the held exec server connection is given back: ${reason}`,
      );
      current.stop();
      current.connection.release();
    }
  }

  /** The failure of an exec server that cannot be served, built as a connect's failure is. */
  function refusal(
    input: ConnectInput,
    detail: Parameters<typeof failedWith>[0],
  ): Failed {
    return failedWith(detail, {
      attempt: input.attempt,
      isReconnection: input.isReconnection,
      maximumReconnectionAttempts:
        dependencies.options.maximumReconnectionAttempts,
      userAlreadyNotified: false,
      hints: [],
      diagnostics: [],
    });
  }

  /** The exec server of the window's own connection, which its control connection serves. */
  function windowExecServer(
    input: ConnectInput,
    current: Held,
  ): {execServer: ExecServer} | Failed {
    if (current.lost) {
      return refusal(input, EXEC_SERVER_LOST);
    }
    const {control} = current.connection;
    if (control === undefined) {
      return refusal(input, directInstallRefusal(dependencies.options));
    }
    if (windowExec?.connection !== current.connection) {
      windowExec = {
        connection: current.connection,
        server: watchedExecServer(execServerOf(control), listener => {
          const stops = [lost.subscribe(listener), closed.subscribe(listener)];
          return () => {
            for (const stop of stops) {
              stop();
            }
          };
        }),
      };
    }
    return {execServer: windowExec.server};
  }

  /**
   * Runs one pipeline connect for `input` with the window's stages told, and tells `resolveEnded` how it ended. A
   * connect that finished after the window was torn down is given back and answered with the cancelled failure.
   */
  async function pipelined<Result extends {release(): void}>(
    input: ConnectInput,
    terminalMode: boolean,
    pipeline: (
      steps: ConnectSteps,
      options: ConnectOptions,
    ) => Promise<Result | Failed>,
  ): Promise<Result | Failed> {
    const controller = new AbortController();
    running = controller;
    try {
      let told: ConnectPhase = {name: 'initializing', details: true};
      function onPhase(event: PhaseEvent): void {
        if (event.kind === 'promptShown') {
          phases.tell(promptedStage(told));
          return;
        }
        if (event.kind !== 'initializing' || event.quiet !== true) {
          // A quiet step shows no notification, so the log, which follows the notification, skips it too.
          dependencies.options.logger.info(progressLine(event));
        }
        told = phaseOf(event, terminalMode);
        phases.tell(told);
      }
      // The label is told once: with the CLI path when the plan says so, before the server is ready; in the other flows
      // only when the resolve has ended, whichever way, never for a cancel, so that the title and the indicator change in order.
      let labelHeld = false;
      function tellLabel(): void {
        if (!labelHeld) {
          return;
        }
        labelHeld = false;
        hostReported.tell({
          family: 'ssh-remote',
          target: input.target,
          rawHostString: input.rawHostString,
        });
      }
      let result: Result | Failed;
      try {
        result = await pipeline(dependencies.stepsFor(onPhase), {
          ...dependencies.options,
          cancellation: controller.signal,
          onPhase,
          onHostReported: () => {
            labelHeld = true;
          },
          onPlanned: kind => {
            if (kind === 'cli') {
              tellLabel();
            }
          },
        });
      } catch (caught) {
        dependencies.resolveEnded?.(
          [],
          controller.signal.aborted ? 'cancelled' : 'failed',
        );
        throw caught;
      }
      dependencies.resolveEnded?.(
        'release' in result ? [] : result.hints,
        controller.signal.aborted
          ? 'cancelled'
          : 'release' in result
            ? 'succeeded'
            : 'failed',
      );
      if ('release' in result && controller.signal.aborted) {
        // The window was torn down while the server started or the tunnel opened: give the connection back.
        result.release();
        return refusal(input, {kind: 'cancelled'});
      }
      if (
        !controller.signal.aborted &&
        !('kind' in result && result.kind === 'cancelled')
      ) {
        tellLabel();
      }
      return result;
    } finally {
      if (running === controller) {
        running = undefined;
      }
    }
  }

  return {
    async connect(hostInput): Promise<Connected | Failed> {
      const input = pipelineInputOf(hostInput);
      if (input?.isReconnection === true) {
        await checkHeldSession();
      }
      releaseHeld('a new connect starts');
      if (input === undefined) {
        return NOT_SSH_TARGET;
      }
      const terminalMode = dependencies.terminalMode();
      const result = await pipelined(input, terminalMode, (steps, options) =>
        connect(input, steps, options),
      );
      if (!isConnection(result)) {
        return result;
      }
      const stop = result.onTransport(event => {
        // A connection given back may still deliver an event already under way; only the held one counts.
        if (held?.connection === result) {
          if (event === 'lost') {
            held.lost = true;
          }
          (event === 'lost' ? lost : closed).tell(undefined);
        }
      });
      held = {
        connection: result,
        target: sshTargetOf(input.target),
        terminalMode,
        stop,
        lost: false,
      };
      const environment = forwardingEnvironment(result.forwarding);
      dependencies.applyTerminalEnvironment(environment);
      const names = Object.keys(environment);
      dependencies.options.logger.trace(
        `the terminal environments were updated: ${names.length === 0 ? 'no variables' : names.join(', ')}`,
      );
      return result.connected;
    },
    async execServer(hostInput): Promise<{execServer: ExecServer} | Failed> {
      const input = pipelineInputOf(hostInput);
      if (input === undefined) {
        return NOT_SSH_TARGET;
      }
      if (held !== undefined) {
        return windowExecServer(input, held);
      }
      if (heldExec !== undefined && !heldExec.ended) {
        return {execServer: heldExec.server};
      }
      // The held connection ended or none was made: a nested window makes its own connect, and holds it.
      releaseHeldExec('a new exec server connect starts');
      const result = await pipelined(
        input,
        dependencies.terminalMode(),
        (steps, options) => connectControl(input, steps, options),
      );
      if ('hints' in result) {
        return result;
      }
      const entry: HeldExec = {
        connection: result,
        server: watchedExecServer(execServerOf(result.control), listener =>
          execEnded.subscribe(listener),
        ),
        stop: result.onTransport(() => {
          if (heldExec === entry) {
            entry.ended = true;
            execEnded.tell(undefined);
          }
        }),
        ended: false,
      };
      heldExec = entry;
      return {execServer: entry.server};
    },
    cancel(source) {
      dependencies.options.logger.info(
        `the connect is cancelled: ${source === undefined ? 'by its caller' : CANCEL_SOURCES[source]}`,
      );
      running?.abort();
      running = undefined;
      releaseHeld('the connect is cancelled');
      releaseHeldExec('the connect is cancelled');
    },
    revealDetails() {
      dependencies.revealLog();
    },
    serverPort() {
      return held === undefined || held.lost || held.connection.serverPort === 0
        ? 'none'
        : held.connection.serverPort;
    },
    connecting() {
      return running !== undefined;
    },
    heldHost() {
      return held === undefined || held.lost
        ? undefined
        : {target: held.target, terminalMode: held.terminalMode};
    },
    onPhase: listener => phases.subscribe(listener),
    onHostReported: listener => hostReported.subscribe(listener),
    onTransportLost: listener =>
      lost.subscribe(() => {
        listener();
      }),
    onTransportClosed: listener =>
      closed.subscribe(() => {
        listener();
      }),
  };
}
