/**
 * @fileoverview The relay host: a Node program of ours that runs in the container, for one connection, with the
 * installed server's own `node`. It makes a folder of its own under `/tmp` (random name, exclusive creation, mode 0700,
 * checked to be the remote user's) and carries every connection to its sockets as a numbered stream of frames on its
 * standard streams. Each argument names a kind (`[a-z][a-z0-9-]*`), and the character after it picks the form:
 * - `<kind>`: `<kind>.sock` in the relay host's folder, mode 0600; a kind that cannot be bound ends the relay host;
 * - `<kind>@<prefix>`: a socket of its own, `<prefix><N>` for the lowest number `N` the name is free for, bound
 *   exclusively, so a file, a link or a pipe of that name is passed over, never replaced, and left where it is when the
 *   relay host ends, so that its number is not handed out again;
 * - `<kind>=<path>`: exactly the absolute `<path>`, mode 0600, with the folders missing on the way made mode 0700 (an
 *   existing folder keeps its mode). A socket already there, answering or not, is removed and replaced, so the latest
 *   start holds the path; anything that is no socket (a file, a folder, a link, even one pointing at a socket, a pipe)
 *   is left as it is. The socket stays when the relay host ends.
 * A kind of the last two forms that cannot be bound is left out. Once every kind is settled it sends a `ready` frame:
 * the folder, then a line `<kind>=<path>` for each socket of the last two forms. It ends when its standard input does.
 */

/** The script, in CommonJS for the server's `node`; its frames are those of `relay-frames.ts`. */
export const RELAY_HOST_SCRIPT = `'use strict';
const net = require('net');
const fs = require('fs');
const path = require('path');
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
function makeFolders(folder) {
  const missing = [];
  let current = folder;
  while (current !== '/' && !fs.existsSync(current)) {
    missing.unshift(current);
    current = path.dirname(current);
  }
  for (const each of missing) {
    fs.mkdirSync(each, 0o700);
    fs.chmodSync(each, 0o700);
  }
}
function clearSocket(socketPath) {
  try {
    const entry = fs.lstatSync(socketPath, {throwIfNoEntry: false});
    if (entry === undefined) return true;
    if (!entry.isSocket()) return false;
    fs.unlinkSync(socketPath);
    return true;
  } catch (error) {
    return false;
  }
}
function serveExact(kind, socketPath, onListening, onFailed) {
  const bind = again => serve(kind, socketPath, () => onListening(socketPath), error => {
    if (error.code === 'EADDRINUSE' && again && clearSocket(socketPath)) {
      bind(false);
    } else {
      onFailed();
    }
  });
  try {
    if (!socketPath.startsWith('/')) throw new Error('not absolute');
    makeFolders(path.dirname(socketPath));
  } catch (error) {
    onFailed();
    return;
  }
  if (clearSocket(socketPath)) {
    bind(true);
  } else {
    onFailed();
  }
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
  const parts = /^([a-z][a-z0-9-]*)([@=]?)([^]*)$/.exec(argument);
  const kind = parts[1];
  if (parts[2] === '') {
    serve(kind, directory + '/' + kind + '.sock', settle, () => process.exit(1));
  } else if (parts[2] === '=') {
    serveExact(kind, parts[3], socketPath => {
      own.push(kind + '=' + socketPath);
      settle();
    }, settle);
  } else {
    const prefix = parts[3];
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
