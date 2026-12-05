/**
 * @fileoverview Starts a connection's relay host in the container: it writes the script beside the server, runs it with
 * the server's `node` through one long-lived `docker exec -i` as the remote user, and drives its frames until the
 * connection's lease ends. The relay host makes the connection's folder of sockets and names it once they listen; each
 * kind's socket is `<kind>.sock` in it, and its variable carries that path to the lifecycle commands and the extension
 * host. With no kind set up, nothing runs.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import type {EngineHost} from '../engine/engine-host.ts';
import {relayHostArguments} from '../exec/exec-arguments.ts';
import {
  installRelayHostScript,
  relayHostScriptPath,
} from './relay-host-script.ts';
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
   * An address of its own for the socket, besides the file in the connection's folder: it is reserved as the remote
   * user before the relay host starts (none leaves the kind out of the connection) and linked to the socket once it
   * listens. Absent, the session reaches the socket in the folder.
   */
  reserveAlias?(
    channel: HostChannel,
    cancellation: AbortSignal,
  ): Promise<string | undefined>;
  connect(cancellation: AbortSignal): Promise<HostEnd>;
}

/** A kind of a connection and the address reserved for it, if it has one. */
interface ChosenKind {
  relay: RelayKind;
  alias?: string;
}

/** Where the relay host runs, and the kinds it carries. */
export interface RelayHostRequest {
  engine: EngineHost;
  /** The container's channel as the remote user, for writing the script. */
  channel: HostChannel;
  containerId: string;
  remoteUser: string;
  /** The installed server's own `node`. */
  nodePath: string;
  /** The server's data folder, where the script goes. */
  dataFolder: string;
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
  dispose(): void;
}

/** How starting a relay host ended. */
export type RelayHostStart =
  {kind: 'started'; host: RelayHost} | {kind: 'failed'; detail: string};

/** The relay host of a connection with no kind set up: no process, no variables. */
const NO_RELAY_HOST: RelayHost = {
  variables: {},
  dispose: () => undefined,
};

/** The folder the relay host names: one the relay host makes under `/tmp`, in a form no path of a frame can bend. */
const SOCKET_FOLDER = /^\/tmp\/remote-oss-[A-Za-z0-9]{6}$/u;

/** A socket the session reaches: its kind, the socket in the connection's folder and the path the session uses. */
interface ReachedSocket {
  relay: RelayKind;
  socket: string;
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

/** Links `alias` to `socket` as the remote user, over the file the reservation left there; whether it was linked. */
async function linked(
  request: RelayHostRequest,
  socket: string,
  alias: string,
): Promise<boolean> {
  const outcome = await request.channel.runScript(
    {
      script: 'ln -sf "$RELAY_SOCKET" "$RELAY_ALIAS"',
      interpreter: 'posixShell',
      environment: {RELAY_SOCKET: socket, RELAY_ALIAS: alias},
      input: {kind: 'text', text: ''},
      cancellation: request.cancellation,
    },
    () => undefined,
  );
  return outcome.kind !== 'failed' && outcome.status === 0;
}

/** Starts the relay host of `request`'s kinds, and waits until its sockets listen, within the connect bound. */
export async function startRelayHost(
  dependencies: RelayHostDependencies,
  request: RelayHostRequest,
): Promise<RelayHostStart> {
  const chosen: ChosenKind[] = [];
  for (const relay of request.kinds) {
    const alias = await relay.reserveAlias?.(
      request.channel,
      request.cancellation,
    );
    if (relay.reserveAlias === undefined || alias !== undefined) {
      chosen.push({relay, ...(alias === undefined ? {} : {alias})});
    }
  }
  if (chosen.length === 0) {
    return {kind: 'started', host: NO_RELAY_HOST};
  }
  const installed = await installRelayHostScript(
    request.channel,
    request.dataFolder,
    request.cancellation,
  );
  if (installed.kind === 'failed') {
    return {kind: 'failed', detail: installed.detail};
  }
  const lease = new AbortController();
  const spawned = await request.engine.spawn(
    relayHostArguments(
      request.containerId,
      request.remoteUser,
      request.nodePath,
      relayHostScriptPath(request.dataFolder),
      chosen.map(each => each.relay.kind),
    ),
    {cancellation: lease.signal},
  );
  if (spawned.kind === 'failed') {
    return {kind: 'failed', detail: spawned.detail};
  }
  const {process} = spawned;
  process.stdin.on('error', () => undefined);
  let tellReady: (directory: string | undefined) => void;
  const readiness = new Promise<string | undefined>(resolve => {
    tellReady = resolve;
  });
  const session = relaySession({
    connectors: new Map(
      chosen.map(
        ({relay}) =>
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
    ready: directory => {
      tellReady(SOCKET_FOLDER.test(directory) ? directory : undefined);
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
  const directory = await readiness;
  stopTimer();
  request.cancellation.removeEventListener('abort', cancelled);
  if (directory === undefined) {
    lease.abort();
    return {
      kind: 'failed',
      detail: 'its sockets were not listening within the bound',
    };
  }
  const sockets: ReachedSocket[] = [];
  for (const {relay, alias} of chosen) {
    const socket = `${directory}/${relay.kind}.sock`;
    if (alias === undefined || (await linked(request, socket, alias))) {
      sockets.push({relay, socket, path: alias ?? socket});
    } else {
      dependencies.logger.info(
        `the ${relay.kind} socket could not be linked at ${alias}`,
      );
    }
  }
  dependencies.logger.info(
    `the relay host listens for ${sockets.map(each => `${each.relay.kind} at ${each.path}`).join(', ')}`,
  );
  return {
    kind: 'started',
    host: {
      variables: variablesOf(sockets),
      dispose: () => {
        process.stdin.end();
        lease.abort();
      },
    },
  };
}
