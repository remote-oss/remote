/**
 * @fileoverview The helper's listening port on Node.js: `127.0.0.1` only, on a port the system gives.
 */

import {createServer, type Socket} from 'node:net';
import type {ProxyListenPort, ProxySocket} from './proxy-helper.ts';

/** The one address the proxy listens on: never the machine's other interfaces. */
export const PROXY_HOST = '127.0.0.1';

/** A socket of Node.js as the helper reads it. */
function proxySocketOf(socket: Socket): ProxySocket {
  socket.on('error', () => {
    socket.destroy();
  });
  return {
    onData: listener => {
      socket.on('data', (chunk: Buffer) => {
        listener(chunk);
      });
    },
    onClose: listener => {
      socket.once('close', listener);
    },
    write: data => {
      socket.write(data);
    },
    end: () => {
      socket.end();
    },
    destroy: () => {
      socket.destroy();
    },
  };
}

/** The listening port of the helper process. */
export const nodeProxyListenPort: ProxyListenPort = {
  listen: onConnection =>
    new Promise((resolve, reject) => {
      const open = new Set<Socket>();
      const server = createServer(socket => {
        open.add(socket);
        socket.once('close', () => {
          open.delete(socket);
        });
        onConnection(proxySocketOf(socket));
      });
      server.once('error', reject);
      server.listen({host: PROXY_HOST, port: 0}, () => {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('the proxy has no port'));
          return;
        }
        resolve({
          port: address.port,
          close: () =>
            new Promise<void>(closed => {
              server.close(() => {
                closed();
              });
              for (const socket of open) {
                socket.destroy();
              }
            }),
        });
      });
    }),
};
