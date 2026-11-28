/**
 * @fileoverview A window's way to the profile's local proxy: it starts the proxy program through lib-helper, or joins
 * the one that runs, signs it in with the window's GitHub token and proxy settings, and gives the window a lease
 * whose streams it collects from the proxy's data socket with one-time tickets.
 */

import {randomBytes} from 'node:crypto';
import path from 'node:path';
import type {Duplex} from 'node:stream';
import {
  acquire,
  type ClientEnvironment,
  type PlainData,
  type RequestOutcome,
} from 'lib-helper';
import {type ProxyReply, type ProxyRequest, readProxyReply} from 'lib-tunnels';
import type {OpenOutcome, ProxyLease} from './lease.ts';

/** What the proxy's endpoint name starts with: the name a tunnels window's local proxy socket is known by. */
export const PROXY_ENDPOINT_PREFIX = 'vscode-tunneling-';

/** How long the proxy runs on after the profile's last tunnel window gave its lease back, in milliseconds. */
const PROXY_GRACE_MILLISECONDS = 60_000;

/** How long a request to the proxy may take, in milliseconds: past it, the proxy counts as not answering. */
export const PROXY_ANSWER_MILLISECONDS = 30_000;

/** The lease's side of the proxy's endpoint. */
export interface ProxyChannel {
  request(body: PlainData, limitMilliseconds: number): Promise<RequestOutcome>;
  release(): void;
}

/** Opens a connection to the proxy's data socket at `socket`. */
export type DataConnector = (socket: string) => Promise<Duplex>;

/** Where the proxy runs from and what it reaches. */
export interface ProxyPlaces {
  /** The runtime folder, which holds the proxy's record, its endpoint and its data socket. */
  runtimeFolder: string;
  /** The bundled proxy program. */
  program: string;
  /** The relay's domain, from `relay.json`. */
  domain: string;
  /** The profile the proxy serves: one proxy per profile, never shared across profiles. */
  profileKey: string;
}

/** The access a window gives the proxy. */
export type ProxyAccess = Omit<Extract<ProxyRequest, {type: 'attach'}>, 'type'>;

/** A lease on the proxy, or why there is none. */
export type AttachOutcome =
  {kind: 'attached'; lease: ProxyLease} | {kind: 'failed'; detail: string};

/** The reply a request got, or why there is none, as words for a log line. */
async function asked(
  channel: ProxyChannel,
  body: ProxyRequest,
): Promise<ProxyReply | string> {
  const outcome = await channel.request(
    body as unknown as PlainData,
    PROXY_ANSWER_MILLISECONDS,
  );
  if (outcome.kind !== 'reply') {
    return outcome.kind === 'rejected'
      ? `the local proxy refused the request: ${outcome.reason}`
      : outcome.kind === 'timeout'
        ? 'the local proxy did not answer'
        : 'the local proxy has ended';
  }
  return readProxyReply(outcome.body) ?? 'the local proxy answered out of form';
}

/** The window's lease over `channel`, collecting streams through `connectData`. */
export function leaseOver(
  channel: ProxyChannel,
  connectData: DataConnector,
): ProxyLease {
  return {
    async open(tunnelName, port): Promise<OpenOutcome> {
      const reply = await asked(channel, {type: 'open', tunnelName, port});
      if (typeof reply === 'string') {
        return {kind: 'failed', reason: 'unreachable', detail: reply};
      }
      if (reply.type === 'failed') {
        return {kind: 'failed', reason: reply.reason, detail: reply.detail};
      }
      if (reply.type !== 'opened') {
        return {
          kind: 'failed',
          reason: 'unreachable',
          detail: 'the local proxy answered out of form',
        };
      }
      try {
        const stream = await connectData(reply.socket);
        stream.write(`${reply.ticket}\n`);
        return {kind: 'opened', stream};
      } catch (caught) {
        return {
          kind: 'failed',
          reason: 'unreachable',
          detail: `the local proxy's data socket could not be reached: ${(caught as Error).message}`,
        };
      }
    },
    async serveKept(tunnelName) {
      const reply = await asked(channel, {type: 'serveKept', tunnelName});
      return typeof reply !== 'string' && reply.type === 'serve'
        ? reply.served
        : null;
    },
    async keepServe(tunnelName, served) {
      const reply = await asked(channel, {
        type: 'keepServe',
        tunnelName,
        served,
      });
      return typeof reply !== 'string' && reply.type === 'accepted';
    },
    release() {
      channel.release();
    },
  };
}

/** The path of a new data socket in `folder`: an owner-only socket file, or a named pipe on Windows. */
export function dataSocketPath(platform: string, folder: string): string {
  const name = `rtd-${randomBytes(8).toString('hex')}`;
  return platform === 'win32'
    ? `\\\\.\\pipe\\${name}`
    : path.posix.join(folder, `${name}.sock`);
}

/** Starts the profile's proxy, or joins the one that runs, and signs it in with `access`. */
export async function attachProxy(
  environment: ClientEnvironment,
  places: ProxyPlaces,
  access: ProxyAccess,
  connectData: DataConnector,
  cancellation: AbortSignal,
): Promise<AttachOutcome> {
  const acquired = await acquire(environment, {
    folder: places.runtimeFolder,
    namespace: 'tunnels.proxy',
    helperKey: places.profileKey,
    script: places.program,
    endpointPrefix: PROXY_ENDPOINT_PREFIX,
    policy: {
      kind: 'graceAfterLastLease',
      milliseconds: PROXY_GRACE_MILLISECONDS,
    },
    prepare: () =>
      Promise.resolve({
        kind: 'ready',
        options: {
          domain: places.domain,
          dataSocket: dataSocketPath(
            environment.platform,
            places.runtimeFolder,
          ),
        },
        payload: {},
      }),
    cancellation,
  });
  if (acquired.kind !== 'acquired') {
    return {
      kind: 'failed',
      detail: `the local proxy could not be started: ${acquired.failure}`,
    };
  }
  const reply = await asked(acquired.lease, {type: 'attach', ...access});
  if (typeof reply === 'string' || reply.type !== 'attached') {
    acquired.lease.release();
    return {
      kind: 'failed',
      detail:
        typeof reply === 'string'
          ? reply
          : reply.type === 'failed'
            ? reply.detail
            : 'the local proxy answered out of form',
    };
  }
  return {kind: 'attached', lease: leaseOver(acquired.lease, connectData)};
}
