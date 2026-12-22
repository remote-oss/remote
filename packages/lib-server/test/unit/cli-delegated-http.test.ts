import {deepStrictEqual} from 'node:assert';
import {decode} from '@msgpack/msgpack';
import {
  type CliServeParams,
  type DelegatedDownload,
  openCliControl,
} from '../../src/cli-control/client.ts';
import {
  delegatedRequestOf,
  delegationVerdict,
  httpBodyMessage,
  httpHeadersMessage,
} from '../../src/cli-control/delegated-http.ts';
import {fakeCli, type Request, settle} from '../../src/testing/fake-cli.ts';

const ADDRESS = 'https://downloads.example.com/server.tar.gz';

const SERVE: CliServeParams = {
  commit: 'c1',
  quality: 'insider',
  connectionToken: 'conn-token',
  useLocalDownload: false,
};

const WAITING = {
  expectedAddress: ADDRESS,
  firstServeWaiting: true,
  answered: false,
};

/** The program's `makehttpreq` notification for `address` with `method`, as request `requestId`. */
function makeHttpRequest(
  requestId: number,
  address = ADDRESS,
  method = 'GET',
): unknown {
  return {
    id: null,
    method: 'makehttpreq',
    params: {url: address, method, req_id: requestId},
  };
}

/** The answer messages the client sent, as method, request id and what each carries. */
function answersOf(requests: readonly Request[]): unknown[] {
  return requests
    .filter(
      request =>
        request.method === 'httpheaders' || request.method === 'httpbody',
    )
    .map(request => {
      const params = request.params as Record<string, unknown>;
      return request.method === 'httpheaders'
        ? ['headers', params.req_id, params.status_code, params.headers]
        : [
            'body',
            params.req_id,
            Buffer.from(params.segment as Uint8Array).toString('utf8'),
            params.complete,
          ];
    });
}

/** A delegated download that relays `body` with status 200, counting its relays. */
function relaying(body: string): DelegatedDownload & {relays: number} {
  const download = {
    address: ADDRESS,
    relays: 0,
    relay: (sink: Parameters<DelegatedDownload['relay']>[0]) => {
      download.relays += 1;
      sink.start(200, [['content-length', String(body.length)]]);
      sink.write(new TextEncoder().encode(body));
      return Promise.resolve();
    },
  };
  return download;
}

/** A connection whose first `serve` waits, with `download` delegated, against a program that answers nothing. */
function waitingServe(download?: DelegatedDownload) {
  const peer = fakeCli(() => []);
  const control = openCliControl(peer.stream);
  void control.serve(
    download === undefined ? SERVE : {...SERVE, delegatedDownload: download},
    () => undefined,
  );
  return {peer, control};
}

describe('the delegated requests the client answers (card #4086)', () => {
  it('reads a makehttpreq request', () => {
    deepStrictEqual(
      delegatedRequestOf({url: ADDRESS, method: 'GET', req_id: 7}),
      {address: ADDRESS, method: 'GET', requestId: 7},
    );
  });

  it('reads nothing from a request without an address, a method or an id', () => {
    deepStrictEqual(
      [
        delegatedRequestOf({method: 'GET', req_id: 7}),
        delegatedRequestOf({url: ADDRESS, req_id: 7}),
        delegatedRequestOf({url: ADDRESS, method: 'GET'}),
      ],
      [undefined, undefined, undefined],
    );
  });

  it('answers a GET of the archive address while the first serve waits, once', () => {
    deepStrictEqual(
      delegationVerdict(
        {address: ADDRESS, method: 'GET', requestId: 1},
        WAITING,
      ),
      {kind: 'answer'},
    );
  });

  it('refuses each request one rule forbids, naming that rule', () => {
    const request = {address: ADDRESS, method: 'GET', requestId: 1};
    deepStrictEqual(
      [
        delegationVerdict(request, {...WAITING, firstServeWaiting: false}),
        delegationVerdict(request, {...WAITING, answered: true}),
        delegationVerdict({...request, method: 'POST'}, WAITING),
        delegationVerdict(
          {...request, address: 'http://127.0.0.1:8080/'},
          WAITING,
        ),
      ].map(verdict => (verdict.kind === 'refuse' ? verdict.rule : 'answer')),
      ['outsideServe', 'repeated', 'method', 'address'],
    );
  });

  it('encodes the answer messages as the program reads them', () => {
    deepStrictEqual(
      [
        decode(httpHeadersMessage(3, 200, [['content-length', '5']])),
        decode(httpBodyMessage(3, new Uint8Array([1]), true)),
      ],
      [
        {
          method: 'httpheaders',
          params: {
            status_code: 200,
            headers: [['content-length', '5']],
            req_id: 3,
          },
        },
        {
          method: 'httpbody',
          params: {segment: new Uint8Array([1]), complete: true, req_id: 3},
        },
      ],
    );
  });
});

