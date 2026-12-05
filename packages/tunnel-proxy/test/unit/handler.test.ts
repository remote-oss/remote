import {deepStrictEqual, rejects} from 'node:assert';
import {Duplex, PassThrough} from 'node:stream';
import type {RelayTunnel} from 'lib-tunnels';
import {
  type LegOutcome,
  ProxyHandler,
  type TicketDesk,
} from '../../src/handler.ts';

const TUNNEL = {
  tunnelId: 'abc123',
  clusterId: 'local',
  name: 'my-box',
  endpoints: [{clientRelayUri: 'wss://relay/x'}],
};

/** Legs that record what they were asked and answer as `outcome` says. */
function legsOf(outcome: () => LegOutcome) {
  const asked: Array<[RelayTunnel, string, number]> = [];
  return {
    asked,
    legs: {
      stream(tunnel: RelayTunnel, connectToken: string, port: number) {
        asked.push([tunnel, connectToken, port]);
        return Promise.resolve(outcome());
      },
    },
  };
}

/** A desk that hands out numbered tickets and keeps the streams. */
function deskOf(): TicketDesk & {streams: Duplex[]} {
  const streams: Duplex[] = [];
  return {
    address: '/run/rtd-0123456789abcdef.sock',
    streams,
    issue(stream: Duplex) {
      streams.push(stream);
      return String(streams.length).padStart(64, '0');
    },
  };
}

const STREAM: LegOutcome = {
  kind: 'stream',
  stream: Duplex.from({
    readable: new PassThrough(),
    writable: new PassThrough(),
  }),
};

describe("the local proxy's answers", () => {
  it('opens a stream to the tunnel the window found, with its connect token, and hands it out for a ticket', async () => {
    const {legs, asked} = legsOf(() => STREAM);
    const desk = deskOf();
    const opened = await new ProxyHandler(legs, desk).onRequest({
      type: 'open',
      tunnel: TUNNEL,
      connectToken: 'connect-token',
      port: 31545,
    });
    deepStrictEqual(
      [opened, asked, desk.streams.length],
      [
        {
          type: 'opened',
          socket: desk.address,
          ticket: '1'.padStart(64, '0'),
        },
        [[TUNNEL, 'connect-token', 31545]],
        1,
      ],
    );
  });

  it('passes on a failure of the legs with its reason, and hands nothing out', async () => {
    const {legs} = legsOf(() => ({
      kind: 'failed',
      reason: 'unauthorized',
      detail: 'the connect token was refused',
    }));
    const desk = deskOf();
    deepStrictEqual(
      [
        await new ProxyHandler(legs, desk).onRequest({
          type: 'open',
          tunnel: TUNNEL,
          connectToken: 'old',
          port: 22,
        }),
        desk.streams,
      ],
      [
        {
          type: 'failed',
          reason: 'unauthorized',
          detail: 'the connect token was refused',
        },
        [],
      ],
    );
  });

  it("keeps a tunnel's first serve result for the windows after it, and answers a later keep with the kept one", async () => {
    const handler = new ProxyHandler(legsOf(() => STREAM).legs, deskOf());
    deepStrictEqual(
      [
        await handler.onRequest({type: 'serveKept', tunnelName: 'my-box'}),
        await handler.onRequest({
          type: 'keepServe',
          tunnelName: 'my-box',
          served: {port: 8000},
        }),
        await handler.onRequest({
          type: 'keepServe',
          tunnelName: 'my-box',
          served: {port: 9000},
        }),
        await handler.onRequest({type: 'serveKept', tunnelName: 'my-box'}),
        await handler.onRequest({type: 'serveKept', tunnelName: 'other'}),
      ],
      [
        {type: 'serve', served: null},
        {type: 'accepted'},
        {type: 'serve', served: {port: 8000}},
        {type: 'serve', served: {port: 8000}},
        {type: 'serve', served: null},
      ],
    );
  });

  it('fails a body that is no request, and runs no end action', async () => {
    const handler = new ProxyHandler(legsOf(() => STREAM).legs, deskOf());
    await handler.runAction();
    await rejects(handler.onRequest({type: 'dance'}), /not a proxy request/);
  });
});
