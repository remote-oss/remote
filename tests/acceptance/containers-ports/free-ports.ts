/**
 * @fileoverview Free loopback ports for the rows, never the same one twice in a run: the system may hand a released
 * port out again at once, and a row that takes several ports would then get two equal ones.
 */

import {createServer} from 'node:net';

/** How many probes a port may take before every probe has given a port this run was already given. */
export const PORT_PROBES = 20;

/** A port nothing on this machine listens on, from the range the system hands out: bound and released at once. */
export function probedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port =
        typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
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

/** A free loopback port this run has not been given before. */
export const freePort = distinctPorts(probedPort);
