import {deepStrictEqual} from 'node:assert';
import {createServer} from 'node:net';
import {
  distinctPorts,
  PORT_PROBES,
  probedPort,
} from '../tests/acceptance/containers-ports/free-ports.ts';

/** A probe that gives `ports` in turn, then the last one for ever, and counts its calls. */
function scriptedProbe(ports: readonly number[]): {
  probe: () => Promise<number>;
  calls: () => number;
} {
  let count = 0;
  return {
    probe: () => {
      count += 1;
      return Promise.resolve(ports[Math.min(count, ports.length) - 1] ?? 0);
    },
    calls: () => count,
  };
}

/** Whether `port` can be listened on at the loopback address now. */
function bindable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const holder = createServer();
    holder.once('error', () => {
      resolve(false);
    });
    holder.listen(port, '127.0.0.1', () => {
      holder.close(() => {
        resolve(true);
      });
    });
  });
}

describe('free ports for the acceptance rows (card #4484)', () => {
  it('card #4484: a port the system hands out again is skipped, so a row that takes several ports gets distinct ones', async () => {
    const {probe, calls} = scriptedProbe([43467, 43467, 46155]);
    const freePort = distinctPorts(probe);
    deepStrictEqual(
      [await freePort(), await freePort(), calls()],
      [43467, 46155, 3],
    );
  });

  it('card #4484: a port given in an earlier step of the run is skipped too, whatever came between', async () => {
    const {probe} = scriptedProbe([40001, 40002, 40001, 40003]);
    const freePort = distinctPorts(probe);
    deepStrictEqual(
      [await freePort(), await freePort(), await freePort()],
      [40001, 40002, 40003],
    );
  });

  it('card #4484: probes that give only ports already given fail after the bound, with the count in the message', async () => {
    const {probe, calls} = scriptedProbe([41000]);
    const freePort = distinctPorts(probe);
    await freePort();
    const failure = await freePort().then(
      () => 'given',
      (error: unknown) => (error instanceof Error ? error.message : 'thrown'),
    );
    deepStrictEqual(
      [failure, calls()],
      [
        `every one of ${String(PORT_PROBES)} probes gave a port this run was already given`,
        1 + PORT_PROBES,
      ],
    );
  });

  it('card #4484: each source of ports keeps its own record', async () => {
    const first = distinctPorts(scriptedProbe([42000]).probe);
    const second = distinctPorts(scriptedProbe([42000]).probe);
    deepStrictEqual([await first(), await second()], [42000, 42000]);
  });

  it('card #4484: the system probe gives a port that can be listened on at once', async () => {
    const port = await probedPort();
    deepStrictEqual(
      [port > 0 && port < 65536, await bindable(port)],
      [true, true],
    );
  });
});
