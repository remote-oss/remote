/**
 * @fileoverview The endpoint port on Node.js: a Unix socket that only the user can open, or on Windows a named pipe,
 * one JSON value per line.
 */

import {createConnection, createServer, type Socket} from 'node:net';
import type {
  EndpointConnection,
  EndpointPort,
  EndpointServer,
} from './protocol.ts';

/** The mask under which the socket file is created: read and write for the user only, mode 0600. */
const OWNER_ONLY_MASK = 0o177;

/** What a line connection needs of the byte stream under it. */
export interface LineTransport {
  /** Calls `listener` with each piece of text that arrives, in order. */
  onText(listener: (text: string) => void): void;
  /** Calls `listener` once, when the stream has ended or broke, after its last text. */
  onEnd(listener: () => void): void;
  write(text: string): void;
  /** Ends our side once what was written is flushed, and then drops the stream. */
  end(): void;
  /** Drops the stream at once. */
  destroy(): void;
}

/** A connection over `transport`: one JSON value per line; a broken or non-JSON stream ends it. */
export function lineConnectionOver(
  transport: LineTransport,
): EndpointConnection {
  const messageListeners: Array<(message: unknown) => void> = [];
  const closeListeners: Array<() => void> = [];
  let buffered = '';
  let closed = false;
  transport.onText(chunk => {
    buffered += chunk;
    const lastEnd = buffered.lastIndexOf('\n');
    if (lastEnd < 0) {
      return;
    }
    const lines = buffered.slice(0, lastEnd).split('\n');
    buffered = buffered.slice(lastEnd + 1);
    for (const line of lines) {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        // A line that is not JSON breaks the protocol, so the connection ends.
        transport.destroy();
        return;
      }
      for (const listener of messageListeners) {
        listener(message);
      }
    }
  });
  transport.onEnd(() => {
    closed = true;
    for (const listener of closeListeners) {
      listener();
    }
  });
  return {
    send: message => {
      if (!closed) {
        transport.write(`${JSON.stringify(message)}\n`);
      }
    },
    onMessage: listener => {
      messageListeners.push(listener);
    },
    onClose: listener => {
      closeListeners.push(listener);
    },
    close: () => {
      transport.end();
    },
  };
}

/** A connection over `socket`: one JSON value per line; a broken or non-JSON stream ends it. */
export function lineConnection(socket: Socket): EndpointConnection {
  socket.setEncoding('utf8');
  socket.on('error', () => {
    socket.destroy();
  });
  return lineConnectionOver({
    onText: listener => {
      socket.on('data', listener);
    },
    // A socket emits 'close' once, after its last 'data'.
    onEnd: listener => {
      socket.on('close', listener);
    },
    write: text => {
      socket.write(text);
    },
    // Ends our side after what was sent is flushed, then destroys the socket, so that a peer which never ends its
    // own side cannot keep the connection, and with it the server, open.
    end: () => {
      socket.end(() => {
        socket.destroy();
      });
    },
    destroy: () => {
      socket.destroy();
    },
  });
}

/**
 * The endpoint port of this platform: the same `net` code serves a socket file and, on Windows, a named pipe. A socket
 * file is made readable by its user alone; a pipe has no file mode, so no mask is set for one.
 */
export function nodeEndpointPort(platform: string): EndpointPort {
  const ownerOnly = platform !== 'win32';
  return {
    listen: (endpoint, onConnection) =>
      new Promise<EndpointServer>((resolve, reject) => {
        const server = createServer(socket => {
          onConnection(lineConnection(socket));
        });
        // The mask is process-wide while the listen is pending, which a single-purpose helper process can bear.
        const previousMask = ownerOnly
          ? process.umask(OWNER_ONLY_MASK)
          : undefined;
        function restoreMask(): void {
          if (previousMask !== undefined) {
            process.umask(previousMask);
          }
        }
        server.once('error', error => {
          restoreMask();
          reject(error);
        });
        server.listen(endpoint, () => {
          restoreMask();
          resolve({
            close: () =>
              new Promise<void>(closed => {
                server.close(() => {
                  closed();
                });
              }),
          });
        });
      }),
    connect: endpoint =>
      new Promise<EndpointConnection>((resolve, reject) => {
        const socket = createConnection(endpoint);
        socket.once('error', reject);
        socket.once('connect', () => {
          socket.off('error', reject);
          resolve(lineConnection(socket));
        });
      }),
  };
}
