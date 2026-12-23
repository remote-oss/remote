import {deepStrictEqual, strictEqual} from 'node:assert';
import {HelperLease, type HelperMessage, type ServeEnd} from 'lib-helper';
import type {ScriptOutcome, ScriptRequest} from 'lib-host';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {FakeEndpointPort} from 'lib-helper/testing/fake-endpoint';
import {MemoryFilePort} from 'lib-helper/testing/memory-file-port';
import {
  proxyHelperOptions,
  READY_LIMIT_MILLISECONDS,
  runProxyHelper,
} from '../../src/proxy/proxy-helper.ts';
import {
  RELAY_READY_MARKER,
  RELAY_TEXT,
  relayArguments,
} from '../../src/proxy/relay.ts';
import {
  SERVER_START_TIME_SCRIPT,
  serverStopRequest,
} from '../../src/proxy/server-stop.ts';
import {
  COMMIT,
  DISTRO,
  FakeListenPort,
  type FakeRelay,
  FakeRunner,
  helperParameters,
  HELPER_PORT,
  SERVER_NODE,
  SERVER_PORT,
  SERVER_PROCESS_ID,
  textOf,
  TOKEN,
} from './proxy-fixture.ts';

const MAXIMUM_RELAYS = 32;
const START_TIME = '7700';
const VERSION_REQUEST = 'GET /version HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n';
const EDITOR_REQUEST =
  'GET /?reconnectionToken=x HTTP/1.1\r\nUpgrade: websocket\r\n\r\n';

async function settled(rounds = 40): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await Promise.resolve();
  }
}

/** One running helper over fakes, and the means to drive it. */
class Helper {
  readonly clock = new FakeClock();
  readonly endpoints = new FakeEndpointPort();
  readonly files = new MemoryFilePort();
  readonly listener = new FakeListenPort();
  readonly runner = new FakeRunner();
  readonly lines: string[] = [];
  readonly scripts: ScriptRequest[] = [];
  /** The start-time reads, apart from the other scripts. */
  readonly startTimeReads: ScriptRequest[] = [];
  /** What the start-time read writes, or null when it ends with status 1, as for a process that is gone. */
  private readonly startTime: string | null;
  scriptOutcome: ScriptOutcome = {kind: 'exited', status: 0};
  readonly ended: Promise<ServeEnd>;

  constructor(startTime: string | null = START_TIME) {
    this.startTime = startTime;
    this.ended = runProxyHelper({
      parameters: helperParameters(),
      endpoints: this.endpoints,
      files: this.files,
      clock: () => this.clock.now(),
      scheduler: this.clock.scheduler(),
      helloLimitMilliseconds: 500,
      listener: this.listener,
      runner: this.runner,
      channel: {
        runScript: (request, onLine) => {
          if (request.script === SERVER_START_TIME_SCRIPT) {
            this.startTimeReads.push(request);
            if (this.startTime === null) {
              return Promise.resolve({kind: 'exited', status: 1});
            }
            onLine(this.startTime);
            return Promise.resolve({kind: 'exited', status: 0});
          }
          this.scripts.push(request);
          return Promise.resolve(this.scriptOutcome);
        },
      },
      logLine: line => {
        this.lines.push(line);
      },
    });
  }

  /** A window takes a lease on the helper. */
  async lease(): Promise<HelperLease> {
    await settled();
    const connection = await this.endpoints.connect('endpoint-1');
    const welcome = await new Promise<
      Extract<HelperMessage, {type: 'welcome'}>
    >(resolve => {
      connection.onMessage(message => {
        resolve(message as Extract<HelperMessage, {type: 'welcome'}>);
      });
      connection.send({type: 'hello', nonce: 'nonce-1', understands: []});
    });
    return new HelperLease(
      connection,
      welcome,
      true,
      (milliseconds, callback) =>
        this.clock.scheduler().setTimer(milliseconds, callback),
    );
  }

  /** Lets the clock run on by `milliseconds`, a step at a time, with the work between the steps. */
  async advance(milliseconds: number): Promise<void> {
    for (let spent = 0; spent < milliseconds; spent += 100) {
      await settled();
      this.clock.advance(Math.min(100, milliseconds - spent));
    }
    await settled();
  }

  /** A client connects to the port and sends `first`. */
  connect(first: string): ReturnType<FakeListenPort['connect']> {
    const socket = this.listener.connect();
    socket.receive(first);
    return socket;
  }
}

