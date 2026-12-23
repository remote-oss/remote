/**
 * @fileoverview The socket files of GnuPG on Windows. A Unix socket cannot be a file there, so the agent listens on a
 * local TCP port and leaves a file that names it: the Assuan form (the port, a line feed and a 16-byte nonce that the
 * client sends first), and the Cygwin form of Git Bash (`!<socket >PORT s GUID`, a cookie of four 32-bit words that the
 * client sends in little-endian order followed by its process, user and group numbers, which the agent answers with
 * the same 28 bytes). The handshakes are those of the host-access source of the dev container CLI (MIT, repository
 * `devcontainers/cli`, file `cliHost.ts`), written here from its description.
 */

/** How to reach the agent a socket file names. */
export interface AssuanTarget {
  /** The local TCP port. */
  port: number;
  /** The bytes the client sends first. */
  handshake: Buffer;
  /** How many bytes of the agent's first answer are the handshake's, not the session's. */
  skip: number;
}

/** The Cygwin socket file: the port, an optional `s`, and the cookie as four groups of eight hex digits. */
const CYGWIN_FILE =
  /!<socket >(\d+)(?: s)? ((?:[0-9A-Fa-f]{8}-?){3}[0-9A-Fa-f]{8})/u;

/** The size of a nonce or a cookie, and of the Cygwin identity that follows the cookie. */
const NONCE_BYTES = 16;
const IDENTITY_BYTES = 12;

/** A TCP port number of text, or `undefined` when it is not one. */
function portOf(text: string): number | undefined {
  const port = /^\d{1,5}$/u.test(text) ? Number(text) : 0;
  return port >= 1 && port <= 65_535 ? port : undefined;
}

/** The cookie `text` names as the 16 bytes the client sends: each group of four bytes in little-endian order. */
function cookieOf(text: string): Buffer {
  const groups = Array.from(
    text.replaceAll('-', '').matchAll(/.{8}/gu),
    match => match[0],
  );
  return Buffer.concat(
    groups.map(group => Buffer.from(group, 'hex').reverse()),
  );
}

/** What the file `contents` names, or `undefined` when it is neither form; `processId` is the client's own number. */
export function assuanTargetOf(
  contents: Buffer,
  processId: number,
): AssuanTarget | undefined {
  const cygwin = CYGWIN_FILE.exec(contents.toString('latin1'));
  if (cygwin !== null) {
    const [, portText = '', cookie = ''] = cygwin;
    const port = portOf(portText);
    const identity = Buffer.alloc(IDENTITY_BYTES);
    identity.writeUInt32LE(processId >>> 0, 0);
    return port === undefined
      ? undefined
      : {
          port,
          handshake: Buffer.concat([cookieOf(cookie), identity]),
          skip: NONCE_BYTES + IDENTITY_BYTES,
        };
  }
  const lineEnd = contents.indexOf(0x0a);
  const port =
    lineEnd < 0
      ? undefined
      : portOf(contents.subarray(0, lineEnd).toString('latin1'));
  const nonce = contents.subarray(lineEnd + 1);
  return port === undefined || nonce.length !== NONCE_BYTES
    ? undefined
    : {port, handshake: Buffer.from(nonce), skip: 0};
}
