/**
 * @fileoverview The real connection to the host's SSH agent: a Unix socket, or on Windows a named pipe, both of which
 * Node's `net.connect` opens by path. A connect that the signal aborts ends the socket and rejects.
 */

import {connect as netConnect} from 'node:net';
import type {AgentConnection} from './agent-relay.ts';

/** Connects to the agent at `path`, and rejects when nothing accepts there or `cancellation` aborts first. */
export function connectAgentSocket(
  path: string,
  cancellation: AbortSignal,
): Promise<AgentConnection> {
  return new Promise((resolve, reject) => {
    const socket = netConnect(path);
    function abort(): void {
      socket.destroy();
      reject(new Error('the connect to the SSH agent was cancelled'));
    }
    cancellation.addEventListener('abort', abort, {once: true});
    socket.once('error', error => {
      cancellation.removeEventListener('abort', abort);
      reject(error);
    });
    socket.once('connect', () => {
      cancellation.removeEventListener('abort', abort);
      resolve({
        write: bytes => socket.write(bytes),
        onData: listener => {
          socket.on('data', listener);
        },
        onDrain: listener => {
          socket.on('drain', listener);
        },
        onClose: listener => {
          socket.on('close', listener);
        },
        destroy: () => {
          socket.destroy();
        },
      });
    });
  });
}
