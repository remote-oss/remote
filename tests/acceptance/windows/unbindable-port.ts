/**
 * @fileoverview A loopback port that nobody listens on and that the user of the run cannot bind, for the rows of a
 * preferred range whose only port is such a one (F-2104 AC-19, AC-35): a connect to it is refused, so the extension
 * takes it for free, and the forward ssh binds there fails. On Linux that is port 80, which only a privileged user
 * binds. A Windows client runs as an administrator, and its port 80 is held by the system, so there it is a port the
 * system gave free, put in an excluded port range for the time of the row: a bind there fails with EACCES and a
 * connect is refused, as in the ranges Windows reserves (connect-ports.ts).
 */

import {execFile} from 'node:child_process';
import {createServer, type AddressInfo} from 'node:net';
import {promisify} from 'node:util';

/** The port, and how to give it back once the row is done with it. */
export interface UnbindablePort {
  readonly port: number;
  readonly release: () => Promise<void>;
}

/** What `unbindablePort` takes from the machine, so that a test can give others. */
export interface PortMachine {
  readonly platform: string;
  /** A port of the loopback that the system gives free, released again. */
  freePort(): Promise<number>;
  /** Runs `program` with `parameters`; it fails when the program does. */
  run(program: string, parameters: readonly string[]): Promise<void>;
}

/** The port that only a privileged user binds. */
const PRIVILEGED_PORT = 80;

const execFileAsync = promisify(execFile);

const MACHINE: PortMachine = {
  platform: process.platform,
  freePort: () =>
    new Promise((resolve, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const {port} = server.address() as AddressInfo;
        server.close(() => {
          resolve(port);
        });
      });
    }),
  run: async (program, parameters) => {
    await execFileAsync(program, [...parameters]);
  },
};

/** The `netsh` parameters that `verb` (add or delete) the excluded range of the one TCP port `port`, until a reboot. */
export function exclusionParameters(
  verb: 'add' | 'delete',
  port: number,
): string[] {
  return [
    'interface',
    'ipv4',
    verb,
    'excludedportrange',
    'protocol=tcp',
    `startport=${String(port)}`,
    'numberofports=1',
    'store=active',
  ];
}

/** A port that nobody listens on and that the user cannot bind, on the platform of `machine`. */
export async function unbindablePort(
  machine: PortMachine = MACHINE,
): Promise<UnbindablePort> {
  if (machine.platform !== 'win32') {
    return {port: PRIVILEGED_PORT, release: () => Promise.resolve()};
  }
  const port = await machine.freePort();
  await machine.run('netsh', exclusionParameters('add', port));
  return {
    port,
    release: () => machine.run('netsh', exclusionParameters('delete', port)),
  };
}
