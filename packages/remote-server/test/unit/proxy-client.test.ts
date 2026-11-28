import {deepStrictEqual} from 'node:assert';
import {Duplex, PassThrough} from 'node:stream';
import {
  type ClientEnvironment,
  type HelperParameters,
  type MessageHandler,
  type PlainData,
  type RequestOutcome,
} from 'lib-helper';
import {serveInProcess} from 'lib-helper/testing/in-process-helper';
import {MemoryFilePort} from 'lib-helper/testing/memory-file-port';
import {FakeEndpointPort} from 'lib-helper/testing/fake-endpoint';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {clientEnvironment} from 'lib-helper/testing/client-environment';
import {drive as driveClock} from 'lib-helper/testing/drive';
import {
  attachProxy,
  dataSocketPath,
  leaseOver,
  PROXY_ANSWER_MILLISECONDS,
  PROXY_ENDPOINT_PREFIX,
  type ProxyChannel,
} from '../../src/proxy/proxy-client.ts';

const TICKET = 'ab'.repeat(32);
const ACCESS = {
  token: 'gho_token',
  proxy: {url: '', strictSsl: true, noProxy: []},
};
const PLACES = {
  runtimeFolder: '/run/user/1000',
  program: '/ext/dist/proxy.js',
  domain: 'tunnels.example',
  profileKey: 'profile-1',
};

/** A channel that answers each request with the next of `outcomes`, and records what it was asked. */
function channelOf(...outcomes: RequestOutcome[]) {
  const asked: Array<[PlainData, number]> = [];
  let releases = 0;
  const channel: ProxyChannel = {
    request(body, limit) {
      asked.push([body, limit]);
      return Promise.resolve(outcomes.shift() ?? {kind: 'helperGone'});
    },
    release() {
      releases += 1;
    },
  };
  return {channel, asked, releases: () => releases};
}

/** A connector that hands out an in-process stream and records the socket and what was written first. */
function connectorOf() {
  const sockets: string[] = [];
  const written = new PassThrough();
  return {
    sockets,
    written,
    connect: (socket: string) => {
      sockets.push(socket);
      return Promise.resolve(
        Duplex.from({readable: new PassThrough(), writable: written}),
      );
    },
  };
}

describe("a window's lease on the local proxy", () => {
  it('collects an opened stream from the data socket with its ticket on the first line', async () => {
    const {channel, asked} = channelOf({
      kind: 'reply',
      body: {
        type: 'opened',
        socket: '/run/rtd-0123456789abcdef.sock',
        ticket: TICKET,
      },
    });
    const connector = connectorOf();
    const outcome = await leaseOver(channel, connector.connect).open(
      'my-box',
      31545,
    );
    const [first] = (await Promise.all([
      new Promise(resolve => connector.written.once('data', resolve)),
    ])) as [Buffer];
    deepStrictEqual(
      [outcome.kind, connector.sockets, first.toString(), asked],
      [
        'opened',
        ['/run/rtd-0123456789abcdef.sock'],
        `${TICKET}\n`,
        [
          [
            {type: 'open', tunnelName: 'my-box', port: 31545},
            PROXY_ANSWER_MILLISECONDS,
          ],
        ],
      ],
    );
  });

  it("passes on the proxy's refusal, and fails a stream when the proxy is gone, silent, refusing, out of form, or its data socket can't be reached", async () => {
    const outcomes: RequestOutcome[] = [
      {
        kind: 'reply',
        body: {type: 'failed', reason: 'limit', detail: 'ten ports'},
      },
      {kind: 'helperGone'},
      {kind: 'timeout'},
      {kind: 'rejected', reason: 'not a proxy request'},
      {kind: 'reply', body: {type: 'nonsense'}},
      {kind: 'reply', body: {type: 'attached'}},
      {
        kind: 'reply',
        body: {type: 'opened', socket: '/run/rtd.sock', ticket: TICKET},
      },
    ];
    const {channel} = channelOf(...outcomes);
    const lease = leaseOver(channel, () => Promise.reject(new Error('ENOENT')));
    const results = [];
    for (const opening of outcomes.map(() => () => lease.open('my-box', 22))) {
      results.push(await opening());
    }
    deepStrictEqual(results, [
      {kind: 'failed', reason: 'limit', detail: 'ten ports'},
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: 'the local proxy has ended',
      },
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: 'the local proxy did not answer',
      },
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: 'the local proxy refused the request: not a proxy request',
      },
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: 'the local proxy answered out of form',
      },
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: 'the local proxy answered out of form',
      },
      {
        kind: 'failed',
        reason: 'unreachable',
        detail: "the local proxy's data socket could not be reached: ENOENT",
      },
    ]);
  });

  it('reads the kept serve result, keeps one, sees its keep refused, and gives the lease back', async () => {
    const {channel, releases} = channelOf(
      {kind: 'reply', body: {type: 'serve', served: {port: 8000}}},
      {kind: 'reply', body: {type: 'accepted'}},
      {kind: 'reply', body: {type: 'serve', served: {port: 8000}}},
      {kind: 'timeout'},
    );
    const lease = leaseOver(channel, connectorOf().connect);
    const results = [
      await lease.serveKept('my-box'),
      await lease.keepServe('my-box', {port: 9000}),
      await lease.keepServe('my-box', {port: 9000}),
      await lease.serveKept('my-box'),
    ];
    lease.release();
    deepStrictEqual(
      [results, releases()],
      [[{port: 8000}, true, false, null], 1],
    );
  });

  it('names a new data socket in the runtime folder each time, and a pipe on Windows', () => {
    const first = dataSocketPath('linux', '/run/user/1000');
    deepStrictEqual(
      [
        /^\/run\/user\/1000\/rtd-[0-9a-f]{16}\.sock$/.test(first),
        first === dataSocketPath('linux', '/run/user/1000'),
        /^\\\\\.\\pipe\\rtd-[0-9a-f]{16}$/.test(
          dataSocketPath('win32', 'C:\\t'),
        ),
      ],
      [true, false, true],
    );
  });
});