/** A helper with one lease whose probe request is sent and has dialled its relay. */
async function probing(): Promise<{
  helper: Helper;
  held: Awaited<ReturnType<Helper['lease']>>;
  answer: ReturnType<Awaited<ReturnType<Helper['lease']>>['request']>;
}> {
  const helper = new Helper();
  const held = await helper.lease();
  const answer = held.request({kind: 'probe'}, 20_000);
  await settled();
  return {helper, held, answer};
}

describe('D5h the proxy helper (brief-wsl-connect §4)', () => {
  it('con5-version: GET /version is answered by the helper with the commit alone, unauthenticated, and is not relayed', async () => {
    const helper = new Helper();
    await settled();
    const socket = helper.connect(VERSION_REQUEST);
    const answer = textOf(socket.written);
    deepStrictEqual(
      [
        answer.startsWith('HTTP/1.1 200 OK\r\n'),
        answer.endsWith(`\r\n\r\n${COMMIT}`),
        answer.includes(`Content-Length: ${String(COMMIT.length)}\r\n`),
        socket.ended,
        helper.runner.requests.length,
      ],
      [true, true, true, true, 0],
    );
  });

  it('con5-version: a request line that arrives in two pieces is read whole, and a version query is answered too', async () => {
    const helper = new Helper();
    await settled();
    const socket = helper.listener.connect();
    socket.receive('GET /ver');
    socket.receive('sion?x=1 HTTP/1.1\r\n\r\n');
    deepStrictEqual(
      [textOf(socket.written).endsWith(COMMIT), helper.runner.requests.length],
      [true, 0],
    );
  });

  it('con5-relay: each connection runs one wsl.exe relay with the fixed text, the server’s node and its port, and nothing of the connection in it', async () => {
    const helper = new Helper();
    await settled();
    helper.connect(EDITOR_REQUEST);
    helper.connect(EDITOR_REQUEST);
    await settled();
    deepStrictEqual(
      [
        helper.runner.requests.map(request => request.distro),
        helper.runner.requests.map(request => request.program),
        helper.runner.requests.map(request => request.programArguments),
        helper.runner.relays.length,
        relayArguments(DISTRO, SERVER_NODE, SERVER_PORT),
      ],
      [
        [DISTRO, DISTRO],
        [SERVER_NODE, SERVER_NODE],
        [
          ['-e', RELAY_TEXT, String(SERVER_PORT)],
          ['-e', RELAY_TEXT, String(SERVER_PORT)],
        ],
        2,
        [
          '-d',
          DISTRO,
          '--exec',
          SERVER_NODE,
          '-e',
          RELAY_TEXT,
          String(SERVER_PORT),
        ],
      ],
    );
  });

  it('con5-ready: nothing reaches the relay before its marker, the bytes that came before go first, and then both ways flow', async () => {
    const helper = new Helper();
    await settled();
    const socket = helper.connect(EDITOR_REQUEST);
    await settled();
    const relay = helper.runner.relays[0];
    socket.receive('more');
    const before = relay?.written.length;
    relay?.error(RELAY_READY_MARKER.slice(0, 8));
    relay?.error(`${RELAY_READY_MARKER.slice(8)}\n`);
    socket.receive('after');
    relay?.error('ECONNRESET');
    relay?.output('from the server');
    deepStrictEqual(
      [before, textOf(relay?.written ?? []), textOf(socket.written)],
      [0, `${EDITOR_REQUEST}moreafter`, 'from the server'],
    );
  });

  it('con5-ready: a relay that writes no marker within 10 s is killed and its connection closed, with the output of the server held back', async () => {
    const helper = new Helper();
    await settled();
    const held = await helper.lease();
    const socket = helper.connect(EDITOR_REQUEST);
    await settled();
    const relay = helper.runner.relays[0];
    relay?.output('early');
    await helper.advance(READY_LIMIT_MILLISECONDS - 100);
    const early = [relay?.killed, socket.destroyed];
    await helper.advance(200);
    deepStrictEqual(
      [
        early,
        relay?.killed,
        socket.destroyed,
        textOf(socket.written),
        helper.lines.some(line => line.includes('not ready')),
      ],
      [[false, false], true, true, '', true],
    );
    held.release();
  });

  it('con5-ready: a relay that starts and then ends after its marker ends its connection', async () => {
    const helper = new Helper();
    await settled();
    const socket = helper.connect(EDITOR_REQUEST);
    await settled();
    const relay = helper.runner.relays[0];
    relay?.error(RELAY_READY_MARKER);
    relay?.exit(0);
    await settled();
    deepStrictEqual([socket.ended, socket.destroyed], [true, false]);
  });

  /** What a relay that writes `errorOutput` and then ends by `end`, before its marker, leaves: its connection's state and the log. */
  async function endedBeforeMarker(
    errorOutput: string,
    end: (relay: FakeRelay | undefined) => void,
  ): Promise<unknown[]> {
    const helper = new Helper();
    const held = await helper.lease();
    const socket = helper.connect(EDITOR_REQUEST);
    await settled();
    const relay = helper.runner.relays[0];
    relay?.error(errorOutput);
    end(relay);
    await helper.advance(READY_LIMIT_MILLISECONDS + 200);
    held.release();
    return [socket.ended, socket.destroyed, helper.lines];
  }

  it('con5-ready: a relay that ends with no marker, as one does when the server is not there, ends its connection at once, is logged with its status and error output, and is not timed again', async () => {
    deepStrictEqual(
      await endedBeforeMarker('ECONNREFUSED\u0000\n', relay => {
        relay?.exit(1);
      }),
      [
        true,
        false,
        ['a relay ended before it was ready, status 1: ECONNREFUSED'],
      ],
    );
  });

  it('con5-ready: a relay whose run fails before its marker is logged with the failure and an error output cut to 200 characters', async () => {
    deepStrictEqual(
      await endedBeforeMarker('x'.repeat(250), relay => {
        relay?.fail();
      }),
      [
        true,
        false,
        [`a relay ended before it was ready, spawnFailed: ${'x'.repeat(200)}`],
      ],
    );
  });

  it('con5-close: a client that goes away ends its own relay and no other', async () => {
    const helper = new Helper();
    await settled();
    const first = helper.connect(EDITOR_REQUEST);
    helper.connect(EDITOR_REQUEST);
    await settled();
    first.close();
    await settled();
    deepStrictEqual(
      helper.runner.relays.map(relay => relay.killed),
      [true, false],
    );
  });

  it('con5-cap: the 33rd relay is closed and logged, without a process, and a place that frees is used again', async () => {
    const helper = new Helper();
    await settled();
    const sockets = Array.from({length: MAXIMUM_RELAYS}, () =>
      helper.connect(EDITOR_REQUEST),
    );
    await settled();
    const over = helper.connect(EDITOR_REQUEST);
    await settled();
    const started = helper.runner.requests.length;
    sockets[0]?.close();
    await settled();
    helper.connect(EDITOR_REQUEST);
    await settled();
    deepStrictEqual(
      [
        started,
        over.destroyed,
        helper.lines.filter(line => line.includes('relays are running')).length,
        helper.runner.requests.length,
      ],
      [MAXIMUM_RELAYS, true, 1, MAXIMUM_RELAYS + 1],
    );
  });

  it('con5-cap: a version request is answered while every relay place is taken', async () => {
    const helper = new Helper();
    await settled();
    for (let count = 0; count < MAXIMUM_RELAYS; count++) {
      helper.connect(EDITOR_REQUEST);
    }
    await settled();
    const socket = helper.connect(VERSION_REQUEST);
    strictEqual(textOf(socket.written).endsWith(COMMIT), true);
  });

  it('con5-start-failed: a relay that cannot start closes its connection and is logged', async () => {
    const helper = new Helper();
    helper.runner.failure = {
      kind: 'failed',
      failure: {kind: 'wslMissing', detail: 'no wsl.exe'},
    };
    await settled();
    const socket = helper.connect(EDITOR_REQUEST);
    await settled();
    deepStrictEqual(
      [socket.destroyed, helper.lines],
      [true, ['a relay could not start: wslMissing']],
    );
  });

  it('con5-long-line: a first line with no end within 4096 bytes is relayed, not held', async () => {
    const helper = new Helper();
    await settled();
    helper.connect('x'.repeat(5000));
    await settled();
    strictEqual(helper.runner.requests.length, 1);
  });

  it('con5-token: the starter gives the token once and every lease gets it with the port and the commit; a second give changes nothing, and the token is in no record, log line or relay request', async () => {
    const helper = new Helper();
    const starter = await helper.lease();
    const before = await starter.request({kind: 'info'}, 1000);
    const given = await starter.request(
      {kind: 'provision', token: TOKEN},
      1000,
    );
    const again = await starter.request(
      {kind: 'provision', token: 'other'},
      1000,
    );
    const joiner = await helper.lease();
    const info = await joiner.request({kind: 'info'}, 1000);
    helper.connect(EDITOR_REQUEST);
    await settled();
    deepStrictEqual(
      [
        before,
        given,
        again,
        info,
        JSON.stringify([
          ...helper.files.files.values(),
          helper.lines,
          helper.runner.requests,
        ]).includes(TOKEN),
      ],
      [
        {
          kind: 'reply',
          body: {
            port: HELPER_PORT,
            token: '',
            commit: COMMIT,
            serverPort: SERVER_PORT,
            serverProcessId: SERVER_PROCESS_ID,
          },
        },
        {kind: 'reply', body: {}},
        {kind: 'reply', body: {}},
        {
          kind: 'reply',
          body: {
            port: HELPER_PORT,
            token: TOKEN,
            commit: COMMIT,
            serverPort: SERVER_PORT,
            serverProcessId: SERVER_PROCESS_ID,
          },
        },
        false,
      ],
    );
  });

  it('con5-token: a request that is no known kind, and a give with no token, are rejected', async () => {
    const helper = new Helper();
    const held = await helper.lease();
    deepStrictEqual(
      [
        await held.request({kind: 'nothing'}, 1000),
        await held.request({kind: 'provision'}, 1000),
      ],
      [
        {kind: 'rejected', reason: 'unknown request'},
        {kind: 'rejected', reason: 'provision needs a token'},
      ],
    );
  });

  it('con5-end: five seconds after the last lease, and not before, the server is stopped by its process id and node, then the helper ends and closes its port and its relays', async () => {
    const helper = new Helper();
    const held = await helper.lease();
    helper.connect(EDITOR_REQUEST);
    await settled();
    held.release();
    await helper.advance(4900);
    const before = [helper.scripts.length, helper.listener.closed];
    await helper.advance(300);
    const ended = await helper.ended;
    const expected = serverStopRequest(
      SERVER_PROCESS_ID,
      SERVER_NODE,
      START_TIME,
      new AbortController().signal,
    );
    deepStrictEqual(
      [
        before,
        helper.scripts.length,
        helper.scripts[0]?.script,
        helper.scripts[0]?.environment,
        ended,
        helper.listener.closed,
        helper.runner.relays[0]?.killed,
        helper.lines.includes('the server stop ended: stopped'),
      ],
      [
        [0, false],
        1,
        expected.script,
        expected.environment,
        'policy',
        true,
        true,
        true,
      ],
    );
  });

  it('con6-start-time: the helper reads the server’s start time once, when it starts, by the process id alone, and its stop checks that start time', async () => {
    const helper = new Helper();
    const held = await helper.lease();
    held.release();
    await helper.advance(5200);
    await helper.ended;
    deepStrictEqual(
      [
        helper.startTimeReads.map(read => read.environment),
        helper.scripts[0]?.environment.REMOTE_OSS_SERVER_START,
      ],
      [[{REMOTE_OSS_SERVER_PID: String(SERVER_PROCESS_ID)}], START_TIME],
    );
  });

  it('con6-start-time: a start time that can’t be read is logged, and the stop is given none, so it signals no process', async () => {
    const helper = new Helper(null);
    const held = await helper.lease();
    held.release();
    await helper.advance(5200);
    await helper.ended;
    deepStrictEqual(
      [
        helper.scripts[0]?.environment.REMOTE_OSS_SERVER_START,
        helper.lines.includes(
          'the start time of the server could not be read: its stop signals nothing',
        ),
      ],
      ['', true],
    );
  });

  it('con6-probe: a probe dials one relay to the server with the fixed text, answers live once it writes its marker, ends it and writes nothing to it', async () => {
    const {helper, held, answer} = await probing();
    helper.runner.relays[0]?.error(RELAY_READY_MARKER);
    const reply = await answer;
    deepStrictEqual(
      [
        reply,
        helper.runner.requests.map(each => each.programArguments),
        helper.runner.relays.map(relay => [relay.killed, relay.written.length]),
        helper.lines.includes('a probe relay reached the server'),
      ],
      [
        {kind: 'reply', body: {live: true}},
        [['-e', RELAY_TEXT, String(SERVER_PORT)]],
        [[true, 0]],
        true,
      ],
    );
    held.release();
  });

  it('con6-probe: a probe relay with no marker within 10 s, and not before, answers not live and is ended', async () => {
    const helper = new Helper();
    const held = await helper.lease();
    let settledReply: unknown;
    const answer = held.request({kind: 'probe'}, 20_000).then(reply => {
      settledReply = reply;
      return reply;
    });
    await helper.advance(9900);
    const before = settledReply;
    await helper.advance(300);
    deepStrictEqual(
      [
        before,
        await answer,
        helper.runner.relays[0]?.killed,
        helper.lines.includes('a probe relay did not reach the server'),
      ],
      [undefined, {kind: 'reply', body: {live: false}}, true, true],
    );
    held.release();
  });

  it('con6-probe: a probe relay that ends before its marker, as one does when the server is gone, answers not live at once', async () => {
    const {helper, held, answer} = await probing();
    helper.runner.relays[0]?.exit(1);
    deepStrictEqual(await answer, {kind: 'reply', body: {live: false}});
    held.release();
  });

  it('con6-probe: a probe relay that cannot start answers not live and is logged', async () => {
    const helper = new Helper();
    helper.runner.failure = {
      kind: 'failed',
      failure: {kind: 'spawnFailed', detail: 'no wsl.exe'},
    };
    const held = await helper.lease();
    deepStrictEqual(
      [
        await held.request({kind: 'probe'}, 20_000),
        helper.lines.includes('a probe relay could not start: spawnFailed'),
      ],
      [{kind: 'reply', body: {live: false}}, true],
    );
    held.release();
  });

  it('con5-end: a window that comes within the five seconds keeps the helper and the server', async () => {
    const helper = new Helper();
    const first = await helper.lease();
    first.release();
    await helper.advance(4000);
    const second = await helper.lease();
    await helper.advance(6000);
    deepStrictEqual(
      [helper.scripts.length, helper.listener.closed],
      [0, false],
    );
    second.release();
  });

  it('con5-end: a stop that fails or that ends in another status is logged, and the helper still ends', async () => {
    const helper = new Helper();
    helper.scriptOutcome = {
      kind: 'failed',
      failure: {kind: 'channelClosed', detail: 'wsl.exe went'},
    } as unknown as ScriptOutcome;
    const held = await helper.lease();
    held.release();
    await helper.advance(5200);
    deepStrictEqual(
      [
        await helper.ended,
        helper.lines.some(line => line.startsWith('the server stop failed')),
      ],
      ['policy', true],
    );
  });

  it('con5-options: the start values are the distro, the server’s port, node and process id and the commit, and missing ones are refused', () => {
    deepStrictEqual(
      [
        helperParameters().options,
        {distro: DISTRO},
        {...helperParameters().options, serverPort: 'x'},
        {...helperParameters().options, serverProcessId: 'x'},
        {...helperParameters().options, commit: 1},
        {...helperParameters().options, serverNode: false},
      ].map(options => {
        try {
          return proxyHelperOptions(options);
        } catch (caught) {
          return (caught as Error).message;
        }
      }),
      [
        {
          distro: DISTRO,
          serverPort: SERVER_PORT,
          serverNode: SERVER_NODE,
          serverProcessId: SERVER_PROCESS_ID,
          commit: COMMIT,
        },
        ...Array.from(
          {length: 5},
          () => 'the proxy helper was started without its values',
        ),
      ],
    );
  });
});

describe('D5h the proxy helper fails to listen', () => {
  it('con5-listen: runProxyHelper rejects with the listen error and serves no lease', async () => {
    const listener = new FakeListenPort();
    listener.failure = new Error('EADDRINUSE');
    const endpoints = new FakeEndpointPort();
    const clock = new FakeClock();
    const failure = await runProxyHelper({
      parameters: helperParameters(),
      endpoints,
      files: new MemoryFilePort(),
      clock: () => clock.now(),
      scheduler: clock.scheduler(),
      helloLimitMilliseconds: 500,
      listener,
      runner: new FakeRunner(),
      channel: {runScript: () => Promise.reject(new Error('unused'))},
      logLine: () => undefined,
    }).then(
      () => 'ended',
      (caught: unknown) => (caught as Error).message,
    );
    deepStrictEqual(
      [failure, endpoints.isListening('endpoint-1')],
      ['EADDRINUSE', false],
    );
  });
});
