/**
 * @fileoverview The host's side of a connection: a listener on the loopback that relays each connection into the
 * container with `docker exec`, on the server's own port when the host has it free.
 */

import {
  type Dialer,
  findFreePort,
  type LocalPort,
  openRelayTunnel,
  type PortProber,
  TUNNEL_WAIT_LIMITS,
} from 'lib-forwarding';
import type {Failed} from 'lib-authority';
import type {Scheduler} from 'lib-helper';
import type {Logger} from 'lib-log';
import type {EngineHost} from '../engine/engine-host.ts';
import {execDialer} from '../exec/exec-dialer.ts';
import {relayFailed} from './failures.ts';

/** What the relay is made from. */
export interface RelayDependencies {
  local: LocalPort;
  prober: PortProber;
  scheduler: Scheduler;
  logger: Logger;
}

/** What one relay is asked to carry. */
export interface RelayRequest {
  engine: EngineHost;
  containerId: string;
  remoteUser: string;
  /** The installed server's own `node`, and the relay script, both inside the container. */
  nodePath: string;
  relayPath: string;
  containerPort: number;
  /** The dialer to the server's port, for a target the Docker exec dialer does not reach; none uses the Docker one. */
  dialer?: Dialer;
  /** Told each time a relayed connection ends, once the relay is open. */
  onConnectionClosed: () => void;
  /** Told each time a connection through the open relay reaches the container, with its number: 1 for the first. */
  onConnectionOpened: (ordinal: number) => void;
}

/** An open relay. */
export interface OpenRelay {
  kind: 'open';
  hostPort: number;
  close(): void;
  /** Calls `listener` once, when the listener fails by itself. */
  onClosed(listener: () => void): void;
}

/** The dialer of the container, told when a connection it opened ends and the relay is armed. */
function watchedDialer(
  dialer: Dialer,
  armed: () => boolean,
  onConnectionClosed: () => void,
  onConnectionOpened: (ordinal: number) => void,
): Dialer {
  let opened = 0;
  return {
    dial: async target => {
      // A connection dialed while the relay was still being proven is a probe, whenever it ends.
      const counts = armed();
      const connection = await dialer.dial(target);
      if (counts) {
        opened += 1;
        onConnectionOpened(opened);
      }
      connection.onClose(() => {
        if (counts) {
          onConnectionClosed();
        }
      });
      return connection;
    },
  };
}

/** How many other ports a relay tries after a listen fails, as another process can take the chosen one first. */
const LISTEN_RETRIES = 5;

/** The prober, with the ports already tried reported as taken. */
function skipping(
  prober: PortProber,
  skipped: ReadonlySet<number>,
): PortProber {
  return {
    probe: port =>
      skipped.has(port) ? Promise.resolve('open') : prober.probe(port),
  };
}

/** The container's own port when the host has it free, else any free port, or undefined when there is none. */
async function choosePort(
  prober: PortProber,
  containerPort: number,
): Promise<number | undefined> {
  const same = await findFreePort(prober, {
    first: containerPort,
    last: containerPort,
  });
  const chosen = 'port' in same ? same : await findFreePort(prober, undefined);
  return 'port' in chosen ? chosen.port : undefined;
}

/** Opens the listener and the relay, or says why not. */
export async function openHostRelay(
  dependencies: RelayDependencies,
  request: RelayRequest,
): Promise<OpenRelay | {kind: 'failed'; failure: Failed}> {
  const {logger} = dependencies;
  let armed = false;
  const dialer = watchedDialer(
    request.dialer ??
      execDialer(
        request.engine,
        request.containerId,
        request.remoteUser,
        request.nodePath,
        request.relayPath,
      ),
    () => armed,
    request.onConnectionClosed,
    request.onConnectionOpened,
  );
  const skipped = new Set<number>();
  for (let attempt = 0; ; attempt++) {
    const hostPort = await choosePort(
      skipping(dependencies.prober, skipped),
      request.containerPort,
    );
    if (hostPort === undefined) {
      logger.info('no free port on the host for the relay');
      return {kind: 'failed', failure: relayFailed()};
    }
    const outcome = await openRelayTunnel({
      dialer,
      local: dependencies.local,
      scheduler: dependencies.scheduler,
      target: {kind: 'port', port: request.containerPort},
      localPort: hostPort,
      limits: TUNNEL_WAIT_LIMITS,
    });
    if (outcome.kind === 'open') {
      armed = true;
      logger.info(
        `forwarding local port ${String(hostPort)} to container port ${String(request.containerPort)}`,
      );
      return {
        kind: 'open',
        hostPort,
        close: () => {
          outcome.close();
        },
        onClosed: listener => {
          outcome.onClosed(() => {
            listener();
          });
        },
      };
    }
    const cause =
      outcome.kind === 'listenFailed'
        ? `listenFailed on host port ${String(hostPort)}: ${outcome.detail}${outcome.code === undefined ? '' : ` (${outcome.code})`}`
        : `${outcome.kind} on host port ${String(hostPort)}`;
    logger.info(`the relay did not open: ${cause}`);
    if (outcome.kind !== 'listenFailed' || attempt >= LISTEN_RETRIES) {
      return {kind: 'failed', failure: relayFailed()};
    }
    skipped.add(hostPort);
    logger.info(`trying another host port for the relay`);
  }
}
