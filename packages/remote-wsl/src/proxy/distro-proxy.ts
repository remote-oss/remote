/**
 * @fileoverview The window's side of the WSL proxy (D5h, brief-wsl-connect §4): it takes a lease on the helper that holds
 * the port of a product and a registered distro, starts that helper when there is none, and gives the connect the
 * `127.0.0.1` port and the connection token. A window joins a helper only when its `/version` answers the client's commit
 * within a second and it relays to the server the window found, by that server's port, process id and token; any other
 * helper is taken over. A reload, which has found no server, joins only when one relay of the helper reaches its server.
 */

import {
  acquire,
  type AcquireFailure,
  type AcquireOutcome,
  type ClientEnvironment,
  type EndPolicy,
  type HelperLease,
  type PreparedStart,
  stop,
} from 'lib-helper';
import {
  END_GRACE_MILLISECONDS,
  READY_LIMIT_MILLISECONDS,
  STOP_ACTION_BOUND_MILLISECONDS,
  STOP_SERVER_ACTION,
} from './proxy-helper.ts';

/** What the connect gives the proxy once the server is started (brief-wsl-connect §1 step 10). */
export interface ProxyRequest {
  /** The registered distro name, D2's spelling. */
  distro: string;
  /** The editor's applicationName: the registry key is product and distro. */
  product: string;
  /** The server's TCP port inside the distro (StartedServer.endpoint.port). */
  serverPort: number;
  /** StartedServer.connectionToken. A secret: never logged. */
  connectionToken: string;
  /** StartedServer.processId, which the helper's end stops. */
  serverProcessId: number;
  /** `<server dir>/node` inside the distro. */
  serverNode: string;
  /** The client's commit, which /version must answer for a join. */
  commit: string;
  cancellation: AbortSignal;
}

/** What a reload asks for: the helper this product and distro already have, with no start. */
interface RejoinRequest {
  distro: string;
  product: string;
  commit: string;
  cancellation: AbortSignal;
}

/** A lease the window holds on the proxy. */
interface ReadyProxy {
  kind: 'ready';
  /** The Windows 127.0.0.1 port that the resolved address names. */
  port: number;
  /** The token the window connects with: the helper's, so a joining window gets the owner's. */
  connectionToken: string;
  /** Whether one relay of the helper reaches its server now, by the helper's probe over this lease. */
  reachesServer: () => Promise<boolean>;
  /** Ends this window's lease (Close Remote Connection, or the extension host's end). */
  release: () => void;
}

/** How `ownOrJoin` ended. */
export type ProxyOutcome =
  ReadyProxy | {kind: 'proxyFailed'; reason: string} | {kind: 'cancelled'};

/** The proxy a window uses. */
export interface DistroProxy {
  ownOrJoin(request: ProxyRequest): Promise<ProxyOutcome>;
  /**
   * Joins the helper this product and distro already have when its /version answers `commit` within 1 s and one of its
   * relays reaches its server; never starts one.
   */
  rejoin(request: RejoinRequest): Promise<ReadyProxy | {kind: 'none'}>;
}

/** What the proxy is made of. */
export interface DistroProxyPorts {
  environment: ClientEnvironment;
  /** The registry folder of the helpers, per user. */
  folder: string;
  /** The bundled helper script. */
  script: string;
  /** The answer of `GET /version` on the port within the limit, or undefined when there is none. */
  fetchVersion: (
    port: number,
    limitMilliseconds: number,
  ) => Promise<string | undefined>;
  /** A line of the extension's log; never the token. */
  logLine: (line: string) => void;
}

/** The registry namespace of the WSL proxy helpers. */
export const PROXY_NAMESPACE = 'wsl-proxy';

/** What the endpoint of a proxy helper is named from. */
export const ENDPOINT_PREFIX = 'wslp-';

/** The longest a helper may take to answer `/version` for a join, in milliseconds. */
export const VERSION_LIMIT_MILLISECONDS = 1000;

/** The longest a request to the helper may take, in milliseconds. */
const REQUEST_LIMIT_MILLISECONDS = 2000;

/** The longest a probe of the helper's server may take: a relay's ready limit, and the request's own. */
const PROBE_LIMIT_MILLISECONDS =
  READY_LIMIT_MILLISECONDS + REQUEST_LIMIT_MILLISECONDS;

