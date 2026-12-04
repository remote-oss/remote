/**
 * @fileoverview The window's local bridge on the CLI path: a listener on this machine's loopback whose every connection
 * is one server socket of the CLI. The first `serve`, which installs and starts the server, runs once: when the connect
 * asks for it before the window resolves, or else at the first connection. The first connection takes its socket, and
 * each later one runs `openSocket`. Bytes go both ways as `servermsg` frames over the one control connection.
 */

import type {Duplex, LocalPort} from 'lib-forwarding';
import type {Scheduler} from 'lib-helper';
import {
  s045EventOf,
  type CliControl,
  type CliControlFailure,
  type CliServeError,
  type CliServeParams,
  type CliSocket,
  type ServerLogLine,
} from 'lib-server';

/** Why the bridge stopped serving the window. */
export type CliBridgeLoss =
  | {kind: 'serveFailed'; error: CliServeError; errorLine: string | undefined}
  /** The first `serve`'s download of the server made no progress for the bridge's stall bound. */
  | {kind: 'downloadStalled'}
  | {kind: 'controlClosed'};

/** The bridge the window connects to. */
export interface CliBridge {
  /** The listener the editor connects to. */
  readonly address: {host: '127.0.0.1'; port: number};
  /**
   * Called once when the bridge stops: `serveFailed` when a `serve` failed, which a retry would repeat, and
   * `downloadStalled` when the first `serve` was fetching the server and made no progress, and `controlClosed` when the
   * control connection ended or a `serve` outlasted its bound. Never after `close`.
   */
  onLost(listener: (cause: CliBridgeLoss) => void): void;
  /**
   * Runs the first `serve` if it hasn't run, and gives how it ended: `serving`, or the loss it is. The socket it opens
   * stays for the first connection. With `fetching` the `serve` is expected to download the server, and is given up when
   * the download makes no progress: from its start, and from each line that moves it, for the stall bound.
   */
  firstServe(options?: {
    fetching: boolean;
  }): Promise<{kind: 'serving'} | CliBridgeLoss>;
  close(): void;
}

/** What the bridge needs from its surroundings. */
export interface CliBridgeDependencies {
  local: LocalPort;
  /** The loopback port to listen on. */
  port: number;
  scheduler: Scheduler;
  /** The bound of the first `serve`, which installs and starts the server. */
  firstServeMilliseconds: number;
  /** How long the first `serve`'s download of the server may make no progress. */
  downloadStallMilliseconds: number;
  /** The bound of every later `serve`, which only attaches to the running server. */
  laterServeMilliseconds: number;
}

/** The outcome of one socket's `serve`, or the bound that ran out first. */
type Served =
  | Awaited<ReturnType<CliControl['serve']>>
  | {kind: 'outlasted'}
  | {kind: 'stalled'};

/**
 * Opens the bridge's listener over `control`, which has authenticated. `onControlEnded` registers for the end of the
 * control connection's stream, which only its owner sees.
 */