describe('the CLI control client: delegated requests (card #4086)', () => {
  it('relays the first serve’s GET of its archive and completes the answer', async () => {
    const download = relaying('hello');
    const {peer} = waitingServe(download);
    peer.send(makeHttpRequest(4));
    await settle();
    deepStrictEqual(
      {answers: answersOf(peer.requests), relays: download.relays},
      {
        answers: [
          ['headers', 4, 200, [['content-length', '5']]],
          ['body', 4, 'hello', false],
          ['body', 4, '', true],
        ],
        relays: 1,
      },
    );
  });

  it('refuses at once a request for another address, with another method, or a second one', async () => {
    const download = relaying('hello');
    const {peer} = waitingServe(download);
    peer.send(
      makeHttpRequest(1, 'http://127.0.0.1:8080/'),
      makeHttpRequest(2, ADDRESS, 'POST'),
      makeHttpRequest(3),
      makeHttpRequest(4),
    );
    await settle();
    deepStrictEqual(
      {answers: answersOf(peer.requests), relays: download.relays},
      {
        answers: [
          ['headers', 1, 403, []],
          ['body', 1, '', true],
          ['headers', 2, 403, []],
          ['body', 2, '', true],
          ['headers', 3, 200, [['content-length', '5']]],
          ['body', 3, 'hello', false],
          ['body', 3, '', true],
          ['headers', 4, 403, []],
          ['body', 4, '', true],
        ],
        relays: 1,
      },
    );
  });

  it('refuses a request that comes after the first serve replied', async () => {
    const download = relaying('hello');
    const peer = fakeCli(request =>
      request.method === 'serve' ? [{id: request.id, result: {}}] : [],
    );
    const control = openCliControl(peer.stream);
    await control.serve(
      {...SERVE, delegatedDownload: download},
      () => undefined,
    );
    peer.send(makeHttpRequest(5));
    await settle();
    deepStrictEqual(
      {answers: answersOf(peer.requests), relays: download.relays},
      {
        answers: [
          ['headers', 5, 403, []],
          ['body', 5, '', true],
        ],
        relays: 0,
      },
    );
  });

  it('refuses every request when the serve delegates no download, or before any serve', async () => {
    const withoutDownload = waitingServe();
    withoutDownload.peer.send(makeHttpRequest(6));
    const beforeServe = fakeCli(() => []);
    openCliControl(beforeServe.stream);
    beforeServe.send(makeHttpRequest(7));
    await settle();
    deepStrictEqual(
      [
        answersOf(withoutDownload.peer.requests),
        answersOf(beforeServe.requests),
      ],
      [
        [
          ['headers', 6, 403, []],
          ['body', 6, '', true],
        ],
        [
          ['headers', 7, 403, []],
          ['body', 7, '', true],
        ],
      ],
    );
  });

  it('ignores a makehttpreq without the request’s shape', async () => {
    const {peer} = waitingServe(relaying('hello'));
    peer.send({id: null, method: 'makehttpreq', params: {url: ADDRESS}});
    await settle();
    deepStrictEqual(answersOf(peer.requests), []);
  });

  it('completes the answer when the relay fails', async () => {
    const {peer} = waitingServe({
      address: ADDRESS,
      relay: () => Promise.reject(new Error('relay failed')),
    });
    peer.send(makeHttpRequest(8));
    await settle();
    deepStrictEqual(answersOf(peer.requests), [['body', 8, '', true]]);
  });

  it('sends nothing more once the connection ended', async () => {
    const held = {release: (): void => undefined};
    const {peer, control} = waitingServe({
      address: ADDRESS,
      relay: sink =>
        new Promise<void>(resolve => {
          held.release = () => {
            sink.write(new Uint8Array([1]));
            resolve();
          };
        }),
    });
    peer.send(makeHttpRequest(9));
    await settle();
    control.close();
    held.release();
    await settle();
    deepStrictEqual(answersOf(peer.requests), []);
  });
});
