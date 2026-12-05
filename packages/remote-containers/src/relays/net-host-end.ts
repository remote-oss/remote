/**
 * @fileoverview The host end of a relay stream over a socket of this machine: a Unix socket or a TCP port.
 */

import {connect, type Socket} from 'node:net';
import type {DisplayTarget} from './host-display.ts';
import type {HostEnd} from './relay-session.ts';

/** The stream's host end over `socket`. */
export function hostEndOver(socket: Socket): HostEnd {
  return {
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
    end: () => {
      socket.destroy();
    },
  };
}

/** Connects to `target`, giving the host end once it is connected; rejects when it cannot be reached. */
export function connectToDisplay(
  target: DisplayTarget,
  cancellation: AbortSignal,
): Promise<HostEnd> {
  return new Promise((resolve, reject) => {
    const socket =
      target.kind === 'unix'
        ? connect({path: target.path})
        : connect({host: target.host, port: target.port});
    function abort(): void {
      socket.destroy();
      reject(new Error('the connection was cancelled'));
    }
    cancellation.addEventListener('abort', abort, {once: true});
    socket.once('connect', () => {
      cancellation.removeEventListener('abort', abort);
      socket.removeAllListeners('error');
      socket.on('error', () => undefined);
      resolve(hostEndOver(socket));
    });
    socket.once('error', error => {
      cancellation.removeEventListener('abort', abort);
      reject(error);
    });
  });
}
