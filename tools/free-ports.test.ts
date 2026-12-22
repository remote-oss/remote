import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  distinctPorts,
  ephemeralRangeOf,
  freePort,
  PORT_FLOOR,
  PORT_PROBES,
  probedPortBelow,
  readLinuxRange,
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

/** The range off Linux: that of the Linux engine in a VM, which starts at 32768. */
const ENGINE_RANGE = {lowest: 32768, highest: 65535};

/** The range this machine hands to outgoing connections, read as `freePort` reads it. */
function machineRange(): {lowest: number; highest: number} {
  return ephemeralRangeOf(process.platform, readLinuxRange);
}

/**
 * A listener on every address at a port the system gives, which a `docker run` could not publish; the range that ends
 * one above that port, and the draw that makes `probedPortBelow` pick the port first.
 */
function held(): Promise<{
  server: Server;
  port: number;
  range: {lowest: number; highest: number};
  draw: number;
}> {
  return new Promise(resolve => {
    const server = createServer();
    server.listen(0, '0.0.0.0', () => {
      const address = server.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;
      const range = {lowest: port + 1, highest: 65535};
      resolve({
        server,
        port,
        range,
        draw: (port - PORT_FLOOR + 0.5) / (range.lowest - PORT_FLOOR),
      });
    });
  });
}

/** Closes `server` and waits for it. */
function closed(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => {
      resolve();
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

  it('card #4484: the system probe gives a port below the range that can be listened on at once', async () => {
    const range = machineRange();
    const port = await probedPortBelow(range);
    deepStrictEqual(
      [port >= PORT_FLOOR && port < range.lowest, await bindable(port)],
      [true, true],
    );
  });
});

describe('free ports below the ephemeral range (card #4795)', () => {
  it('card #4795: on Linux the range is the two numbers the kernel file holds', () => {
    deepStrictEqual(
      ephemeralRangeOf('linux', () => '32768\t60999\n'),
      {lowest: 32768, highest: 60999},
    );
  });

  it('card #4795: text that is not two numbers, or none, gives the range of a Linux engine in a VM', () => {
    deepStrictEqual(
      [
        ephemeralRangeOf('linux', () => 'not a range'),
        ephemeralRangeOf('linux', () => undefined),
      ],
      [ENGINE_RANGE, ENGINE_RANGE],
    );
  });

  it('card #4795: macOS and Windows give the range of a Linux engine in a VM without reading the kernel file', () => {
    let reads = 0;
    function read(): string {
      reads += 1;
      return '1024\t2048';
    }
    deepStrictEqual(
      [
        ephemeralRangeOf('darwin', read),
        ephemeralRangeOf('win32', read),
        reads,
      ],
      [ENGINE_RANGE, ENGINE_RANGE, 0],
    );
  });

  it('card #4795: the range file reads as its text, and as none when it is missing', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'free-ports-'));
    try {
      const file = path.join(folder, 'range');
      writeFileSync(file, '40000\t50000\n');
      deepStrictEqual(
        [readLinuxRange(file), readLinuxRange(path.join(folder, 'missing'))],
        ['40000\t50000\n', undefined],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('card #4795: a port a listener holds on every address is replaced by another one below the range', async () => {
    const {server, port, range, draw} = await held();
    try {
      const draws = [draw, 0.25];
      const found = await probedPortBelow(range, () => draws.shift() ?? 0.5);
      deepStrictEqual(
        [
          found !== port,
          found >= PORT_FLOOR && found < range.lowest,
          await bindable(found),
        ],
        [true, true, true],
      );
    } finally {
      await closed(server);
    }
  });

  it('card #4795: candidates that are all held end after the bound, with the range in the message', async () => {
    const {server, range, draw} = await held();
    try {
      const failure = await probedPortBelow(range, () => draw).then(
        () => 'given',
        (error: unknown) => (error instanceof Error ? error.message : 'thrown'),
      );
      deepStrictEqual(
        failure,
        `no free port below ${String(range.lowest)} after ${String(PORT_PROBES)} probes`,
      );
    } finally {
      await closed(server);
    }
  });

  it('card #4795: fifty ports from freePort are distinct and all below the range of the engine that publishes them', async () => {
    const ports: number[] = [];
    for (let count = 0; count < 50; count += 1) {
      ports.push(await freePort());
    }
    const lowest =
      process.platform === 'linux'
        ? machineRange().lowest
        : ENGINE_RANGE.lowest;
    deepStrictEqual(
      [
        new Set(ports).size,
        ports.every(port => port >= PORT_FLOOR && port < lowest),
      ],
      [50, true],
    );
  });

  it('card #4795: a range that starts at the floor leaves no port and says so', async () => {
    const failure = await probedPortBelow({
      lowest: PORT_FLOOR,
      highest: 60999,
    }).then(
      () => 'given',
      (error: unknown) => (error instanceof Error ? error.message : 'thrown'),
    );
    deepStrictEqual(
      failure,
      `the ephemeral range starts at ${String(PORT_FLOOR)}: no port below it from ${String(PORT_FLOOR)}`,
    );
  });
});