/** How many times a window asks a helper for a token its starter has not yet given, and how long it waits between. */
const TOKEN_ATTEMPTS = 5;
const TOKEN_WAIT_MILLISECONDS = 200;

/** The longest a start, and so a connect's wait for the proxy, may take, in milliseconds. */
export const START_LIMIT_MILLISECONDS = 10_000;

/** How the helper ends: five seconds after its last lease it stops the server, then exits. */
export const PROXY_END_POLICY: EndPolicy = {
  kind: 'delayedCheckAfterLastLease',
  milliseconds: END_GRACE_MILLISECONDS,
  action: STOP_SERVER_ACTION,
  actionBound: STOP_ACTION_BOUND_MILLISECONDS,
};

/** The key of the helper of a product and a distro. */
export function proxyHelperKey(product: string, distro: string): string {
  return JSON.stringify([product, distro]);
}

/** What a helper tells a lease that asks. */
interface HelperInfo {
  port: number;
  token: string;
  commit: string;
  /** The port and the process id of the server in the distro that the helper relays to. */
  serverPort: number;
  serverProcessId: number;
}

/** The helper's answer to `info`, or why there is none. */
async function infoOf(lease: HelperLease): Promise<HelperInfo | undefined> {
  const outcome = await lease.request(
    {kind: 'info'},
    REQUEST_LIMIT_MILLISECONDS,
  );
  if (outcome.kind !== 'reply') {
    return undefined;
  }
  const {port, token, commit, serverPort, serverProcessId} =
    outcome.body as Partial<HelperInfo>;
  return typeof port === 'number' &&
    typeof token === 'string' &&
    typeof commit === 'string' &&
    typeof serverPort === 'number' &&
    typeof serverProcessId === 'number'
    ? {port, token, commit, serverPort, serverProcessId}
    : undefined;
}

/** Why a helper is not joined but taken over: it answers another commit or none, or it relays to another server. */
interface Replace {
  kind: 'replace';
  reason: 'wrongCommit' | 'otherServer';
}

