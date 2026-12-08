/**
 * @fileoverview Free ports for the rows, never the same one twice in a run: the system may hand a released
 * port out again at once, and a row that takes several ports would then get two equal ones.
 */

import {readFileSync} from 'node:fs';
import {createServer} from 'node:net';

/** How many probes a port may take before every probe has given a port this run was already given. */
export const PORT_PROBES = 20;

/** The lowest port a row takes: below it, the well-known and registered ports that services keep. */
export const PORT_FLOOR = 20000;

/** The kernel's file of the ephemeral range on Linux. */
const LINUX_RANGE_FILE = '/proc/sys/net/ipv4/ip_local_port_range';

/** The range of ports the system hands to outgoing connections. */
export interface EphemeralRange {
  lowest: number;
  highest: number;
}

/**
 * The range off Linux, and where the Linux file is missing: on macOS and Windows a port is published by a Linux engine
 * in a VM (Docker Desktop's, or WSL's), whose default range starts at 32768. A port below it is outside that range and
 * outside the IANA dynamic range of the host (49152 and up) at once.
 */
const ENGINE_RANGE: EphemeralRange = {lowest: 32768, highest: 65535};

/** The text of the Linux range file, or none when it can't be read. */
export function readLinuxRange(
  file: string = LINUX_RANGE_FILE,
): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * The range the system hands to outgoing connections: on Linux the two numbers of `readRange()`, which reads the
 * kernel's file; anything else, or text that is not two numbers, gives the range of a Linux engine in a VM.
 */
export function ephemeralRangeOf(
  platform: string,
  readRange: () => string | undefined,
): EphemeralRange {
  if (platform !== 'linux') {
    return ENGINE_RANGE;
  }
  const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(readRange() ?? '');
  return match === null
    ? ENGINE_RANGE
    : {lowest: Number(match[1]), highest: Number(match[2])};
}

/** Whether `candidate` could be bound on every address, which is where Docker publishes; false when it is in use. */
function boundAndReleased(candidate: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        resolve(false);
      } else {
        reject(error);
      }
    });
    probe.listen(candidate, '0.0.0.0', () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
}

/**
 * A port below the ephemeral range `range` that nothing listens on, bound and released at once: the system never gives
 * a port below its range to an outgoing connection, so only a listener that names it can take it before `docker run`
 * publishes it. A candidate in use is replaced, up to `PORT_PROBES` tries.
 */
export async function probedPortBelow(
  range: EphemeralRange,
  random: () => number = Math.random,
): Promise<number> {
  const span = range.lowest - PORT_FLOOR;
  if (span < 1) {
    throw new Error(
      `the ephemeral range starts at ${String(range.lowest)}: no port below it from ${String(PORT_FLOOR)}`,
    );
  }
  for (let probes = 1; probes <= PORT_PROBES; probes += 1) {
    const candidate = PORT_FLOOR + Math.floor(random() * span);
    if (await boundAndReleased(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `no free port below ${String(range.lowest)} after ${String(PORT_PROBES)} probes`,
  );
}

/** Ports from `probe`, each one that the returned function has not given before. */
export function distinctPorts(
  probe: () => Promise<number>,
): () => Promise<number> {
  const given = new Set<number>();
  return async () => {
    for (let probes = 1; probes <= PORT_PROBES; probes += 1) {
      const port = await probe();
      if (!given.has(port)) {
        given.add(port);
        return port;
      }
    }
    throw new Error(
      `every one of ${String(PORT_PROBES)} probes gave a port this run was already given`,
    );
  };
}

/** A free port below the system's ephemeral range that this run has not been given before. */
export const freePort = distinctPorts(() =>
  probedPortBelow(ephemeralRangeOf(process.platform, readLinuxRange)),
);
