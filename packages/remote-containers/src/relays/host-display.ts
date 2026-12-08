/**
 * @fileoverview The X server a host's `DISPLAY` names: the Unix socket of a local display, a TCP port of
 * a named host, or the path of a socket that ends in the display number.
 */

/** Where a host's X server listens. */
export type DisplayTarget =
  {kind: 'unix'; path: string} | {kind: 'tcp'; host: string; port: number};

/** The first port of the X protocol over TCP: display `<n>` is on port 6000 + `<n>`. */
const TCP_BASE_PORT = 6000;

/** The folder of the local displays' sockets, which a display number names an entry of. */
const UNIX_FOLDER = '/tmp/.X11-unix';

/** `:<n>` or `:<n>.<screen>`, a local display. */
const LOCAL = /^:(\d+)(?:\.\d+)?$/;

/** `<host>:<n>` or `<host>:<n>.<screen>`, a display over TCP. */
const REMOTE = /^([^/:]+):(\d+)(?:\.\d+)?$/;

/** A path of a socket that ends in `:<n>`, as XQuartz's launchd sockets do. */
const SOCKET_PATH = /^(\/.*):\d+$/;

/** The X server `display` names, or undefined when it is none of the forms. */
export function displayTargetOf(display: string): DisplayTarget | undefined {
  const local = LOCAL.exec(display);
  if (local !== null) {
    return {kind: 'unix', path: `${UNIX_FOLDER}/X${local[1] ?? ''}`};
  }
  if (SOCKET_PATH.test(display)) {
    return {kind: 'unix', path: display};
  }
  const remote = REMOTE.exec(display);
  if (remote !== null) {
    return {
      kind: 'tcp',
      host: remote[1] ?? '',
      port: TCP_BASE_PORT + Number(remote[2]),
    };
  }
  return undefined;
}