/** The proxy over `ports`. */
export function distroProxyOf(ports: DistroProxyPorts): DistroProxy {
  const {environment, fetchVersion, logLine} = ports;

  function waitFor(milliseconds: number): Promise<void> {
    return new Promise(resolve => {
      environment.timer(milliseconds, resolve);
    });
  }

  /** The lease on the helper of a product and a distro: a join, or a start with the values `prepare` makes. */
  function acquireHelper<Refusal>(
    request: {
      distro: string;
      product: string;
      cancellation: AbortSignal;
    },
    prepare: () => Promise<PreparedStart<Refusal>>,
  ): Promise<AcquireOutcome<Refusal>> {
    return acquire<Refusal>(environment, {
      folder: ports.folder,
      namespace: PROXY_NAMESPACE,
      helperKey: proxyHelperKey(request.product, request.distro),
      script: ports.script,
      endpointPrefix: ENDPOINT_PREFIX,
      policy: PROXY_END_POLICY,
      prepare,
      cancellation: request.cancellation,
    });
  }

  /**
   * The port and token of a helper whose `/version` answers `commit` and, when `server` is given, that relays to that
   * server; or why not. A helper of another server is one a distro's restart left behind: its server is gone.
   */
  async function verified(
    held: HelperLease,
    commit: string,
    server?: {port: number; processId: number; token: string},
  ): Promise<
    | {kind: 'ok'; info: HelperInfo}
    | {kind: 'wrongCommit'}
    | {kind: 'otherServer'}
    | {kind: 'unreachable'}
  > {
    let info = await infoOf(held);
    for (
      let attempt = 1;
      info?.token === '' && attempt < TOKEN_ATTEMPTS;
      attempt++
    ) {
      await waitFor(TOKEN_WAIT_MILLISECONDS);
      info = await infoOf(held);
    }
    if (info === undefined || info.token === '') {
      return {kind: 'unreachable'};
    }
    if (
      server !== undefined &&
      (info.serverPort !== server.port ||
        info.serverProcessId !== server.processId ||
        info.token !== server.token)
    ) {
      return {kind: 'otherServer'};
    }
    const version = await fetchVersion(info.port, VERSION_LIMIT_MILLISECONDS);
    return version === commit ? {kind: 'ok', info} : {kind: 'wrongCommit'};
  }

  /** Whether one relay of the helper reaches its server: a helper whose server is gone still answers `/version`. */
  async function reachesServer(held: HelperLease): Promise<boolean> {
    const probed = await held.request(
      {kind: 'probe'},
      PROBE_LIMIT_MILLISECONDS,
    );
    const live =
      probed.kind === 'reply' &&
      (probed.body as {live?: unknown}).live === true;
    if (!live) {
      logLine('the proxy of this distro does not reach its server');
    }
    return live;
  }

  function readyOf(held: HelperLease, info: HelperInfo): ReadyProxy {
    return {
      kind: 'ready',
      port: info.port,
      connectionToken: info.token,
      reachesServer: () => reachesServer(held),
      release: () => {
        held.release();
      },
    };
  }

  function failure(reason: AcquireFailure): ProxyOutcome {
    return reason === 'cancelled'
      ? {kind: 'cancelled'}
      : {kind: 'proxyFailed', reason: `the proxy helper: ${reason}`};
  }

  /**
   * One try to hold a lease on a helper of the request's commit: a join, or a start whose first lease gives the token. A
   * helper that answers another version or none, or relays to another server, is `replace`, its lease given back.
   */
  async function attempt(
    request: ProxyRequest,
  ): Promise<ProxyOutcome | Replace> {
    const acquired = await acquireHelper<never>(request, () =>
      Promise.resolve({
        kind: 'ready' as const,
        options: {
          distro: request.distro,
          serverPort: request.serverPort,
          serverNode: request.serverNode,
          serverProcessId: request.serverProcessId,
          commit: request.commit,
        },
        payload: {
          distro: request.distro,
          product: request.product,
          commit: request.commit,
        },
      }),
    );
    if (acquired.kind === 'failed') {
      return failure(acquired.failure);
    }
    const held = acquired.lease;
    if (held.startedByMe) {
      const given = await held.request(
        {kind: 'provision', token: request.connectionToken},
        REQUEST_LIMIT_MILLISECONDS,
      );
      if (given.kind !== 'reply') {
        held.release();
        return {
          kind: 'proxyFailed',
          reason: 'the proxy helper did not take the token',
        };
      }
    }
    const checked = await verified(held, request.commit, {
      port: request.serverPort,
      processId: request.serverProcessId,
      token: request.connectionToken,
    });
    if (checked.kind === 'ok') {
      return readyOf(held, checked.info);
    }
    held.release();
    return {
      kind: 'replace',
      reason: checked.kind === 'otherServer' ? 'otherServer' : 'wrongCommit',
    };
  }

  /**
   * The proxy of the request: the helper joined when it answers the client's commit and relays to the server the request
   * names, else a helper started in its place.
   */
  async function ownOrJoin(request: ProxyRequest): Promise<ProxyOutcome> {
    const first = await attempt(request);
    if (first.kind !== 'replace') {
      return first;
    }
    logLine(
      first.reason === 'otherServer'
        ? 'the proxy of this distro relays to another server: it is replaced'
        : 'the proxy of this distro answered another version or none: it is replaced',
    );
    await stop(
      environment,
      ports.folder,
      PROXY_NAMESPACE,
      proxyHelperKey(request.product, request.distro),
    );
    const second = await attempt(request);
    return second.kind === 'replace'
      ? {
          kind: 'proxyFailed',
          reason: 'the proxy helper does not answer this client',
        }
      : second;
  }

  async function rejoin(
    request: RejoinRequest,
  ): Promise<ReadyProxy | {kind: 'none'}> {
    const acquired = await acquireHelper<'none'>(request, () =>
      Promise.resolve({kind: 'refused' as const, refusal: 'none' as const}),
    );
    if (acquired.kind !== 'acquired') {
      return {kind: 'none'};
    }
    const checked = await verified(acquired.lease, request.commit);
    if (checked.kind !== 'ok' || !(await reachesServer(acquired.lease))) {
      acquired.lease.release();
      return {kind: 'none'};
    }
    return readyOf(acquired.lease, checked.info);
  }

  return {ownOrJoin, rejoin};
}
