/**
 * @fileoverview The relay of one stream into a WSL distro: the fixed program the server's own node runs with `-e`, the
 * `wsl.exe` arguments that run it and the line it writes once its connection is open. Nothing is interpolated into the
 * program, and it writes nothing to disk.
 */

/** What the relay writes to its standard error once its connection to the server is open. */
export const RELAY_READY_MARKER = 'remote-oss-wsl-relay-ready';

/** The highest port number. */
const MAXIMUM_PORT = 65535;

/** Whether `port` is an integer from 1 to 65535. */
function isPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= MAXIMUM_PORT;
}

/**
 * The relay program, run by the server's own node with `-e`: it connects to 127.0.0.1 at the port of its first argument and
 * pipes both ways. It is one line of single quotes with no backslash, so it survives the quoting of a Windows command line
 * through `wsl.exe`.
 */
export const RELAY_TEXT: string = [
  "const net = require('net');",
  'const port = Number(process.argv[1]);',
  `if (!Number.isInteger(port) || port < 1 || port > ${String(MAXIMUM_PORT)}) { process.exit(2); }`,
  "const socket = net.connect({host: '127.0.0.1', port: port});",
  "socket.on('connect', function () {",
  `process.stderr.write('${RELAY_READY_MARKER}' + String.fromCharCode(10));`,
  'process.stdin.pipe(socket);',
  'socket.pipe(process.stdout);',
  '});',
  "socket.on('error', function (error) {",
  'process.stderr.write(String(error.code));',
  'process.exit(1);',
  '});',
  "socket.on('close', function () { process.exit(0); });",
  "process.stdin.on('end', function () { process.exit(0); });",
].join(' ');

/** The `wsl.exe` arguments of one relayed stream to `port` in the distro `registered`, run by the server's node at `serverNode`. */
export function relayArguments(
  registered: string,
  serverNode: string,
  port: number,
): string[] {
  if (!isPort(port)) {
    throw new RangeError(`${String(port)} is not a port`);
  }
  return [
    '-d',
    registered,
    '--exec',
    serverNode,
    '-e',
    RELAY_TEXT,
    String(port),
  ];
}
