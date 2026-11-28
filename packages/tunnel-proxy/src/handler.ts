/**
 * @fileoverview The proxy's answers to its windows: it opens a stream to a port of the tunnel a window found, with the
 * connect token the window was given, hands it out on the data socket for a one-time ticket, and keeps the first
 * `serve` result of each tunnel for the windows after it. The tunnel connections are behind `TunnelLegs`.
 */

import type {Duplex} from 'node:stream';
import type {MessageHandler, PlainData} from 'lib-helper';
import {
  type OpenFailureReason,
  type ProxyReply,
  type ProxyRequest,
  readProxyRequest,
  type RelayTunnel,
} from 'lib-tunnels';

/** A stream to a tunnel's port, or why there is none. */
export type LegOutcome =
  | {kind: 'stream'; stream: Duplex}
  | {kind: 'failed'; reason: OpenFailureReason; detail: string};

/** The proxy's connections to its tunnels. */
export interface TunnelLegs {
  /** A stream to port `port` of `tunnel`, whose client leg connects with `connectToken`. */
  stream(
    tunnel: RelayTunnel,
    connectToken: string,
    port: number,
  ): Promise<LegOutcome>;
}

/** Where windows collect their streams. */
export interface TicketDesk {
  /** The data socket's address. */
  readonly address: string;
  /** A one-time ticket for `stream`. */
  issue(stream: Duplex): string;
}

/** The proxy's message handler. */
export class ProxyHandler implements MessageHandler {
  private readonly legs: TunnelLegs;
  private readonly desk: TicketDesk;
  private readonly kept = new Map<string, PlainData>();

  /** A handler over `legs`, handing streams out at `desk`. */
  constructor(legs: TunnelLegs, desk: TicketDesk) {
    this.legs = legs;
    this.desk = desk;
  }

  /** Answers one request of a window. */
  async onRequest(body: PlainData): Promise<PlainData> {
    const request = readProxyRequest(body);
    if (request === undefined) {
      throw new Error('not a proxy request');
    }
    return this.answer(request);
  }

  /** The proxy has no end action. */
  runAction(): Promise<void> {
    return Promise.resolve();
  }

  private async answer(request: ProxyRequest): Promise<ProxyReply> {
    if (request.type === 'open') {
      return this.open(request.tunnel, request.connectToken, request.port);
    }
    const earlier = this.kept.get(request.tunnelName);
    if (request.type === 'serveKept' || earlier !== undefined) {
      return {type: 'serve', served: earlier ?? null};
    }
    this.kept.set(request.tunnelName, request.served);
    return {type: 'accepted'};
  }

  private async open(
    tunnel: RelayTunnel,
    connectToken: string,
    port: number,
  ): Promise<ProxyReply> {
    const outcome = await this.legs.stream(tunnel, connectToken, port);
    if (outcome.kind === 'failed') {
      return {type: 'failed', reason: outcome.reason, detail: outcome.detail};
    }
    return {
      type: 'opened',
      socket: this.desk.address,
      ticket: this.desk.issue(outcome.stream),
    };
  }
}
