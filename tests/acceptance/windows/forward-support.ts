/**
 * @fileoverview What the rows that use a forwarded port share: a connection to a local port that is held open after the
 * listener's greeting, and the programs that open the connections to a port of the host.
 */

import {execFile} from 'node:child_process';
import {connect, createConnection} from 'node:net';
import {promisify} from 'node:util';
import {
  type ForwardedTunnel,
  inWindow,
  onHost,
  tunnelsOf,
  waitFor,
} from './harness.ts';
import {activeWindowName} from './display.ts';
import {
  inputBoxFacts,
  pressEnter,
  pressEscape,
  typeInInputBox,
} from './renderer.ts';
import {
  type AnswerOutcome,
  answerSettled,
  describedBox,
} from './settled-answer.ts';

const execFileAsync = promisify(execFile);

/** The command that shows core's Ports view. */
const FOCUS_PORTS = '~remote.forwardedPorts.focus';

/** A connection through a forward that has been greeted, and is held open until `release`. */
export interface Held {
  greeting: string;
  release(): void;
}

/**
 * What a client says first to a listener of the rows: the listener answers it. The editor's port forwarding can drop
 * what the host sends before the forward is attached to the connection, so a listener that speaks on connect can have
 * its first bytes cut; one that answers is read only after the connection is in use.
 */
export const REQUEST = 'hello\n';

/** The program, for `nc -e`, that waits for the client's first line and then says `greeting`. */
export function answering(greeting: string): string {
  return `sh -c 'read line; echo ${greeting}'`;
}

/**
 * Connects to a local port and gives the listener's greeting, keeping the connection open. The greeting is a line: what
 * arrives is read up to its line end, as a slow tunnel can hand it over in pieces, and for five seconds at most. With a
 * `request` the connection speaks first, as `REQUEST` does.
 */
export function holdOpen(port: number, request?: string): Promise<Held> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    if (request !== undefined) {
      socket.write(request);
    }
    const received: Buffer[] = [];
    function held(): void {
      clearTimeout(limit);
      resolve({
        greeting: Buffer.concat(received).toString('utf8').trim(),
        release: () => {
          socket.destroy();
        },
      });
    }
    const limit = setTimeout(held, 5_000);
    socket.on('data', (chunk: Buffer) => {
      received.push(chunk);
      if (chunk.includes(0x0a)) {
        held();
      }
    });
    socket.on('error', reject);
  });
}

/** The lines of this machine's listening sockets that name `port`, with their processes. */
export async function listenersOf(port: number): Promise<string> {
  const listing = await execFileAsync('ss', ['-ltnp']).then(
    ({stdout}) => stdout,
    (caught: unknown) => String(caught),
  );
  return listing
    .split('\n')
    .filter(line => line.includes(`:${String(port)} `))
    .join(' | ');
}

/** The program column of each host connection to the listener's port, from the side that opened it. */
export async function connectingPrograms(
  remotePort: number,
): Promise<string[]> {
  const table = await onHost('netstat', '-tnp');
  return table
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(
      columns =>
        columns.includes('ESTABLISHED') &&
        columns[4] === `127.0.0.1:${String(remotePort)}`,
    )
    .map(columns => columns.slice(6).join(' '));
}

/** Starts a listener on the host's loopback `port` that answers a client's first line with `greeting`, outside VS Code. */
export async function listenOnHost(
  port: number,
  greeting: string,
): Promise<void> {
  await onHost(
    'sh',
    '-c',
    `nc -lk -p ${String(port)} -s 127.0.0.1 -e ${answering(greeting)} >/dev/null 2>&1 &`,
  );
}

/** The local port of a tunnel's local address, `<host>:<port>`. */
export function localPortOf(tunnel: ForwardedTunnel): number {
  return Number(
    tunnel.localAddress.slice(tunnel.localAddress.lastIndexOf(':') + 1),
  );
}

/** Waits until window `name` forwards remote `port`, and gives that tunnel. */
export async function tunnelFor(
  name: string,
  port: number,
  milliseconds = 30_000,
): Promise<ForwardedTunnel> {
  let found: ForwardedTunnel | undefined;
  await waitFor(
    `window ${name} to forward port ${String(port)}`,
    async () => {
      found = (await tunnelsOf(name)).find(
        tunnel => tunnel.remotePort === port,
      );
      return found !== undefined;
    },
    milliseconds,
  );
  return found ?? {remotePort: port, localAddress: ''};
}

/** Shows core's Ports view in window `name`. */
export async function showPorts(name: string): Promise<void> {
  await waitFor(
    'core to register the Ports view',
    async () => {
      try {
        await inWindow(name, FOCUS_PORTS);
        return true;
      } catch {
        return false;
      }
    },
    30_000,
  );
}

/** How long Forward a Port may take to finish after it was answered, in milliseconds. */
const FORWARD_MILLISECONDS = 20_000;

/**
 * Forwards `port` of the window by hand, as a user does with Forward a Port: the answer waits until the box has taken
 * the port and finished validating it, and a command that has not finished by `FORWARD_MILLISECONDS` fails with what the
 * window shows: the input box and the window the display holds active. When core had forwarded the port already, the
 * command is not exercised: that says so on one line, and the answer says `alreadyForwarded`.
 */
export async function forwardByHand(
  window: string,
  port: number,
): Promise<AnswerOutcome> {
  const forwarding = inWindow(window, 'remote.tunnel.forwardCommandPalette');
  const answer = await answerSettled(
    {
      facts: () => inputBoxFacts(window),
      type: text => typeInInputBox(window, text),
      enter: () => pressEnter(window),
      escape: () => pressEscape(window),
      sleep: milliseconds =>
        new Promise(resolve => setTimeout(resolve, milliseconds)),
      now: Date.now,
    },
    String(port),
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>(resolve => {
    timer = setTimeout(() => {
      resolve('late');
    }, FORWARD_MILLISECONDS);
  });
  // An answer the box refused as already forwarded was closed with Escape: the command ends, and the port is forwarded.
  const outcome = await Promise.race([forwarding.then(() => 'done'), late]);
  clearTimeout(timer);
  if (outcome === 'late') {
    const inputBox = await inputBoxFacts(window).catch(
      (caught: unknown) => `unreadable: ${String(caught)}`,
    );
    const active = await activeWindowName().catch(
      (caught: unknown) => `unreadable: ${String(caught)}`,
    );
    throw new Error(
      `window ${window}: Forward a Port was ${answer === 'answered' ? 'answered' : 'closed'} with ${String(port)} and had not finished ${String(FORWARD_MILLISECONDS / 1000)} s later; the input box: ${typeof inputBox === 'string' ? inputBox : describedBox(inputBox)}; the display's active window: ${active}`,
    );
  }
  if (answer === 'alreadyForwarded') {
    console.log(
      `forwardByHand: window ${window}, port ${String(port)}: core had forwarded it already, so Forward a Port was not exercised`,
    );
  }
  return answer;
}

/** The answer the local `port` gives to the client's first line, or nothing when nothing listens or it says nothing. */
export function greetingOf(port: number): Promise<string | undefined> {
  return new Promise(resolve => {
    const socket = createConnection({host: '127.0.0.1', port});
    const received: Buffer[] = [];
    socket.write(REQUEST);
    socket.setTimeout(2000, () => {
      socket.destroy();
    });
    socket.on('data', (chunk: Buffer) => received.push(chunk));
    socket.on('error', () => undefined);
    socket.on('close', () => {
      const text = Buffer.concat(received).toString().trim();
      resolve(text === '' ? undefined : text);
    });
  });
}
