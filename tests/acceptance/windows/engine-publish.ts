/**
 * @fileoverview Where a second engine's daemon is published: on the WSL distro's own address on a Windows runner, whose
 * engine runs in the distro, and on the loopback address elsewhere. Never on every interface, since a daemon without
 * TLS answers anyone who reaches its port.
 */

/** The address a second engine's daemon is published on and reached at, and the `docker run -p` value that binds it. */
export interface EnginePublication {
  /** The address the daemon's port is bound to, which the client dials. */
  address: string;
  /** The `-p` value: the address, the fixed host port when one is asked for, and the daemon's own port. */
  publish: string;
}

/** The publication of a daemon listening on `port`, on `hostPort` when it is given, for the runner's `distro` if any. */
export function enginePublication(
  distro: string | undefined,
  hostPort: number | undefined,
  port: string,
): EnginePublication {
  const address = distro ?? '127.0.0.1';
  const fixedPort = hostPort === undefined ? '' : String(hostPort);
  return {address, publish: `${address}:${fixedPort}:${port}`};
}
