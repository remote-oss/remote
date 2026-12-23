/**
 * @fileoverview Starts a connection's relay host in the container: it writes the script beside the server, runs it with
 * the server's `node` through one long-lived `docker exec -i` as the remote user, and drives its frames until the
 * connection's lease ends. The relay host makes the connection's folder of sockets and names it once they listen; each
 * kind's socket is `<kind>.sock` in it, and its variable carries that path to the lifecycle commands and the extension
 * host. With no kind set up, nothing runs.
 */

import type {Logger} from 'lib-log';
import type {EngineHost} from '../engine/engine-host.ts';
import {relayHostArguments} from '../exec/exec-arguments.ts';
import {RELAY_HOST_SCRIPT} from './relay-host-script.ts';
import {
  HOST_CONNECT_MILLISECONDS,
  type HostEnd,
  relaySession,
} from './relay-session.ts';

/** A kind of relay a connection sets up: its name on the wire, the variables its socket path goes in, and its host end. */
export interface RelayKind {
  kind: string;
  /** The variables the lifecycle commands and the extension host get for the socket the session reaches at `path`. */
  variables(path: string): Readonly<Record<string, string>>;
  /** Whether the socket is listed in `REMOTE_CONTAINERS_SOCKETS`, the JSON array of the session's forwarded sockets. */
  listed?: boolean;
  /**
   * A socket of its own, `<ownPath><N>` for the lowest number `N` the relay host can bind it at exclusively, besides
   * the folder: the kind is left out of the connection when none can be bound. Absent, the socket is `<kind>.sock` in
   * the connection's folder.
   */
  ownPath?: string;
  /**
   * The socket at exactly this absolute path, besides the folder: made mode 0600, with the folders missing on the way
   * made 0700, and any socket of that name, answering or not, replaced; a path that holds anything else leaves the kind
   * out of the connection.
   */
  exactPath?: string;
  connect(cancellation: AbortSignal): Promise<HostEnd>;
}

/** Where the relay host runs, and the kinds it carries. */
export interface RelayHostRequest {
  engine: EngineHost;
  containerId: string;
  remoteUser: string;
  /** The installed server's own `node`. */
  nodePath: string;
  kinds: readonly RelayKind[];
  cancellation: AbortSignal;
}

/** What the relay host needs of its surroundings. */
export interface RelayHostDependencies {
  logger: Logger;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer(milliseconds: number, callback: () => void): () => void;
}

/** A relay host that runs, or none at all: its variables, and how its lease ends. */
export interface RelayHost {
  variables: Readonly<Record<string, string>>;
  /** The kinds whose sockets the relay host bound; the others were left out. */
  kinds: readonly string[];
  dispose(): void;
}

/** How starting a relay host ended. */
export type RelayHostStart =
  {kind: 'started'; host: RelayHost} | {kind: 'failed'; detail: string};

/** The relay host of a connection with no kind set up: no process, no variables. */
const NO_RELAY_HOST: RelayHost = {
  variables: {},
  kinds: [],
  dispose: () => undefined,
};

/** The folder the relay host names: one the relay host makes under `/tmp`, in a form no path of a frame can bend. */
const SOCKET_FOLDER = /^\/tmp\/remote-oss-[A-Za-z0-9]{6}$/u;

/** What a ready frame says: the connection's folder, and the socket each kind of its own bound. */
interface Readiness {
  directory: string;
  own: ReadonlyMap<string, string>;
}

/** The ready frame's payload: the folder, then a line `<kind>=<path>` for each socket of its own; none if it is not well formed. */
function readinessOf(payload: string): Readiness | undefined {
  const [directory = '', ...lines] = payload.split('\n');
  return SOCKET_FOLDER.test(directory)
    ? {
        directory,
        own: new Map(lines.map(line => line.split('=') as [string, string])),
      }
    : undefined;
}

/** The socket of `relay`'s own that the relay host named, if it is one `relay` asked for: its prefix and a number. */
function ownSocketOf(
  relay: RelayKind,
  readiness: Readiness,
): string | undefined {
  const path = readiness.own.get(relay.kind) ?? '';
  const prefix = relay.ownPath ?? '';
  return path.startsWith(prefix) && /^\d{1,4}$/u.test(path.slice(prefix.length))
    ? path
    : undefined;
}

/** The relay host's argument for `relay`: its kind, then its form's sign and path. */
function argumentOf(relay: RelayKind): string {
  if (relay.exactPath !== undefined) {
    return `${relay.kind}=${relay.exactPath}`;
  }
  return relay.ownPath === undefined
    ? relay.kind
    : `${relay.kind}@${relay.ownPath}`;
}

/** The socket the relay host bound at exactly `relay`'s path, when it names it. */
function exactSocketOf(
  relay: RelayKind,
  readiness: Readiness,
): string | undefined {
  return readiness.own.get(relay.kind) === relay.exactPath
    ? relay.exactPath
    : undefined;
}

