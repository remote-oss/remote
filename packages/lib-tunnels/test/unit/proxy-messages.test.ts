import {deepStrictEqual} from 'node:assert';
import type {PlainData} from 'lib-helper';
import {readProxyReply, readProxyRequest} from '../../src/index.ts';

const TUNNEL = {
  tunnelId: 'abc123',
  clusterId: 'local',
  name: 'my-box',
  endpoints: [{connectionMode: 'TunnelRelay', clientRelayUri: 'wss://relay/x'}],
};
const TICKET = 'ab'.repeat(32);

describe('what a window asks of the local proxy', () => {
  it('reads each request it knows, the tunnel kept whole', () => {
    const requests: PlainData[] = [
      {
        type: 'open',
        tunnel: TUNNEL,
        connectToken: 'connect-token',
        port: 31545,
      },
      {type: 'serveKept', tunnelName: 'my-box'},
      {type: 'keepServe', tunnelName: 'my-box', served: {port: 8000}},
    ];
    deepStrictEqual(
      requests.map(body => readProxyRequest(body)),
      requests,
    );
  });

  it('reads nothing from a body that is no request, or one with a field out of form', () => {
    const open = {type: 'open', tunnel: TUNNEL, connectToken: 't', port: 22};
    deepStrictEqual(
      [
        null,
        'open',
        {type: 'other'},
        {type: 'attach', token: 't'},
        {...open, tunnel: 'my-box'},
        {...open, tunnel: {...TUNNEL, tunnelId: ''}},
        {...open, tunnel: {...TUNNEL, clusterId: 7}},
        {...open, tunnel: {...TUNNEL, endpoints: 'wss://relay/x'}},
        {...open, connectToken: ''},
        {...open, port: 0},
        {...open, port: 65536},
        {...open, port: 1.5},
        {...open, port: '22'},
        {type: 'serveKept', tunnelName: 7},
        {type: 'keepServe', tunnelName: 'b', served: null},
        {type: 'keepServe', tunnelName: 'b', served: [1]},
      ].map(body => readProxyRequest(body)),
      Array<undefined>(16).fill(undefined),
    );
  });
});

describe("the local proxy's replies", () => {
  it('reads each reply it knows', () => {
    const replies: PlainData[] = [
      {type: 'accepted'},
      {
        type: 'opened',
        socket: '/run/rtd-0123456789abcdef.sock',
        ticket: TICKET,
      },
      {type: 'failed', reason: 'notFound', detail: 'no tunnel my-box'},
      {type: 'serve', served: null},
      {type: 'serve', served: {port: 8000}},
    ];
    deepStrictEqual(
      replies.map(body => readProxyReply(body)),
      replies,
    );
  });

  it('reads each reason a stream may fail for', () => {
    deepStrictEqual(
      ['notFound', 'refused', 'unreachable', 'unauthorized', 'limit'].map(
        reason => readProxyReply({type: 'failed', reason, detail: ''})?.type,
      ),
      ['failed', 'failed', 'failed', 'failed', 'failed'],
    );
  });

  it('reads nothing from a body that is no reply, or one with a field out of form', () => {
    deepStrictEqual(
      [
        null,
        {type: 'other'},
        {type: 'attached'},
        {type: 'opened', socket: '', ticket: TICKET},
        {type: 'opened', socket: '/s', ticket: 'short'},
        {type: 'opened', socket: '/s', ticket: 7},
        {type: 'failed', reason: 'because', detail: ''},
        {type: 'failed', reason: 7, detail: ''},
        {type: 'failed', reason: 'limit'},
        {type: 'serve', served: 'yes'},
      ].map(body => readProxyReply(body)),
      Array<undefined>(10).fill(undefined),
    );
  });
});