describe('starting or joining the local proxy', () => {
  let clock: FakeClock;
  let environment: ClientEnvironment;
  let answers: Map<string, PlainData>;
  let started: HelperParameters[];

  let refusing: boolean;

  const handler: MessageHandler = {
    onRequest: body =>
      refusing
        ? Promise.reject(new Error('no sign-in now'))
        : Promise.resolve(
            answers.get((body as {type: string}).type) ?? {type: 'attached'},
          ),
    runAction: () => Promise.resolve(),
  };

  function driven<T>(promise: Promise<T>): Promise<T> {
    return driveClock(promise, clock);
  }

  /** The outcome of attaching to the proxy, cancelled by `signal`. */
  function attached(signal = new AbortController().signal) {
    return driven(
      attachProxy(environment, PLACES, ACCESS, connectorOf().connect, signal),
    );
  }

  beforeEach(() => {
    clock = new FakeClock();
    answers = new Map();
    refusing = false;
    started = [];
    const endpoints = new FakeEndpointPort();
    const files = new MemoryFilePort();
    environment = clientEnvironment(
      {
        files,
        endpoints,
        spawn: specification => {
          started.push(
            serveInProcess(specification, {
              files,
              endpoints,
              handler,
              clock,
              logLine: () => undefined,
            }),
          );
          return Promise.resolve();
        },
      },
      clock,
    );
  });

  it('starts the proxy at a vscode-tunneling- endpoint with the domain and a data socket, with a minute of grace, and signs it in', async () => {
    const outcome = await attached();
    const [parameters] = started;
    deepStrictEqual(
      [
        outcome.kind,
        parameters?.endpoint
          .split('/')
          .pop()
          ?.startsWith(PROXY_ENDPOINT_PREFIX),
        parameters?.options.domain,
        String(parameters?.options.dataSocket).startsWith(
          '/run/user/1000/rtd-',
        ),
        parameters?.policy,
      ],
      [
        'attached',
        true,
        'tunnels.example',
        true,
        {kind: 'graceAfterLastLease', milliseconds: 60_000},
      ],
    );
  });

  it('fails when the proxy refuses the sign-in, and gives its lease back', async () => {
    answers.set('attach', {
      type: 'failed',
      reason: 'unauthorized',
      detail: 'no',
    });
    deepStrictEqual(await attached(), {kind: 'failed', detail: 'no'});
  });

  it('fails when the proxy rejects the sign-in, with its reason', async () => {
    refusing = true;
    deepStrictEqual(await attached(), {
      kind: 'failed',
      detail: 'the local proxy refused the request: no sign-in now',
    });
  });

  it('fails when the proxy answers the sign-in out of form', async () => {
    answers.set('attach', {type: 'accepted'});
    deepStrictEqual(await attached(), {
      kind: 'failed',
      detail: 'the local proxy answered out of form',
    });
  });

  it('fails when the proxy could not be started, naming why', async () => {
    const cancelled = new AbortController();
    cancelled.abort();
    deepStrictEqual(await attached(cancelled.signal), {
      kind: 'failed',
      detail: 'the local proxy could not be started: cancelled',
    });
  });
});