/** The socket the relay host bound for `relay`: its own in the folder, a numbered one of its prefix, or its exact path. */
function socketOf(relay: RelayKind, readiness: Readiness): string | undefined {
  if (relay.exactPath !== undefined) {
    return exactSocketOf(relay, readiness);
  }
  return relay.ownPath === undefined
    ? `${readiness.directory}/${relay.kind}.sock`
    : ownSocketOf(relay, readiness);
}

/** A socket the session reaches: its kind and its path. */
interface ReachedSocket {
  relay: RelayKind;
  path: string;
}

/** The variable that lists the paths of the forwarded sockets of a session, as a JSON array. */
const SOCKETS_VARIABLE = 'REMOTE_CONTAINERS_SOCKETS';

/**
 * The variables of the sockets a connection set up: each kind's own, and `REMOTE_CONTAINERS_SOCKETS`, the JSON array of
 * the paths of the sockets that are listed, when there are any.
 */
function variablesOf(
  sockets: readonly ReachedSocket[],
): Readonly<Record<string, string>> {
  const listed = sockets
    .filter(each => each.relay.listed === true)
    .map(each => each.path);
  return {
    ...Object.fromEntries(
      sockets.flatMap(({relay, path}) => Object.entries(relay.variables(path))),
    ),
    ...(listed.length === 0
      ? {}
      : {[SOCKETS_VARIABLE]: JSON.stringify(listed)}),
  };
}

/** Starts the relay host of `request`'s kinds, and waits until its sockets listen, within the connect bound. */
export async function startRelayHost(
  dependencies: RelayHostDependencies,
  request: RelayHostRequest,
): Promise<RelayHostStart> {
  if (request.kinds.length === 0) {
    return {kind: 'started', host: NO_RELAY_HOST};
  }
  const lease = new AbortController();
  const spawned = await request.engine.spawn(
    relayHostArguments(
      request.containerId,
      request.remoteUser,
      request.nodePath,
      RELAY_HOST_SCRIPT,
      request.kinds.map(argumentOf),
    ),
    {cancellation: lease.signal},
  );
  if (spawned.kind === 'failed') {
    return {kind: 'failed', detail: spawned.detail};
  }
  const {process} = spawned;
  process.stdin.on('error', () => undefined);
  let tellReady: (readiness: Readiness | undefined) => void;
  const readiness = new Promise<Readiness | undefined>(resolve => {
    tellReady = resolve;
  });
  const session = relaySession({
    connectors: new Map(
      request.kinds.map(
        relay =>
          [
            relay.kind,
            (cancellation: AbortSignal) => relay.connect(cancellation),
          ] as const,
      ),
    ),
    send: bytes => {
      process.stdin.write(bytes);
    },
    pauseInput: () => {
      process.stdout.pause();
    },
    resumeInput: () => {
      process.stdout.resume();
    },
    endHost: () => {
      lease.abort();
    },
    ready: payload => {
      tellReady(readinessOf(payload));
    },
    setTimer: (milliseconds, callback) =>
      dependencies.setTimer(milliseconds, callback),
    logLine: line => {
      dependencies.logger.info(line);
    },
  });
  process.stdout.on('data', (chunk: Uint8Array) => {
    session.receive(chunk);
  });
  void process.exited.then(status => {
    tellReady(undefined);
    session.ended();
    dependencies.logger.info(
      `the relay host's process ended (${status === undefined ? 'signal' : String(status)})`,
    );
  });
  const stopTimer = dependencies.setTimer(HOST_CONNECT_MILLISECONDS, () => {
    tellReady(undefined);
  });
  function cancelled(): void {
    tellReady(undefined);
  }
  request.cancellation.addEventListener('abort', cancelled, {once: true});
  if (request.cancellation.aborted) {
    cancelled();
  }
  const reached = await readiness;
  stopTimer();
  request.cancellation.removeEventListener('abort', cancelled);
  if (reached === undefined) {
    lease.abort();
    return {
      kind: 'failed',
      detail: 'its sockets were not listening within the bound',
    };
  }
  const sockets: ReachedSocket[] = [];
  for (const relay of request.kinds) {
    const socket = socketOf(relay, reached);
    if (socket === undefined) {
      dependencies.logger.info(
        `the ${relay.kind} socket could not be bound at ${String(relay.exactPath ?? relay.ownPath)}`,
      );
    } else {
      sockets.push({relay, path: socket});
    }
  }
  dependencies.logger.info(
    `the relay host listens for ${sockets.map(each => `${each.relay.kind} at ${each.path}`).join(', ')}`,
  );
  return {
    kind: 'started',
    host: {
      variables: variablesOf(sockets),
      kinds: sockets.map(each => each.relay.kind),
      dispose: () => {
        process.stdin.end();
        lease.abort();
      },
    },
  };
}
