import {deepStrictEqual, strictEqual} from 'node:assert';
import {serializeRecord} from '../../src/index.ts';
import type {EndpointConnection} from '../../src/endpoint/protocol.ts';
import type {EndPolicy} from '../../src/index.ts';
import {
  type HelperControl,
  type MessageHandler,
  serve,
  type ServeEnd,
} from '../../src/runtime/serve.ts';
import {FakeClock} from '../../src/testing/fake-clock.ts';
import {FakeEndpointPort} from '../../src/testing/fake-endpoint.ts';
import {MemoryFilePort} from '../../src/testing/memory-file-port.ts';

const ENDPOINT = '/run/rh-0123456789abcdef.sock';
const NONCE = 'nonce-1';
const RECORD_FILE = '/registry/ssh.connection/record.json';

/** The text of the record of a helper with `nonce`. */
function recordWith(nonce: string): string {
  return serializeRecord({
    version: 1,
    namespace: 'ssh.connection',
    recordKey: 'user@host:22',
    endpoint: ENDPOINT,
    nonce,
    startedByProcessId: 1,
    startedAt: 0,
    payload: {},
  });
}
const GRACE: EndPolicy = {kind: 'graceAfterLastLease', milliseconds: 3000};

/** A client end that collects what the helper sends and whether it was closed. */
interface TestClient {
  connection: EndpointConnection;
  received: unknown[];
  closed: boolean;
}

/** A promise and the call that resolves it. */
function pending(): {promise: Promise<void>; resolve: () => void} {
  const held: {resolve: () => void} = {resolve: () => undefined};
  const promise = new Promise<void>(resolve => {
    held.resolve = resolve;
  });
  return {
    promise,
    resolve: () => {
      held.resolve();
    },
  };
}

async function settled(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await Promise.resolve();
  }
}

