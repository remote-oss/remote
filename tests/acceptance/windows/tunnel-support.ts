import {clientSockets, socketsReadout} from './client-sockets.ts';
import {connect, createServer, type Server} from 'node:net';
import {
  acceptedPasswords,
  appendScript,
  connectedWithin,
  onHost,
  openWindow,
  windowEvents,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
} from './harness.ts';
import {REQUEST} from './forward-support.ts';
import {password} from './maintenance.ts';
import {connectedIndicator, rendererAvailable} from './renderer.ts';

/** A listening socket of the runner, with the program that holds it. */
export interface Listener {
  address: string;
  port: number;
  program: string;
}

/**
 * The listening TCP sockets of the runner held by `ssh` or by the editor, from the client's sockets on every platform
 * (athena's ruling on #5197, Q5). The editor is told by the program name `codium…`, which is the VSCodium these rows
 * run in, or `VSCodium` on Windows, which names a process by its executable.
 */
export function listeners(): Listener[] {
  return clientSockets().flatMap((socket): Listener[] => {
    const program = /^ssh/iu.test(socket.program)
      ? 'ssh'
      : /^(?:vs)?codium/iu.test(socket.program)
        ? 'editor'
        : undefined;
    return socket.state !== 'listen' || program === undefined
      ? []
      : [{address: socket.localAddress, port: socket.localPort, program}];
  });
}

/** The listeners of `after` that `before` did not hold, by port. */
export function addedSince(
  before: readonly Listener[],
  after: readonly Listener[],
): Listener[] {
  const ports = new Set(before.map(each => each.port));
  return after.filter(each => !ports.has(each.port));
}

/** What a connect of one window showed and cost. */
export interface Connected {
  /** The password questions the window was asked and answered. */
  prompts: number;
  /** The password logins the host counted since the window began to connect. */
  logins: number;
  /** The surfaces and questions of the window's record, in order. */
  sequence: string[];
  /** The listeners the connect added on the runner. */
  added: Listener[];
}

/** The hosts whose platform the rows store, so that terminal mode asks no pick. */
const LINUX_ALIASES = [
  'harness',
  'held',
  'password',
  'password-retry',
  'noforward',
  'nosocket',
  'noall',
  'x11-forbidden',
  'changedkey',
  'noforward-key',
  'pty-force',
  'pty-yes',
  'pty-no',
  'x11fwd',
  'x11-untrusted',
  'x11-match',
  'x11-timeout',
  'x11-noauth',
  'fwd-clearall',
  'fwd-exit',
  'fwd-busy-exit',
  'fwd-dynamic-exit',
  'fwd-bind-wait',
  'fwd-bind-host',
];

/** The settings of the rows: the platform of the hosts is stored, so that terminal mode asks no pick. */
export const PLATFORMS = {
  'remote.SSH.remotePlatform': Object.fromEntries(
    LINUX_ALIASES.map(alias => [alias, 'linux']),
  ),
};

/**
 * Opens window `name` on `alias` under `settings`, answers its password questions, waits until it is connected and
 * gives what the connect showed and cost. The settings are put back afterwards by the caller through `restoreUserSettings`.
 */
export async function connectedWith(
  name: string,
  alias: string,
  settings: Readonly<Record<string, unknown>>,
): Promise<Connected> {
  await userSettings({...PLATFORMS, ...settings});
  const before = listeners();
  const logins = await acceptedPasswords();
  appendScript([1, 2, 3].map(() => ({...password(), window: name})));
  await openWindow(alias, name);
  await connectedWithin(name, 90_000);
  if (rendererAvailable()) {
    await connectedIndicator(name);
  }
  await new Promise(resolve => setTimeout(resolve, 2000));
  return {
    prompts: recordLines('maskedInput', name).filter(
      line => line.answer === '<supplied>',
    ).length,
    logins: (await acceptedPasswords()) - logins,
    sequence: recordLines(undefined, name).map(
      line => `${line.surface}:${line.question}`,
    ),
    added: addedSince(before, listeners()),
  };
}

/** Runs `rowBody` with the user settings as they were at its start put back after it, and gives what it gave. */
export async function keepingSettings<Result = void>(
  rowBody: () => Promise<Result>,
): Promise<Result> {
  const saved = readUserSettings();
  try {
    return await rowBody();
  } finally {
    restoreUserSettings(saved);
  }
}

/** Listeners of the runner on `ports` that accept connections and close them, with the means to let the ports go. */
export interface HeldPorts {
  release(): Promise<void>;
}

/** What this machine's sockets say of `port`, for the error of a port that cannot be held. */
function socketsOf(port: number): string {
  return socketsReadout(
    socket => socket.localPort === port || socket.peerPort === port,
    ' | ',
  );
}

/** Holds each of `ports` on `address` with a listener that accepts connections; a port that cannot be held fails naming what holds it, and the ports held before it are let go. */
export async function holdPorts(
  ports: readonly number[],
  address: string,
): Promise<HeldPorts> {
  const servers: Server[] = [];
  try {
    for (const port of ports) {
      servers.push(
        await new Promise<Server>((resolve, reject) => {
          const server = createServer(socket => socket.destroy());
          server.once('error', (caught: Error) => {
            reject(
              new Error(
                `${caught.message}; the sockets of ${address}:${String(port)}: ${socketsOf(port) || 'none'}`,
                {cause: caught},
              ),
            );
          });
          server.listen(port, address, () => {
            resolve(server);
          });
        }),
      );
    }
  } catch (caught) {
    await Promise.all(
      servers.map(
        server =>
          new Promise<void>(resolve =>
            server.close(() => {
              resolve();
            }),
          ),
      ),
    );
    throw caught;
  }
  return {
    release: async () => {
      await Promise.all(
        servers.map(
          server =>
            new Promise<void>(resolve =>
              server.close(() => {
                resolve();
              }),
            ),
        ),
      );
    },
  };
}

/** The port on the host that the listener answers on. */
export const REMOTE_PORT = 8631;

/** What the listener says to a connection. */
export const GREETING = 'forwarded-8631';

/** The script on the host that greets a connection. */
const GREETER = '/tmp/c79-greeter.sh';

/** The answer a connection to the local `port` gets to its first line, over 127.0.0.1. */
export function greetedAt(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.write(REQUEST);
    socket.once('data', (chunk: Buffer) => {
      resolve(chunk.toString('utf8').trim());
      socket.destroy();
    });
    socket.on('error', reject);
  });
}

/** The local port a `forwarded` event of window `name` names. */
export function forwardedPortOf(name: string): number {
  const address = windowEvents(name).find(
    each => each.event === 'forwarded',
  )?.localAddress;
  if (address === undefined) {
    throw new Error('the window reported no forwarded port');
  }
  return typeof address === 'string'
    ? Number(address.slice(address.lastIndexOf(':') + 1))
    : address.port;
}

/** Starts the listener on the host that answers the first line of each connection to its port. */
export async function startGreeter(): Promise<void> {
  await onHost(
    'sh',
    '-c',
    `printf '#!/bin/sh\\nread line\\necho ${GREETING}\\nsleep 30\\n' > ${GREETER} && chmod 755 ${GREETER}; nohup nc -lk -p ${String(REMOTE_PORT)} -s 127.0.0.1 -e ${GREETER} >/dev/null 2>&1 &`,
  );
}

/** Stops the greeter of the host. */
export async function stopGreeter(): Promise<void> {
  await onHost(
    'sh',
    '-c',
    `pkill -f "[n]c -lk -p ${String(REMOTE_PORT)}" || true; pkill -f "[c]79-greeter" || true`,
  );
}
