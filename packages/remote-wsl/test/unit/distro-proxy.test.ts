import {deepStrictEqual} from 'node:assert';
import {
  acquire,
  type ClientEnvironment,
  type HelperLease,
  helperParameters,
  serve,
  type SpawnSpecification,
} from 'lib-helper';
import {clientEnvironment} from 'lib-helper/testing/client-environment';
import {drive} from 'lib-helper/testing/drive';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {FakeEndpointPort} from 'lib-helper/testing/fake-endpoint';
import {MemoryFilePort} from 'lib-helper/testing/memory-file-port';
import {
  distroProxyOf,
  ENDPOINT_PREFIX,
  PROXY_END_POLICY,
  PROXY_NAMESPACE,
  proxyHelperKey,
  type ProxyOutcome,
  type ProxyRequest,
  VERSION_LIMIT_MILLISECONDS,
} from '../../src/proxy/distro-proxy.ts';
import {runProxyHelper} from '../../src/proxy/proxy-helper.ts';
import {SERVER_START_TIME_SCRIPT} from '../../src/proxy/server-stop.ts';
import {
  COMMIT,
  DISTRO,
  FakeListenPort,
  FakeRunner,
  SERVER_NODE,
  SERVER_PORT,
  SERVER_PROCESS_ID,
  TOKEN,
} from './proxy-fixture.ts';

const FIRST_PORT = 50000;

/** The helpers of a row: each is the real helper over fakes, started by the client's spawn. */
class World {
  readonly clock = new FakeClock();
  readonly endpoints = new FakeEndpointPort();
  readonly files = new MemoryFilePort();
  readonly spawned: SpawnSpecification[] = [];
  readonly listeners: FakeListenPort[] = [];
  readonly scripts: string[] = [];
  readonly lines: string[] = [];
  readonly versions: Array<{port: number; limit: number}> = [];
  spawnFails = false;
  helperServes = true;
  /** The relays of every helper: they reach the server unless a row says its server is gone. */
  readonly runner = new FakeRunner();
  /** The version a fetch answers instead of the helper's own, when a row names one. */
  versionOverride: string | undefined | null = null;
  readonly environment: ClientEnvironment;

  constructor() {
    this.environment = clientEnvironment(
      {
        files: this.files,
        endpoints: this.endpoints,
        spawn: specification => {
          this.spawned.push(specification);
          if (this.spawnFails) {
            return Promise.reject(new Error('spawn failed'));
          }
          if (this.helperServes) {
            this.serve(specification);
          }
          return Promise.resolve();
        },
      },
      this.clock,
    );
    this.runner.readyOnListen = true;
  }

  private serve(specification: SpawnSpecification): void {
    const parameters = helperParameters(specification.environment);
    if (this.refusesRequests) {
      void serve({
        ...parameters,
        files: this.files,
        handler: {
          onRequest: () =>
            this.refusesRequests === 'empty'
              ? Promise.resolve({})
              : Promise.reject(new Error('going away')),
          runAction: () => Promise.resolve(),
        },
        port: this.endpoints,
        clock: () => this.clock.now(),
        scheduler: this.clock.scheduler(),
        helloLimitMilliseconds: 500,
        logLine: () => undefined,
      });
      return;
    }
    const listener = new FakeListenPort(FIRST_PORT + this.listeners.length);
    this.listeners.push(listener);
    void runProxyHelper({
      parameters,
      endpoints: this.endpoints,
      files: this.files,
      clock: () => this.clock.now(),
      scheduler: this.clock.scheduler(),
      helloLimitMilliseconds: 500,
      listener,
      runner: this.runner,
      channel: {
        runScript: (request, onLine) => {
          if (request.script === SERVER_START_TIME_SCRIPT) {
            onLine('7700');
            return Promise.resolve({kind: 'exited' as const, status: 0});
          }
          this.scripts.push(request.environment.REMOTE_OSS_SERVER_PID ?? '');
          return Promise.resolve({kind: 'exited' as const, status: 0});
        },
      },
      logLine: line => {
        this.lines.push(line);
      },
    });
  }