describe('serve', () => {
  let port: FakeEndpointPort;
  let clock: FakeClock;
  let files: MemoryFilePort;
  let logged: string[];
  let traced: string[];
  let actions: string[];
  let ending: Promise<ServeEnd>;
  let handler: MessageHandler;

  function start(policy: EndPolicy = GRACE): void {
    ending = serve({
      endpoint: ENDPOINT,
      nonce: NONCE,
      recordFile: RECORD_FILE,
      files,
      payload: {port: 49152},
      policy,
      handler,
      port,
      clock: () => clock.now(),
      scheduler: clock.scheduler(),
      helloLimitMilliseconds: 500,
      logLine: line => logged.push(line),
      traceLine: line => traced.push(line),
    });
  }

  async function connect(nonce: string | null = NONCE): Promise<TestClient> {
    await settled();
    const client: TestClient = {
      connection: await port.connect(ENDPOINT),
      received: [],
      closed: false,
    };
    client.connection.onMessage(message => client.received.push(message));
    client.connection.onClose(() => {
      client.closed = true;
    });
    if (nonce !== null) {
      client.connection.send({type: 'hello', nonce, understands: ['ending']});
    }
    await settled();
    return client;
  }

  beforeEach(() => {
    port = new FakeEndpointPort();
    clock = new FakeClock();
    files = new MemoryFilePort();
    files.files.set(RECORD_FILE, recordWith(NONCE));
    logged = [];
    traced = [];
    actions = [];
    handler = {
      onRequest: (body, context) => {
        if (body === 'fail') {
          return Promise.reject(new Error('cannot do that'));
        }
        if (body === 'fail with text') {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a handler that breaks its contract, on purpose
          return Promise.reject('plain text');
        }
        if (body === 'shout') {
          context.broadcast(`lease ${String(context.lease)} shouts`);
        }
        return Promise.resolve({echo: body, lease: context.lease});
      },
      runAction: action => {
        actions.push(action);
        return Promise.resolve();
      },
    };
  });

  it('welcomes a hello with the nonce: lease 1, the live leases and the payload', async () => {
    start();
    const client = await connect();
    deepStrictEqual(client.received, [
      {type: 'welcome', lease: 1, leases: [1], payload: {port: 49152}},
    ]);
  });

  it('refuses a hello with another nonce and closes the connection', async () => {
    start();
    const client = await connect('wrong');
    deepStrictEqual([client.received, client.closed], [[], true]);
  });

  it('refuses a first message that is not a hello', async () => {
    start();
    const client = await connect(null);
    client.connection.send({type: 'stop'});
    await settled();
    strictEqual(client.closed, true);
  });

  it('closes a connection that does not say hello in time', async () => {
    start();
    const client = await connect(null);
    clock.advance(500);
    await settled();
    deepStrictEqual(
      [client.closed, logged],
      [true, ['a connection did not say hello in time']],
    );
  });

  it('numbers leases in arrival order and tells the earlier leases', async () => {
    start();
    const first = await connect();
    const second = await connect();
    deepStrictEqual(
      [first.received.at(-1), second.received[0]],
      [
        {type: 'leaseListChanged', leases: [1, 2]},
        {type: 'welcome', lease: 2, leases: [1, 2], payload: {port: 49152}},
      ],
    );
  });

  it('treats a closed connection as a released lease', async () => {
    start();
    const first = await connect();
    const second = await connect();
    first.connection.close();
    await settled();
    deepStrictEqual(second.received.at(-1), {
      type: 'leaseListChanged',
      leases: [2],
    });
  });

  it("answers a request with the handler's reply", async () => {
    start();
    const client = await connect();
    client.connection.send({type: 'request', requestId: 7, body: 'ping'});
    await settled();
    deepStrictEqual(client.received.at(-1), {
      type: 'reply',
      requestId: 7,
      body: {echo: 'ping', lease: 1},
    });
  });

  it('answers a request the handler rejects with a failed reply', async () => {
    start();
    const client = await connect();
    client.connection.send({type: 'request', requestId: 8, body: 'fail'});
    await settled();
    deepStrictEqual(client.received.at(-1), {
      type: 'failed',
      requestId: 8,
      reason: 'cannot do that',
    });
  });

  it('names a rejection that is not an Error by its text', async () => {
    start();
    const client = await connect();
    client.connection.send({
      type: 'request',
      requestId: 9,
      body: 'fail with text',
    });
    await settled();
    deepStrictEqual(client.received.at(-1), {
      type: 'failed',
      requestId: 9,
      reason: 'plain text',
    });
  });

  it("delivers the handler's broadcast to every lease", async () => {
    start();
    const first = await connect();
    const second = await connect();
    second.connection.send({type: 'request', requestId: 1, body: 'shout'});
    await settled();
    deepStrictEqual(first.received.at(-1), {
      type: 'message',
      body: 'lease 2 shouts',
    });
  });

  it('ignores a message that is not a request, and says so in its log', async () => {
    start();
    const client = await connect();
    client.connection.send({type: 'hello', nonce: NONCE});
    await settled();
    deepStrictEqual(
      [client.received.length, logged],
      [1, ['a message that is not a request was ignored']],
    );
  });

  it('#3440: traces each lease that opens and closes, with the leases still live', async () => {
    start();
    await connect();
    const second = await connect();
    second.connection.close();
    await settled();
    deepStrictEqual(traced, [
      'lease 1 opened; 1 live',
      'lease 2 opened; 2 live',
      'lease 2 closed; 1 live',
    ]);
  });

  it('#3440: traces its end, by a stop or by its policy, and a hello refused while it ends', async () => {
    start();
    const client = await connect();
    client.connection.send({type: 'stop'});
    await ending;
    const stopped = traced.filter(line => !line.startsWith('lease'));
    port = new FakeEndpointPort();
    files.files.set(RECORD_FILE, recordWith(NONCE));
    traced = [];
    start();
    const waiting = await waitingAtTheFire();
    waiting.connection.send({
      type: 'hello',
      nonce: NONCE,
      understands: ['ending'],
    });
    await ending;
    deepStrictEqual(
      [stopped, traced.filter(line => !line.startsWith('lease'))],
      [
        ['the helper ends: a stop came'],
        [
          'the helper ends: no lease opened within its end policy',
          'a hello was refused: the helper is ending',
        ],
      ],
    );
  });

  it('ends on stop, closing every connection and the endpoint', async () => {
    start();
    const client = await connect();
    client.connection.send({type: 'stop'});
    deepStrictEqual(
      [await ending, client.closed, port.isListening(ENDPOINT)],
      ['stopped', true, false],
    );
  });

  it('contracts X2: a stopped helper removes its own record before it closes', async () => {
    const order: string[] = [];
    const remove = files.remove.bind(files);
    files.remove = async file => {
      order.push('remove');
      await remove(file);
    };
    const listen = port.listen.bind(port);
    port.listen = async (endpoint, onConnection) => {
      const server = await listen(endpoint, connection => {
        const close = connection.close.bind(connection);
        connection.close = () => {
          order.push('connection closed');
          close();
        };
        onConnection(connection);
      });
      return {
        close: () => {
          order.push('server closed');
          return server.close();
        },
      };
    };
    start();
    const client = await connect();
    client.connection.send({type: 'stop'});
    await ending;
    deepStrictEqual(order, ['remove', 'connection closed', 'server closed']);
  });

  it('contracts X2: a helper ended by its end policy removes its own record', async () => {
    start();
    await settled();
    clock.advance(3000);
    await ending;
    strictEqual(files.files.has(RECORD_FILE), false);
  });

  it('contracts X2: a helper ended by its end policy keeps a record with another nonce', async () => {
    files.files.set(RECORD_FILE, recordWith('nonce-2'));
    start();
    await settled();
    clock.advance(3000);
    await ending;
    strictEqual(files.files.has(RECORD_FILE), true);
  });

  it('contracts X2: a failing record removal is logged and the helper still closes', async () => {
    files.remove = () => Promise.reject(new Error('read-only folder'));
    start();
    const client = await connect();
    client.connection.send({type: 'stop'});
    await ending;
    deepStrictEqual(
      [logged, port.isListening(ENDPOINT)],
      [["the helper's record was not removed: read-only folder"], false],
    );
  });

  it('ends by the grace policy after the last lease closes', async () => {
    start();
    const client = await connect();
    client.connection.close();
    await settled();
    clock.advance(3000);
    deepStrictEqual(
      [await ending, port.isListening(ENDPOINT)],
      ['policy', false],
    );
  });

  /**
   * A connection that has not said hello, at the turn the end policy fires: the last lease closed 3000 ms ago, and the
   * connection came 300 ms before, within the limit for its hello.
   */
  async function waitingAtTheFire(): Promise<TestClient> {
    const first = await connect();
    first.connection.close();
    await settled();
    clock.advance(2700);
    const waiting = await connect(null);
    clock.advance(300);
    return waiting;
  }

  it('contracts X2: a hello after the end policy fired is answered ending, with no lease, and its connection closes with the helper', async () => {
    start();
    const waiting = await waitingAtTheFire();
    waiting.connection.send({
      type: 'hello',
      nonce: NONCE,
      understands: ['ending'],
    });
    await settled();
    deepStrictEqual(
      [waiting.received, await ending, waiting.closed],
      [[{type: 'ending'}], 'policy', true],
    );
  });

  it('contracts X2: a hello that does not name ending, after the end policy fired, is closed with no message', async () => {
    start();
    const waiting = await waitingAtTheFire();
    waiting.connection.send({type: 'hello', nonce: NONCE});
    await settled();
    deepStrictEqual(
      [waiting.received, waiting.closed, await ending],
      [[], true, 'policy'],
    );
  });

  it('contracts X2: a hello during the end action of a delayed check is answered ending, and the endpoint stays until the action is done', async () => {
    const action = pending();
    handler.runAction = () => action.promise;
    start({
      kind: 'delayedCheckAfterLastLease',
      milliseconds: 10_000,
      action: 'stopContainers',
      actionBound: 12_000,
    });
    const first = await connect();
    first.connection.close();
    await settled();
    clock.advance(10_000);
    await settled();
    const during = await connect();
    const listeningDuring = port.isListening(ENDPOINT);
    action.resolve();
    deepStrictEqual(
      [during.received, listeningDuring, await ending, during.closed],
      [[{type: 'ending'}], true, 'policy', true],
    );
  });

  const DELAYED_CHECK: EndPolicy = {
    kind: 'delayedCheckAfterLastLease',
    milliseconds: 10_000,
    action: 'stopContainers',
    actionBound: 12_000,
  };

  it('a handler with work pending when the policy’s delay runs out, twice, keeps the helper whole: a hello then gets a lease, not ending, and each deferral is traced with its count', async () => {
    handler.pending = () => true;
    start(DELAYED_CHECK);
    const first = await connect();
    first.connection.close();
    await settled();
    clock.advance(10_000);
    await settled();
    clock.advance(10_000);
    await settled();
    const during = await connect();
    deepStrictEqual(
      [
        during.received.map(message => (message as {type: string}).type),
        port.isListening(ENDPOINT),
        traced.filter(line => line.startsWith('the helper stays')),
        actions,
      ],
      [
        ['welcome'],
        true,
        [
          'the helper stays: its handler has work pending (re-arm 1)',
          'the helper stays: its handler has work pending (re-arm 2)',
        ],
        [],
      ],
    );
  });

  it('a handler that turns idle lets the helper end one delay later by its policy, its action running once and at once', async () => {
    const calls: string[] = [];
    let busy = true;
    handler.pending = () => {
      calls.push('pending');
      return busy;
    };
    handler.runAction = action => {
      calls.push(`runAction ${action}`);
      return Promise.resolve();
    };
    start(DELAYED_CHECK);
    const first = await connect();
    first.connection.close();
    await settled();
    clock.advance(10_000);
    await settled();
    busy = false;
    clock.advance(10_000);
    await settled();
    deepStrictEqual(
      [calls, await ending],
      [['pending', 'pending', 'runAction stopContainers'], 'policy'],
    );
  });

  it('a pending that throws counts as idle: the helper ends at the delay, and logs the failure once', async () => {
    handler.pending = () => {
      throw new Error('cannot say');
    };
    start(DELAYED_CHECK);
    const first = await connect();
    first.connection.close();
    await settled();
    clock.advance(10_000);
    await settled();
    deepStrictEqual(
      [
        await ending,
        logged.filter(line => line.includes('whether it is busy')),
        actions,
      ],
      [
        'policy',
        ['the handler failed to say whether it is busy: cannot say'],
        ['stopContainers'],
      ],
    );
  });

  it('contracts X2: a hello a turn before the end policy would fire is a lease, and the policy does not end the helper', async () => {
    start();
    await settled();
    clock.advance(2999);
    const client = await connect();
    clock.advance(10_000);
    await settled();
    deepStrictEqual(
      [
        client.received.map(message => (message as {type: string}).type),
        client.closed,
        port.isListening(ENDPOINT),
      ],
      [['welcome'], false, true],
    );
  });

  it('contracts X2: a hello after a stop arrived is answered ending', async () => {
    start();
    const first = await connect();
    const waiting = await connect(null);
    first.connection.send({type: 'stop'});
    waiting.connection.send({
      type: 'hello',
      nonce: NONCE,
      understands: ['ending'],
    });
    await settled();
    deepStrictEqual(
      [waiting.received, await ending],
      [[{type: 'ending'}], 'stopped'],
    );
  });

  it('contracts X2: a refused hello does not tell the handler of a lease', async () => {
    const heard: Array<readonly number[]> = [];
    handler.onLeasesChanged = leaseIds => heard.push(leaseIds);
    start();
    const waiting = await waitingAtTheFire();
    waiting.connection.send({
      type: 'hello',
      nonce: NONCE,
      understands: ['ending'],
    });
    await settled();
    await ending;
    // Only the lease of the first window, granted and then closed: the refused hello adds nothing.
    deepStrictEqual(heard, [[1], []]);
  });

  it('ends by its policy when no lease ever opens', async () => {
    start();
    await settled();
    clock.advance(3000);
    deepStrictEqual(
      [await ending, port.isListening(ENDPOINT)],
      ['policy', false],
    );
  });

  describe('a notice to the lease that asked', () => {
    beforeEach(() => {
      handler.onRequest = (body, context) => {
        context.notify(`for lease ${String(context.lease)}`);
        return Promise.resolve({echo: body});
      };
    });

    it('reaches that lease before the reply, and no other', async () => {
      start();
      const first = await connect();
      const second = await connect();
      first.connection.send({type: 'request', requestId: 1, body: 'x'});
      await settled();
      deepStrictEqual(
        [
          first.received.slice(-2),
          second.received.map(message => (message as {type: string}).type),
        ],
        [
          [
            {type: 'message', body: 'for lease 1'},
            {type: 'reply', requestId: 1, body: {echo: 'x'}},
          ],
          ['welcome'],
        ],
      );
    });
  });

  describe('a handler that watches the helper', () => {
    let controls: HelperControl[];
    let listeningWhenAttached: boolean[];
    let leaseLists: Array<readonly number[]>;

    beforeEach(() => {
      controls = [];
      listeningWhenAttached = [];
      leaseLists = [];
      handler.attach = control => {
        controls.push(control);
        listeningWhenAttached.push(port.isListening(ENDPOINT));
      };
      handler.onLeasesChanged = leaseIds => {
        leaseLists.push(leaseIds);
      };
    });

    it('is attached once, before the endpoint listens', async () => {
      start();
      await settled();
      deepStrictEqual(
        [controls.length, listeningWhenAttached, port.isListening(ENDPOINT)],
        [1, [false], true],
      );
    });

    it('hears of a granted lease after its welcome, and of a lease that closed', async () => {
      start();
      const first = await connect();
      const second = await connect();
      first.connection.close();
      await settled();
      deepStrictEqual(leaseLists, [[1], [1, 2], [2]]);
      second.connection.close();
    });

    it('logs a handler that throws on a lease change and keeps serving', async () => {
      handler.onLeasesChanged = () => {
        throw new Error('consumer bug');
      };
      start();
      const client = await connect();
      deepStrictEqual(
        [logged, client.received.length],
        [['the handler failed on a lease change: consumer bug'], 1],
      );
    });

    it('hears nothing for a connection that was refused', async () => {
      start();
      await connect('wrong');
      deepStrictEqual(leaseLists, []);
    });

    it('can tell the new lease something from the call, because the welcome came first', async () => {
      handler.onLeasesChanged = leaseIds => {
        controls[0]?.broadcast({owner: leaseIds[0] ?? 0});
      };
      start();
      const client = await connect();
      deepStrictEqual(client.received, [
        {type: 'welcome', lease: 1, leases: [1], payload: {port: 49152}},
        {type: 'message', body: {owner: 1}},
      ]);
    });

    it('can tell every lease something at any time', async () => {
      start();
      const first = await connect();
      const second = await connect();
      controls[0]?.broadcast('hello from the handler');
      await settled();
      deepStrictEqual(
        [first.received.at(-1), second.received.at(-1)],
        [
          {type: 'message', body: 'hello from the handler'},
          {type: 'message', body: 'hello from the handler'},
        ],
      );
    });

    it('can end the helper, as a stop from a client does', async () => {
      start();
      const client = await connect();
      controls[0]?.stop();
      deepStrictEqual(
        [await ending, client.closed, port.isListening(ENDPOINT)],
        ['stopped', true, false],
      );
    });
  });

  async function endByDelayedCheck(): Promise<ServeEnd> {
    start({
      kind: 'delayedCheckAfterLastLease',
      milliseconds: 10000,
      action: 'stopContainers',
      actionBound: 12_000,
    });
    const client = await connect();
    client.connection.close();
    await settled();
    clock.advance(10000);
    return ending;
  }

  it("runs the delayed check's action before it ends", async () => {
    deepStrictEqual(
      [await endByDelayedCheck(), actions],
      ['policy', ['stopContainers']],
    );
  });

  it('ends even when the action fails, and logs the failure', async () => {
    handler.runAction = () => Promise.reject(new Error('docker gone'));
    deepStrictEqual(
      [await endByDelayedCheck(), logged],
      ['policy', ['the end action failed: docker gone']],
    );
  });

  it('never starts without a usable policy', async () => {
    start({kind: 'graceAfterLastLease', milliseconds: 0});
    const outcome = await ending.then(
      () => 'resolved',
      () => 'rejected',
    );
    deepStrictEqual([outcome, port.isListening(ENDPOINT)], ['rejected', false]);
  });
});
