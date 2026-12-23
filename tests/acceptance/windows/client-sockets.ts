/**
 * @fileoverview This machine's TCP sockets as the rows read them on every platform (athena's ruling on #5197, Q5):
 * `ss` on Linux, and on Windows, which has no `ss`, the connections `Get-NetTCPConnection` lists with the name of the
 * process that owns each. One form of a socket, whatever the platform gave. It imports nothing from the harness or the
 * editor, so that the tools project can test its reading.
 */

import type {Command} from './process-control.ts';
import {commandOutput, lineOf} from './process-table.ts';

/** A TCP socket of this machine. */
export interface ClientSocket {
  /** The TCP state in lower case without separators: `listen`, `established`, `timewait` and so on. */
  state: string;
  localAddress: string;
  localPort: number;
  /** The peer's address, `*` or an unspecified address for a listener. */
  peerAddress: string;
  /** The peer's port, 0 for a listener. */
  peerPort: number;
  /** The name of the process that holds the socket, without `.exe`; empty when the platform does not say. */
  program: string;
  processId: number | undefined;
}

/**
 * The PowerShell that lists the TCP connections on Windows as one JSON array, each with its state as a name and the
 * name of its owning process. The table of names is read first, since a connection names only the process id.
 */
const WINDOWS_SOCKETS =
  "$names = @{}; Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }; ConvertTo-Json -Compress -InputObject @(Get-NetTCPConnection | Select-Object @{Name='State'; Expression={$_.State.ToString()}}, LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningProcess, @{Name='Program'; Expression={$names[[int]$_.OwningProcess]}})";

/** The command that lists this machine's TCP sockets with their processes on `platform`. */
export function clientSocketCommand(platform: NodeJS.Platform): Command {
  return platform === 'win32'
    ? {
        program: 'powershell.exe',
        programArguments: ['-NoProfile', '-Command', WINDOWS_SOCKETS],
      }
    : {program: 'ss', programArguments: ['-tanpH']};
}

/** A state as both platforms name it, in one form: `ESTAB` and `Established` are `established`. */
function stateOf(text: string): string {
  const folded = text.toLowerCase().replaceAll('-', '');
  return folded === 'estab' ? 'established' : folded;
}

/** The address and port of an endpoint as `ss` prints it: `127.0.0.1:22`, `[::1]:8000`, or `*` for a listener's peer. */
function endpointOf(text: string): {address: string; port: number} {
  const colon = text.lastIndexOf(':');
  const port = Number(text.slice(colon + 1));
  return {
    address: text.slice(0, colon).replace(/^\[|\]$/gu, ''),
    port: Number.isInteger(port) ? port : 0,
  };
}

/** The sockets of the lines of `ss -tanpH`; a line with no endpoints is no socket. */
function linuxSocketsOf(output: string): ClientSocket[] {
  return output.split('\n').flatMap(line => {
    const columns = line.trim().split(/\s+/u);
    const [state = '', , , local, peer] = columns;
    if (local === undefined || peer === undefined) {
      return [];
    }
    const owner = /users:\(\("([^"]+)",pid=(\d+)/u.exec(line);
    const localEnd = endpointOf(local);
    const peerEnd = endpointOf(peer);
    return [
      {
        state: stateOf(state),
        localAddress: localEnd.address,
        localPort: localEnd.port,
        peerAddress: peerEnd.address,
        peerPort: peerEnd.port,
        program: owner?.[1] ?? '',
        processId: owner?.[2] === undefined ? undefined : Number(owner[2]),
      },
    ];
  });
}

/** What an entry of the Windows list must hold. */
interface ConnectionEntry {
  State: string;
  LocalAddress: string;
  LocalPort: number;
  RemoteAddress: string;
  RemotePort: number;
  OwningProcess: number;
  Program: string | null;
}

function isConnection(value: unknown): value is ConnectionEntry {
  const entry = value as Partial<ConnectionEntry> | null;
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.State === 'string' &&
    typeof entry.LocalAddress === 'string' &&
    Number.isInteger(entry.LocalPort) &&
    typeof entry.RemoteAddress === 'string' &&
    Number.isInteger(entry.RemotePort) &&
    Number.isInteger(entry.OwningProcess) &&
    (typeof entry.Program === 'string' || entry.Program === null)
  );
}

/**
 * The sockets of `output`, which `command` printed on `platform`. On Windows a list that is not JSON, or that holds an
 * entry without the fields, fails naming the command: a machine always has some socket, so it never reads as none.
 */
export function clientSocketsOf(
  output: string,
  command: Command,
  platform: NodeJS.Platform,
): ClientSocket[] {
  if (platform !== 'win32') {
    return linuxSocketsOf(output);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    throw new Error(
      `the sockets of \`${lineOf(command)}\` are not JSON: ${JSON.stringify(output.slice(0, 200))}`,
    );
  }
  if (!Array.isArray(parsed) || !parsed.every(isConnection)) {
    throw new Error(
      `the sockets of \`${lineOf(command)}\` are not a list of connections: ${JSON.stringify(output.slice(0, 200))}`,
    );
  }
  return parsed.map(entry => ({
    state: stateOf(entry.State),
    localAddress: entry.LocalAddress,
    localPort: entry.LocalPort,
    peerAddress: entry.RemoteAddress,
    peerPort: entry.RemotePort,
    program: entry.Program ?? '',
    processId: entry.OwningProcess,
  }));
}

/** A socket as one line of a readout: its state, its two ends, and the process that holds it. */
export function socketLine(socket: ClientSocket): string {
  const owner =
    socket.processId === undefined
      ? ''
      : ` ${socket.program}(${String(socket.processId)})`;
  return `${socket.state} ${socket.localAddress}:${String(socket.localPort)} ${socket.peerAddress}:${String(socket.peerPort)}${owner}`;
}

/** This machine's TCP sockets with their processes, in the one form of every platform; a read that fails throws, naming the command. */
export function clientSockets(
  platform: NodeJS.Platform = process.platform,
): ClientSocket[] {
  const command = clientSocketCommand(platform);
  return clientSocketsOf(commandOutput(command), command, platform);
}

/**
 * The sockets that `wanted` keeps, one line each and joined by `separator`, for a readout: a read that fails says so in
 * their place, since a readout is said when something else already failed. `read` is what reads the sockets.
 */
export function socketsReadout(
  wanted: (socket: ClientSocket) => boolean,
  separator = '\n',
  read: () => ClientSocket[] = clientSockets,
): string {
  try {
    return read().filter(wanted).map(socketLine).join(separator);
  } catch (caught) {
    return `(unreadable: ${String(caught)})`;
  }
}