  /** The helper that listens on `port` answers `GET /version` as the real one does. */
  fetchVersion(port: number, limit: number): Promise<string | undefined> {
    this.versions.push({port, limit});
    if (this.versionOverride !== null) {
      return Promise.resolve(this.versionOverride);
    }
    const socket = this.listeners
      .find(listener => listener.port === port)
      ?.connect();
    if (socket === undefined) {
      return Promise.resolve(undefined);
    }
    socket.receive('GET /version HTTP/1.1\r\n\r\n');
    const answer = new TextDecoder().decode(socket.written[0]);
    return Promise.resolve(answer.split('\r\n\r\n')[1]);
  }

  readonly logged: string[] = [];
  /** Whether a helper this world serves rejects every request, as one that is going away does. */
  refusesRequests: false | 'reject' | 'empty' = false;

  /** A helper that was started without a token, and the lease of the window that started it. */
  async untokened(): Promise<HelperLease> {
    const acquired = await this.run(
      acquire(this.environment, {
        folder: '/registry',
        namespace: PROXY_NAMESPACE,
        helperKey: proxyHelperKey('fixture', DISTRO),
        script: '/extension/dist/proxy-helper.js',
        endpointPrefix: ENDPOINT_PREFIX,
        policy: PROXY_END_POLICY,
        prepare: () =>
          Promise.resolve({
            kind: 'ready' as const,
            options: {
              distro: DISTRO,
              serverPort: SERVER_PORT,
              serverNode: SERVER_NODE,
              serverProcessId: SERVER_PROCESS_ID,
              commit: COMMIT,
            },
            payload: {},
          }),
        cancellation: new AbortController().signal,
      }),
    );
    if (acquired.kind !== 'acquired') {
      throw new Error('no helper');
    }
    return acquired.lease;
  }

  proxy(): ReturnType<typeof distroProxyOf> {
    return distroProxyOf({
      environment: this.environment,
      folder: '/registry',
      script: '/extension/dist/proxy-helper.js',
      fetchVersion: (port, limit) => this.fetchVersion(port, limit),
      logLine: line => {
        this.logged.push(line);
      },
    });
  }

  run<Value>(work: Promise<Value>): Promise<Value> {
    return drive(work, this.clock);
  }
}

function request(overrides: Partial<ProxyRequest> = {}): ProxyRequest {
  return {
    distro: DISTRO,
    product: 'fixture',
    serverPort: SERVER_PORT,
    connectionToken: TOKEN,
    serverProcessId: SERVER_PROCESS_ID,
    serverNode: SERVER_NODE,
    commit: COMMIT,
    cancellation: new AbortController().signal,
    ...overrides,
  };
}

