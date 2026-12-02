/**
 * @fileoverview The proxy's tunnel legs over the dev tunnels SDK: one SDK client per tunnel holds its client leg,
 * connected from the tunnel and the connect token a window found, and opens a stream to any of the tunnel's ports. The
 * proxy makes no management call: those are the window's, over the editor's network. No decision lives here: the
 * answers are `handler.ts`'s; the conformance job and the tunnels launch run this file against a relay.
 */

import {TunnelRelayTunnelClient} from '@microsoft/dev-tunnels-connections';
import type {Tunnel} from '@microsoft/dev-tunnels-contracts';
import type {OpenFailureReason, RelayTunnel} from 'lib-tunnels';
import type {LegOutcome, TunnelLegs} from './handler.ts';

/** The SDK client's calls the legs make; a row gives a client of its own. */
export type LegClient = Pick<
  TunnelRelayTunnelClient,
  | 'acceptLocalConnectionsForForwardedPorts'
  | 'connect'
  | 'dispose'
  | 'waitForForwardedPort'
  | 'connectToForwardedPort'
>;

/**
 * A tunnel's client leg, as the connect that makes it: every stream of the tunnel waits on the same connect, so two at
 * once make one client. The connect token it was opened with.
 */
interface Held {
  client: Promise<LegClient>;
  connectToken: string;
}

/** The reason a failure of the relay's client leg gives, by the HTTP status of its refusal, if it has one. */
function reasonOf(status: number | undefined): OpenFailureReason {
  if (status === undefined) {
    return 'unreachable';
  }
  if (status === 401 || status === 403) {
    return 'unauthorized';
  }
  return status === 429 ? 'limit' : 'refused';
}

/** What a failed connect or stream shows: its message, never the token. */
function failureOf(caught: unknown): LegOutcome {
  const status = (caught as {statusCode?: unknown}).statusCode;
  return {
    kind: 'failed',
    reason: reasonOf(typeof status === 'number' ? status : undefined),
    detail: caught instanceof Error ? caught.message : String(caught),
  };
}

/** A client leg of the SDK's. */
function sdkClient(): LegClient {
  return new TunnelRelayTunnelClient();
}

/** Connects a fresh client to `tunnel` with `connectToken`; a client whose connect fails is disposed. */
async function connected(
  newClient: () => LegClient,
  tunnel: RelayTunnel,
  connectToken: string,
): Promise<LegClient> {
  const client = newClient();
  client.acceptLocalConnectionsForForwardedPorts = false;
  try {
    await client.connect({
      ...(tunnel as unknown as Tunnel),
      accessTokens: {connect: connectToken},
    });
  } catch (caught) {
    await client.dispose();
    throw caught;
  }
  return client;
}

/** The legs to the relay's tunnels, over the clients `newClient` makes. */
export function sdkLegs(newClient: () => LegClient = sdkClient): TunnelLegs {
  const held = new Map<string, Held>();

  /**
   * The client leg of `tunnel` for `connectToken`: the one held or being made with that token, else a new one, after
   * the one held with another token is disposed. A connect that fails is held by no one.
   */
  function clientOf(
    tunnel: RelayTunnel,
    connectToken: string,
  ): Promise<LegClient> {
    const known = held.get(tunnel.tunnelId);
    if (known?.connectToken === connectToken) {
      return known.client;
    }
    const previous = known?.client;
    const entry: Held = {
      connectToken,
      client: (async () => {
        await previous?.then(
          client => client.dispose(),
          () => undefined,
        );
        return connected(newClient, tunnel, connectToken);
      })(),
    };
    held.set(tunnel.tunnelId, entry);
    entry.client.catch(() => {
      if (held.get(tunnel.tunnelId) === entry) {
        held.delete(tunnel.tunnelId);
      }
    });
    return entry.client;
  }

  return {
    async stream(tunnel, connectToken, port) {
      try {
        const client = await clientOf(tunnel, connectToken);
        await client.waitForForwardedPort(port);
        return {
          kind: 'stream',
          stream: await client.connectToForwardedPort(port),
        };
      } catch (caught) {
        return failureOf(caught);
      }
    },
  };
}
