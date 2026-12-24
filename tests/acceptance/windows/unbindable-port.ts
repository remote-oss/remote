/**
 * @fileoverview A loopback port that nobody listens on and that the user of the run cannot bind, for the rows of a
 * preferred range whose only port is such a one (F-2104 AC-19, AC-35): a connect to it is refused, so the extension
 * takes it for free, and the forward ssh binds there fails. On Linux that is port 80, which only a privileged user
 * binds. A Windows client runs as an administrator, and its port 80 is held by the system, so there it is a port the
 * system gave free, held for the time of the row by a socket bound with exclusive use, and never listening, on
 * 127.0.0.1 and on ::1. As measured on a Windows client (#5804: run 51530495287, job 159255601912), a connect to the
 * held port is refused on both loopbacks, a plain bind there fails with WSAEADDRINUSE and one with SO_REUSEADDR with
 * WSAEACCES, and ssh's own `-L` on either loopback ends with "Permission denied" and "Could not request local
 * forwarding". A port in an excluded port range is no such port: with its range added, a bind there succeeded on both
 * loopbacks (job 159241500865).
 */

import {spawn} from 'node:child_process';
import {createServer, type AddressInfo} from 'node:net';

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
  /** Holds `port` on both loopbacks until the returned function is called; it fails when the port cannot be held. */
  hold(port: number): Promise<() => Promise<void>>;
}

/** The port that only a privileged user binds. */
const PRIVILEGED_PORT = 80;

/** How long the holder has to say it holds the port, and to end once it is told to. */
const HOLDER_MILLISECONDS = 30_000;

/**
 * The Windows PowerShell script that holds the port of `HOLD_PORT`: a socket with exclusive use bound on each
 * loopback, not listening, until its standard input ends. Its first line says what it holds.
 */
export const HOLDER_SCRIPT = `$ErrorActionPreference = 'Stop'
$port = [int] $env:HOLD_PORT
$held = foreach ($address in [Net.IPAddress]::Loopback, [Net.IPAddress]::IPv6Loopback) {
  $socket = [Net.Sockets.Socket]::new($address.AddressFamily, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
  $socket.ExclusiveAddressUse = $true
  $socket.Bind([Net.IPEndPoint]::new($address, $port))
  $socket
}
[Console]::Out.WriteLine("held: $(($held | ForEach-Object { $_.LocalEndPoint }) -join ', ')")
[Console]::Out.Flush()
[void] [Console]::In.ReadLine()
`;

/** The program, parameters and environment that run the holder of `port`. */
export function holderInvocation(port: number): {
  program: string;
  parameters: string[];
  environment: Record<string, string>;
} {
  return {
    program: 'powershell.exe',
    parameters: [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(HOLDER_SCRIPT, 'utf16le').toString('base64'),
    ],
    environment: {HOLD_PORT: String(port)},
  };
}

/** Holds `port` with the holder, once it has said so; the function returned lets it go and waits for its end. */
async function holdWithHolder(port: number): Promise<() => Promise<void>> {
  const {program, parameters, environment} = holderInvocation(port);
  const child = spawn(program, parameters, {
    env: {...process.env, ...environment},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  const ended = new Promise<void>(resolve => {
    child.once('close', () => {
      resolve();
    });
  });
  const said = await new Promise<string>(resolve => {
    let output = '';
    const timer = setTimeout(() => {
      resolve('');
    }, HOLDER_MILLISECONDS);
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('\n')) {
        clearTimeout(timer);
        resolve(output.trim());
      }
    });
    child.once('error', () => {
      clearTimeout(timer);
      resolve('');
    });
    child.once('close', () => {
      clearTimeout(timer);
      resolve(output.trim());
    });
  });
  if (!said.startsWith('held: ')) {
    child.kill();
    throw new Error(
      `the port ${String(port)} could not be held: ${said || 'the holder said nothing'}${errors.trim() === '' ? '' : `; ${errors.trim()}`}`,
    );
  }
  return async () => {
    child.stdin.end();
    const timer = setTimeout(() => {
      child.kill();
    }, HOLDER_MILLISECONDS);
    await ended;
    clearTimeout(timer);
  };
}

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
  hold: holdWithHolder,
};

/** A port that nobody listens on and that the user cannot bind, on the platform of `machine`. */
export async function unbindablePort(
  machine: PortMachine = MACHINE,
): Promise<UnbindablePort> {
  if (machine.platform !== 'win32') {
    return {port: PRIVILEGED_PORT, release: () => Promise.resolve()};
  }
  const port = await machine.freePort();
  const release = await machine.hold(port);
  return {port, release};
}
