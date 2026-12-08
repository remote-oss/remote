/**
 * @fileoverview The relay host: a Node program of ours that runs in the container, for one connection, with the
 * installed server's own `node`. It makes a folder of its own under `/tmp` (random name, exclusive creation, mode 0700,
 * checked to be the remote user's), listens there on one Unix socket per kind its arguments name (`<kind>.sock`, mode
 * 0600), and carries every connection to them as a numbered stream of frames on its standard streams. A kind argument
 * `<kind>@<prefix>` asks instead for a socket of its own, `<prefix><N>` for the lowest number `N` the name is free for:
 * it is bound exclusively, so a file, a link or a pipe of that name is passed over, never replaced, and the name is
 * left where it is when the relay host ends, so that its number is not handed out again. A kind that cannot be bound is left out. Once
 * every kind is settled it sends a `ready` frame: the folder, then a line `<kind>=<path>` for each socket of its own.
 * It ends when its standard input does.
 */

import type {HostChannel} from 'lib-host';
import {
  dataScriptPath,
  installDataScript,
  type RelayInstall,
} from '../exec/relay-script.ts';

/** The script, in CommonJS for the server's `node`; its frames are those of `relay-frames.ts`. */
export const RELAY_HOST_SCRIPT = `'use strict';
const net = require('net');
const fs = require('fs');
const HEADER = 9;
const MAX_PAYLOAD = 65536;
const MAX_NUMBER = 4095;
const sockets = new Map();
let next = 1;
function frame(type, stream, payload) {
  const bytes = Buffer.alloc(HEADER + payload.length);
  bytes[0] = type;
  bytes.writeUInt32BE(stream, 1);
  bytes.writeUInt32BE(payload.length, 5);
  payload.copy(bytes, HEADER);
  return bytes;
}
function send(bytes) {
  if (!process.stdout.write(bytes)) {
    for (const socket of sockets.values()) socket.pause();
    process.stdout.once('drain', () => {
      for (const socket of sockets.values()) socket.resume();
    });
  }
}
function serve(kind, socketPath, onListening, onFailed) {
  const server = net.createServer(socket => {
    const stream = next++;
    sockets.set(stream, socket);
    send(frame(1, stream, Buffer.from(kind)));
    socket.on('data', data => {
      for (let start = 0; start < data.length; start += MAX_PAYLOAD) {
        send(frame(2, stream, data.subarray(start, start + MAX_PAYLOAD)));
      }
    });
    socket.on('close', () => {
      if (sockets.delete(stream)) send(frame(3, stream, Buffer.alloc(0)));
    });
    socket.on('error', () => {});
  });
  server.once('error', onFailed);
  server.listen(socketPath, () => {
    server.removeListener('error', onFailed);
    onListening();
  });
}
function serveFree(kind, prefix, number, onListening, onFailed) {
  const socketPath = prefix + number;
  serve(kind, socketPath, () => onListening(socketPath), error => {
    if (error.code === 'EADDRINUSE' && number < MAX_NUMBER) {
      serveFree(kind, prefix, number + 1, onListening, onFailed);
    } else {
      onFailed();
    }
  });
}
const kinds = process.argv.slice(2);
const directory = fs.mkdtempSync('/tmp/remote-oss-');
const made = fs.lstatSync(directory);
if (!made.isDirectory() || made.uid !== process.getuid() || (made.mode & 0o777) !== 0o700) process.exit(1);
const previous = process.umask(0o177);
let settled = 0;
const own = [];
function settle() {
  settled += 1;
  if (settled === kinds.length) {
    process.umask(previous);
    send(frame(4, 0, Buffer.from([directory, ...own].join('\\n'))));
  }
}
for (const argument of kinds) {
  const at = argument.indexOf('@');
  if (at < 0) {
    serve(argument, directory + '/' + argument + '.sock', settle, () => process.exit(1));
    continue;
  }
  const kind = argument.slice(0, at);
  const prefix = argument.slice(at + 1);
  const folder = prefix.slice(0, prefix.lastIndexOf('/'));
  try {
    fs.mkdirSync(folder);
    fs.chmodSync(folder, 0o1777);
  } catch (error) {}
  serveFree(kind, prefix, 0, socketPath => {
    own.push(kind + '=' + socketPath);
    settle();
  }, settle);
}
let pending = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= HEADER) {
    const length = pending.readUInt32BE(5);
    if (pending.length < HEADER + length) break;
    const type = pending[0];
    const stream = pending.readUInt32BE(1);
    const socket = sockets.get(stream);
    const payload = pending.subarray(HEADER, HEADER + length);
    pending = pending.subarray(HEADER + length);
    if (socket === undefined) continue;
    if (type === 2 && !socket.write(payload)) {
      process.stdin.pause();
      socket.once('drain', () => process.stdin.resume());
    } else if (type === 3) {
      sockets.delete(stream);
      socket.end();
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

/** Where the relay host goes in the server's data folder. */
export function relayHostScriptPath(dataFolder: string): string {
  return dataScriptPath(dataFolder, 'relay-host', RELAY_HOST_SCRIPT);
}

/** Writes the relay host into the data folder as the channel's user, mode 0644. */
export function installRelayHostScript(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<RelayInstall> {
  return installDataScript(
    channel,
    dataFolder,
    {name: 'relay-host', text: RELAY_HOST_SCRIPT},
    cancellation,
  );
}