function ready(outcome: ProxyOutcome): Extract<ProxyOutcome, {kind: 'ready'}> {
  if (outcome.kind !== 'ready') {
    throw new Error(`not ready: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}

describe('D5 ownOrJoin and rejoin (brief-wsl-connect §4)', () => {
  it('con5-own: the first window starts the helper with the server’s facts, gets the helper’s port and its own token, and the token is in no start value, environment line or record', async () => {
    const world = new World();
    const outcome = ready(await world.run(world.proxy().ownOrJoin(request())));
    const parameters = helperParameters(world.spawned[0]?.environment ?? {});
    deepStrictEqual(
      [
        world.spawned.length,
        outcome.port,
        outcome.connectionToken,
        parameters.options,
        parameters.payload,
        JSON.stringify([
          world.spawned,
          [...world.files.files.values()],
          world.lines,
          world.logged,
        ]).includes(TOKEN),
      ],
      [
        1,
        FIRST_PORT,
        TOKEN,
        {
          distro: DISTRO,
          serverPort: SERVER_PORT,
          serverNode: SERVER_NODE,
          serverProcessId: SERVER_PROCESS_ID,
          commit: COMMIT,
        },
        {distro: DISTRO, product: 'fixture', commit: COMMIT},
        false,
      ],
    );
  });

  it('con5-join: a second window of the same server joins the same helper with no start, on the same port, with the helper’s token', async () => {
    const world = new World();
    const proxy = world.proxy();
    const first = ready(await world.run(proxy.ownOrJoin(request())));
    const second = ready(await world.run(proxy.ownOrJoin(request())));
    deepStrictEqual(
      [world.spawned.length, second.port, second.connectionToken, first.port],
      [1, FIRST_PORT, TOKEN, FIRST_PORT],
    );
  });

  it('con5-join: the join asks /version of the helper’s port and gives it one second', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    deepStrictEqual(
      [world.versions, VERSION_LIMIT_MILLISECONDS],
      [[{port: FIRST_PORT, limit: 1000}], 1000],
    );
  });

  it('con5-takeover: a helper whose /version answers another commit is stopped and replaced by one started for this commit, and the replacement is logged', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request({commit: 'old-commit'}))));
    const second = ready(await world.run(proxy.ownOrJoin(request())));
    deepStrictEqual(
      [
        world.spawned.length,
        second.port,
        world.logged.length,
        [...world.files.files.keys()].length,
        world.files.calls.filter(call => call.operation === 'remove').length >
          0,
      ],
      [2, FIRST_PORT + 1, 1, 1, true],
    );
  });

  it('con6-other-server: a helper that relays to another server port, as one a distro restart left behind, is stopped and replaced, and the replacement is logged', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    const second = ready(
      await world.run(proxy.ownOrJoin(request({serverPort: SERVER_PORT + 1}))),
    );
    deepStrictEqual(
      [world.spawned.length, second.port, world.logged],
      [
        2,
        FIRST_PORT + 1,
        ['the proxy of this distro relays to another server: it is replaced'],
      ],
    );
  });

  it('con6-other-server: a helper of the same server port but another server process is replaced the same way', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    const second = ready(
      await world.run(
        proxy.ownOrJoin(request({serverProcessId: SERVER_PROCESS_ID + 1})),
      ),
    );
    deepStrictEqual([world.spawned.length, second.port], [2, FIRST_PORT + 1]);
  });

  it('con6-other-server: a helper of the same server port and process but another token is replaced the same way, and neither token is logged', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(
      await world.run(proxy.ownOrJoin(request({connectionToken: 'old-token'}))),
    );
    const second = ready(await world.run(proxy.ownOrJoin(request())));
    deepStrictEqual(
      [
        world.spawned.length,
        second.port,
        second.connectionToken,
        world.logged,
        [...world.logged, ...world.lines].some(
          line => line.includes(TOKEN) || line.includes('old-token'),
        ),
      ],
      [
        2,
        FIRST_PORT + 1,
        TOKEN,
        ['the proxy of this distro relays to another server: it is replaced'],
        false,
      ],
    );
  });

  it('con5-takeover: a helper that does not answer /version is replaced the same way', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    world.versionOverride = undefined;
    const outcome = await world.run(proxy.ownOrJoin(request()));
    deepStrictEqual([outcome.kind, world.spawned.length], ['proxyFailed', 2]);
  });

  it('con5-takeover: a replacement that does not answer either ends in proxyFailed, naming no secret', async () => {
    const world = new World();
    world.versionOverride = 'not-this-commit';
    const outcome = await world.run(world.proxy().ownOrJoin(request()));
    deepStrictEqual(
      [outcome, JSON.stringify(outcome).includes(TOKEN)],
      [
        {
          kind: 'proxyFailed',
          reason: 'the proxy helper does not answer this client',
        },
        false,
      ],
    );
  });

  it('con5-failed: a helper that cannot be started is proxyFailed with the reason, and one that never listens is proxyFailed after the start limit', async () => {
    const refusing = new World();
    refusing.spawnFails = true;
    const silent = new World();
    silent.helperServes = false;
    deepStrictEqual(
      [
        await refusing.run(refusing.proxy().ownOrJoin(request())),
        await silent.run(silent.proxy().ownOrJoin(request())),
      ],
      [
        {kind: 'proxyFailed', reason: 'the proxy helper: spawnFailed'},
        {kind: 'proxyFailed', reason: 'the proxy helper: endpointUnreachable'},
      ],
    );
  });

  it('con5-cancel: a cancelled connect is cancelled, with no helper started', async () => {
    const world = new World();
    const cancellation = new AbortController();
    cancellation.abort();
    deepStrictEqual(
      [
        await world.run(
          world.proxy().ownOrJoin(request({cancellation: cancellation.signal})),
        ),
        world.spawned.length,
      ],
      [{kind: 'cancelled'}, 0],
    );
  });

  it('con5-token-late: a window that joins a helper before its starter has given the token waits for the token and gets it', async () => {
    const world = new World();
    const starter = await world.untokened();
    world.clock.scheduler().setTimer(300, () => {
      void starter.request({kind: 'provision', token: TOKEN}, 1000);
    });
    const outcome = ready(await world.run(world.proxy().ownOrJoin(request())));
    deepStrictEqual(
      [outcome.connectionToken, world.spawned.length],
      [TOKEN, 1],
    );
  });

  it('con5-token-late: a helper that is never given its token is replaced, and the replacement is started with this window’s token', async () => {
    const world = new World();
    await world.untokened();
    const outcome = ready(await world.run(world.proxy().ownOrJoin(request())));
    deepStrictEqual(
      [outcome.connectionToken, world.spawned.length, world.logged.length],
      [TOKEN, 2, 1],
    );
  });

  it('con5-failed: a helper that does not take the token ends the start as proxyFailed', async () => {
    const world = new World();
    world.refusesRequests = 'reject';
    deepStrictEqual(await world.run(world.proxy().ownOrJoin(request())), {
      kind: 'proxyFailed',
      reason: 'the proxy helper did not take the token',
    });
  });

  it('con5-rejoin: a live helper of the commit is joined with no start and its token given', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    const outcome = await world.run(
      proxy.rejoin({
        distro: DISTRO,
        product: 'fixture',
        commit: COMMIT,
        cancellation: new AbortController().signal,
      }),
    );
    deepStrictEqual(
      [
        outcome.kind,
        'port' in outcome ? outcome.port : 0,
        'connectionToken' in outcome ? outcome.connectionToken : '',
        world.spawned.length,
      ],
      ['ready', FIRST_PORT, TOKEN, 1],
    );
  });

  it('con6-held-probe: a window’s lease probes the helper’s server through the helper: live while a relay reaches it, and not once none does', async () => {
    const world = new World();
    const proxy = world.proxy();
    const held = ready(await world.run(proxy.ownOrJoin(request())));
    const live = await world.run(held.reachesServer());
    world.runner.readyOnListen = false;
    const dead = await world.run(held.reachesServer());
    deepStrictEqual(
      [live, dead, world.runner.relays.map(relay => relay.killed)],
      [true, false, [true, true]],
    );
  });

  it('con6-rejoin: the rejoin dials one relay to the helper’s server and joins only once it is ready; the relay is ended and nothing is written to it', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    const outcome = await world.run(
      proxy.rejoin({
        distro: DISTRO,
        product: 'fixture',
        commit: COMMIT,
        cancellation: new AbortController().signal,
      }),
    );
    deepStrictEqual(
      [
        outcome.kind,
        world.runner.requests.map(each => each.programArguments.at(-1)),
        world.runner.relays.map(relay => [relay.killed, relay.written.length]),
        world.lines.includes('a probe relay reached the server'),
      ],
      ['ready', [String(SERVER_PORT)], [[true, 0]], true],
    );
  });

  it('con6-rejoin: a helper whose relay is not ready within 10 s, as one whose server a distro restart ended, gives none and is logged, and the next ownOrJoin replaces it', async () => {
    const world = new World();
    const proxy = world.proxy();
    ready(await world.run(proxy.ownOrJoin(request())));
    world.runner.readyOnListen = false;
    const before = world.clock.now();
    const outcome = await world.run(
      proxy.rejoin({
        distro: DISTRO,
        product: 'fixture',
        commit: COMMIT,
        cancellation: new AbortController().signal,
      }),
    );
    const waited = world.clock.now() - before;
    world.runner.readyOnListen = true;
    const replaced = ready(
      await world.run(
        proxy.ownOrJoin(request({serverProcessId: SERVER_PROCESS_ID + 1})),
      ),
    );
    deepStrictEqual(
      [
        outcome.kind,
        waited >= 10_000 && waited < 12_000,
        world.runner.relays[0]?.killed,
        world.logged,
        world.spawned.length,
        replaced.port,
      ],
      [
        'none',
        true,
        true,
        [
          'the proxy of this distro does not reach its server',
          'the proxy of this distro relays to another server: it is replaced',
        ],
        2,
        FIRST_PORT + 1,
      ],
    );
  });

  it('con5-rejoin: a helper of another commit gives none and is left alone, and so does no helper, and a stale record', async () => {
    const world = new World();
    const proxy = world.proxy();
    function rejoin(): ReturnType<typeof proxy.rejoin> {
      return proxy.rejoin({
        distro: DISTRO,
        product: 'fixture',
        commit: COMMIT,
        cancellation: new AbortController().signal,
      });
    }
    const none = await world.run(rejoin());
    ready(await world.run(proxy.ownOrJoin(request({commit: 'old-commit'}))));
    const wrong = await world.run(rejoin());
    const records = [...world.files.files.keys()];
    world.helperServes = false;
    const calls = world.files.calls.length;
    deepStrictEqual(
      [
        none,
        wrong,
        world.spawned.length,
        records.length,
        world.files.calls
          .slice(calls)
          .filter(call => call.operation === 'remove').length,
      ],
      [{kind: 'none'}, {kind: 'none'}, 1, 1, 0],
    );
  });

  it('con5-rejoin: a record whose helper is gone gives none and stays for the next ownOrJoin to replace', async () => {
    const world = new World();
    world.helperServes = false;
    const proxy = world.proxy();
    const started = proxy.ownOrJoin(request());
    await world.run(started);
    const record = [...world.files.files.keys()];
    world.clock.advance(60_000);
    const outcome = await world.run(
      proxy.rejoin({
        distro: DISTRO,
        product: 'fixture',
        commit: COMMIT,
        cancellation: new AbortController().signal,
      }),
    );
    deepStrictEqual(
      [outcome, [...world.files.files.keys()], record.length],
      [{kind: 'none'}, record, 1],
    );
  });

  it('con5-rejoin: a helper that rejects the info request, or answers it with no port, gives none', async () => {
    const outcomes = [];
    for (const mode of ['reject', 'empty'] as const) {
      const world = new World();
      world.refusesRequests = mode;
      const proxy = world.proxy();
      await world.run(proxy.ownOrJoin(request()));
      outcomes.push(
        await world.run(
          proxy.rejoin({
            distro: DISTRO,
            product: 'fixture',
            commit: COMMIT,
            cancellation: new AbortController().signal,
          }),
        ),
      );
    }
    deepStrictEqual(outcomes, [{kind: 'none'}, {kind: 'none'}]);
  });

  it('con5-release: a window that releases its lease lets the helper end five seconds later, and a second release changes nothing', async () => {
    const world = new World();
    const outcome = ready(await world.run(world.proxy().ownOrJoin(request())));
    outcome.release();
    outcome.release();
    await world.run(
      new Promise<void>(resolve => {
        world.clock.scheduler().setTimer(5200, resolve);
      }),
    );
    deepStrictEqual(world.scripts, [String(SERVER_PROCESS_ID)]);
  });
});
