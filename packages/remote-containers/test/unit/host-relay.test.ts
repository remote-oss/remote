import {deepStrictEqual} from 'node:assert';
import {TUNNEL_WAIT_LIMITS, type Dialer, type PortProber} from 'lib-forwarding';
import {FakeLocalPort} from 'lib-forwarding/testing/fake-network';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {openHostRelay} from '../../src/connect/host-relay.ts';
import {fakeEngine, type SpawnPlan} from './fake-engine.ts';

/** A prober that finds every port free except those named. */
function proberBusy(...busy: number[]): PortProber {
  return {
    probe: port => Promise.resolve(busy.includes(port) ? 'open' : 'refused'),
  };
}

/** The relay over fakes: the port it asks for is 41000. */
function relayOver(
  options: {
    prober?: PortProber;
    local?: FakeLocalPort;
    plans?: SpawnPlan[];
    dialer?: Dialer;
  } = {},
) {
  const engine = fakeEngine(...(options.plans ?? []));
  const local = options.local ?? new FakeLocalPort();
  const clock = new FakeClock();
  const sink = new MemorySink();
  const closes: string[] = [];
  const opens: number[] = [];
  const opening = openHostRelay(
    {
      local,
      prober: options.prober ?? proberBusy(),
      scheduler: clock.scheduler(),
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    {
      engine,
      containerId: 'c1',
      remoteUser: 'node',
      nodePath: '/vscode/node',
      relayPath: '/home/node/relay.js',
      containerPort: 41000,
      ...(options.dialer === undefined ? {} : {dialer: options.dialer}),
      onConnectionClosed: () => {
        closes.push('closed');
      },
      onConnectionOpened: ordinal => {
        opens.push(ordinal);
      },
    },
  );
  return {engine, local, clock, sink, closes, opens, opening};
}

/** A loopback whose first listens fail with EADDRINUSE, as when another process takes the port after the search. */
class TakenLocalPort extends FakeLocalPort {
  readonly attempted: number[] = [];

  private readonly failingListens: number;

  constructor(failingListens: number) {
    super();
    this.failingListens = failingListens;
  }

  override listen(
    ...parameters: Parameters<FakeLocalPort['listen']>
  ): ReturnType<FakeLocalPort['listen']> {
    this.attempted.push(parameters[0]);
    if (this.attempted.length <= this.failingListens) {
      return Promise.reject(
        Object.assign(new Error('address already in use'), {
          code: 'EADDRINUSE',
        }),
      );
    }
    return super.listen(...parameters);
  }
}

function tick(): Promise<unknown> {
  return new Promise(resolve => setImmediate(resolve));
}

describe('the host relay (card containers-08)', () => {
  it('F-0502 BR-3: the container port is the host port when the host has it free', async () => {
    const seen = relayOver();
    const relay = await seen.opening;
    deepStrictEqual(
      [relay.kind === 'open' && relay.hostPort, seen.local.listened],
      [41000, [41000]],
    );
  });

  it('F-0604 BR-12: a dialer the request carries opens the connections instead of the Docker exec one, which starts no process', async () => {
    const dialled: unknown[] = [];
    const seen = relayOver({
      dialer: {
        dial: target => {
          dialled.push(target);
          return Promise.reject(new Error('refused'));
        },
      },
    });
    await tick();
    seen.clock.advance(TUNNEL_WAIT_LIMITS.readyMilliseconds);
    await seen.opening;
    deepStrictEqual(
      [dialled.length > 0, seen.engine.processes.length],
      [true, 0],
    );
  });

  it('F-0502 BR-3: the log names the host port and the container port', async () => {
    const seen = relayOver();
    await seen.opening;
    deepStrictEqual(
      seen.sink.lines.map(line => line.message),
      ['forwarding local port 41000 to container port 41000'],
    );
  });

  it('F-0502 BR-3, AC-42: a host that has the port busy gets another free port, and the log names both', async () => {
    const seen = relayOver({prober: proberBusy(41000)});
    const relay = await seen.opening;
    const hostPort = relay.kind === 'open' ? relay.hostPort : 0;
    deepStrictEqual(
      [
        hostPort !== 41000,
        seen.local.listened,
        seen.sink.lines.map(line => line.message),
      ],
      [
        true,
        [hostPort],
        [`forwarding local port ${String(hostPort)} to container port 41000`],
      ],
    );
  });

  it('F-0502 BR-3: a host with no free port at all fails as relayFailed', async () => {
    const seen = relayOver({
      prober: {probe: () => Promise.resolve('open')},
    });
    const relay = await seen.opening;
    deepStrictEqual(
      [relay.kind, relay.kind === 'failed' && relay.failure.kind],
      ['failed', 'relayFailed'],
    );
  });

  it('F-0502 AC-25, #4324: a listen that fails after the search is tried again on another port, and the log names the port and the error', async () => {
    const local = new TakenLocalPort(1);
    const seen = relayOver({local});
    const relay = await seen.opening;
    deepStrictEqual(
      [
        relay.kind === 'open' && relay.hostPort !== 41000,
        local.attempted[0],
        local.attempted.length,
        seen.sink.lines.map(line => line.message).slice(0, 2),
      ],
      [
        true,
        41000,
        2,
        [
          'the relay did not open: listenFailed on host port 41000: address already in use (EADDRINUSE)',
          'trying another host port for the relay',
        ],
      ],
    );
  });

  it('F-0502 AC-25, #4324: a listen that keeps failing gives up after the retries, as relayFailed', async () => {
    const local = new TakenLocalPort(100);
    const seen = relayOver({local});
    const relay = await seen.opening;
    deepStrictEqual(
      [
        relay.kind === 'failed' && relay.failure.kind,
        local.attempted.length,
        new Set(local.attempted).size,
      ],
      ['relayFailed', 6, 6],
    );
  });

  it('F-0502 BR-3: a listener that cannot be opened fails as relayFailed', async () => {
    const seen = relayOver({local: new FakeLocalPort('fail')});
    const relay = await seen.opening;
    deepStrictEqual(
      [relay.kind, relay.kind === 'failed' && relay.failure.kind],
      ['failed', 'relayFailed'],
    );
  });

  it('F-0502 BR-3: a tunnel that never reaches the container fails as relayFailed, and the port is closed again', async () => {
    const seen = relayOver({
      plans: Array.from({length: 40}, () => ({failure: 'no docker'})),
    });
    await tick();
    seen.clock.advance(TUNNEL_WAIT_LIMITS.readyMilliseconds);
    const relay = await seen.opening;
    deepStrictEqual(
      [relay.kind === 'failed' && relay.failure.kind, seen.local.closedPorts],
      ['relayFailed', [41000]],
    );
  });

  it('F-0502 BR-8: the readiness probe does not count as a relayed connection ending', async () => {
    const seen = relayOver();
    await seen.opening;
    await tick();
    await tick();
    deepStrictEqual(seen.closes, []);
  });

  it('F-0502 BR-8: a relayed connection that ends is told once the relay is open', async () => {
    const seen = relayOver({plans: [() => undefined, () => undefined]});
    await seen.opening;
    seen.local.accept(41000);
    await tick();
    seen.engine.processes.at(-1)?.exit(0);
    await tick();
    deepStrictEqual(seen.closes, ['closed']);
  });

  it('F-1004 AC-17: each connection through the open relay is numbered from 1 as it reaches the container, and the readiness probe is not one', async () => {
    const seen = relayOver({
      plans: [() => undefined, () => undefined, () => undefined],
    });
    await seen.opening;
    await tick();
    const probed = [...seen.opens];
    seen.local.accept(41000);
    await tick();
    seen.local.accept(41000);
    await tick();
    deepStrictEqual([probed, seen.opens], [[], [1, 2]]);
  });

  it('F-0502 7.E15: a listener that fails by itself is told to the one who asked', async () => {
    const seen = relayOver();
    const relay = await seen.opening;
    const told: string[] = [];
    if (relay.kind === 'open') {
      relay.onClosed(() => {
        told.push('closed');
      });
    }
    seen.local.fail(41000, 'gone');
    deepStrictEqual(told, ['closed']);
  });

  it('contracts §2: closing the relay closes the listener', async () => {
    const seen = relayOver();
    const relay = await seen.opening;
    if (relay.kind === 'open') {
      relay.close();
    }
    deepStrictEqual(seen.local.closedPorts, [41000]);
  });
});