export async function openCliBridge(
  control: CliControl,
  serveParams: CliServeParams,
  events: {
    /** Each line the CLI logs during any `serve`. */
    onServeLog(line: ServerLogLine): void;
    /** Each line of the first `serve`, the one that installs and starts the server; then its end, once. */
    onFirstServeLog(line: ServerLogLine): void;
    onFirstServeEnded(): void;
    onControlEnded(listener: () => void): void;
  },
  dependencies: CliBridgeDependencies,
): Promise<CliBridge> {
  const lossListeners: Array<(cause: CliBridgeLoss) => void> = [];
  const connections = new Set<Duplex>();
  let firstServe: Promise<Served> | undefined;
  let firstSocketTaken = false;
  let ended = false;
  let loss: CliBridgeLoss | undefined;

  function lose(cause: CliBridgeLoss): void {
    if (ended || loss !== undefined) {
      return;
    }
    loss = cause;
    for (const listener of lossListeners) {
      listener(cause);
    }
  }

  /**
   * Runs this connection's `serve`, bounded; the bound running out ends the control connection. Every connection after
   * the first waits for the first `serve`: the client refuses `openSocket` until it has succeeded.
   */
  function onLog(line: ServerLogLine): void {
    events.onServeLog(line);
  }

  /**
   * The first `serve`, bounded, started at the first call. When it is to fetch the server, a download that makes no
   * progress ends it: the clock starts with the `serve` and again at each line that shows or moves the download, and stops
   * at the line that holds it at 100 %.
   */
  function startFirstServe(fetching: boolean): Promise<Served> {
    if (firstServe === undefined) {
      let stopStall: (() => void) | undefined;
      let giveUp: ((served: Served) => void) | undefined;
      const stalled = new Promise<Served>(resolve => {
        giveUp = resolve;
      });
      function watchStall(): void {
        stopStall?.();
        stopStall = dependencies.scheduler.setTimer(
          dependencies.downloadStallMilliseconds,
          () => {
            giveUp?.({kind: 'stalled'});
          },
        );
      }
      if (fetching) {
        watchStall();
      }
      firstServe = Promise.race([
        bounded(
          control.serve(serveParams, line => {
            onLog(line);
            events.onFirstServeLog(line);
            const event = s045EventOf(line);
            if (fetching && event?.kind === 'hold') {
              stopStall?.();
            } else if (fetching && event !== undefined) {
              watchStall();
            }
          }),
          dependencies.firstServeMilliseconds,
        ),
        stalled,
      ]);
      void firstServe.then(() => {
        stopStall?.();
        events.onFirstServeEnded();
      });
    }
    return firstServe;
  }

  async function serveOnce(): Promise<Served> {
    const first = startFirstServe(false);
    if (!firstSocketTaken) {
      firstSocketTaken = true;
      return first;
    }
    const before = await first;
    if (before.kind !== 'serving') {
      return before;
    }
    return bounded(
      control.openSocket(onLog),
      dependencies.laterServeMilliseconds,
    );
  }

  /** `running`, or `outlasted` when `milliseconds` pass first. */
  function bounded(
    running: Promise<Awaited<ReturnType<CliControl['serve']>>>,
    milliseconds: number,
  ): Promise<Served> {
    return new Promise<Served>(resolve => {
      const stopTimer = dependencies.scheduler.setTimer(milliseconds, () => {
        resolve({kind: 'outlasted'});
      });
      void running.then(outcome => {
        stopTimer();
        resolve(outcome);
      });
    });
  }

  function failureLoss(
    failure: CliControlFailure | {kind: 'outlasted'} | {kind: 'stalled'},
  ): CliBridgeLoss {
    if (failure.kind === 'serveFailed') {
      return {
        kind: 'serveFailed',
        error: failure.error,
        errorLine: failure.errorLine,
      };
    }
    return failure.kind === 'stalled'
      ? {kind: 'downloadStalled'}
      : {kind: 'controlClosed'};
  }

  events.onControlEnded(() => {
    lose({kind: 'controlClosed'});
  });

  /**
   * Relays one connection of the editor to its own server socket. The protocol has no message that ends one socket
   * from this side (`[cli]` sends `serverclose`, never takes it), so a connection the editor closes only stops being
   * relayed; its socket on the CLI goes when the control connection does.
   */
  function relay(connection: Duplex): void {
    connections.add(connection);
    const early: Uint8Array[] = [];
    let socket: CliSocket | undefined;
    let open = true;
    connection.onData(chunk => {
      if (socket === undefined) {
        early.push(chunk);
      } else {
        socket.send(chunk);
      }
    });
    connection.onClose(() => {
      open = false;
      connections.delete(connection);
    });
    void serveOnce().then(outcome => {
      if (outcome.kind !== 'serving') {
        connection.close();
        if (outcome.kind === 'outlasted' || outcome.kind === 'stalled') {
          control.close();
        }
        lose(failureLoss(outcome));
        return;
      }
      if (!open || ended) {
        return;
      }
      socket = outcome.socket;
      for (const chunk of early.splice(0)) {
        socket.send(chunk);
      }
      socket.onData(chunk => {
        // The decoder may hand out a view of a buffer it reuses, and a connection may hold a chunk before it writes.
        if (open) {
          connection.send(chunk.slice());
        }
      });
      socket.onClose(() => {
        connection.close();
      });
    });
  }

  const listening = await dependencies.local.listen(
    dependencies.port,
    connection => {
      // After a loss no `serve` can succeed: the first failed, or the control connection is gone.
      if (ended || loss !== undefined) {
        connection.close();
        return;
      }
      relay(connection);
    },
    () => {
      lose({kind: 'controlClosed'});
    },
  );

  return {
    address: {host: '127.0.0.1', port: dependencies.port},
    onLost: listener => {
      lossListeners.push(listener);
    },
    firstServe: async options => {
      const outcome = await startFirstServe(options?.fetching === true);
      return outcome.kind === 'serving'
        ? {kind: 'serving'}
        : failureLoss(outcome);
    },
    close: () => {
      if (ended) {
        return;
      }
      ended = true;
      listening.close();
      for (const connection of [...connections]) {
        connection.close();
      }
      control.close();
    },
  };
}
