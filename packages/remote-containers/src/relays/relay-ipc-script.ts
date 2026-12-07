/**
 * @fileoverview The relay's client in the container: a Node program that runs with the installed server's own `node`
 * as a Git credential helper's body. `node relay-ipc.js git-credential <get|store|erase>` reads Git's request from its
 * standard input, sends it as one JSON line to the socket the `REMOTE_CONTAINERS_IPC` variable names, and prints the
 * host's answer: its standard output and its error output. A process without the variable, or with one that names no
 * listening socket, gets no answer and no error.
 */

import type {HostChannel} from 'lib-host';
import {
  dataScriptPath,
  installDataScript,
  type RelayInstall,
} from '../exec/relay-script.ts';
import {IPC_VARIABLE} from './credential-relay.ts';

/** The script, in CommonJS for the server's `node`; its request and answer are those of `credential-relay.ts`. */
export const RELAY_IPC_SCRIPT = `'use strict';
const net = require('net');
const OPERATIONS = {get: 'fill', store: 'approve', erase: 'reject'};
const operation = OPERATIONS[process.argv[3]];
const path = process.env.${IPC_VARIABLE};
if (process.argv[2] !== 'git-credential' || operation === undefined || !path) process.exit(0);
const chunks = [];
process.stdin.on('data', chunk => chunks.push(chunk));
process.stdin.on('end', () => {
  const socket = net.connect(path);
  let answer = '';
  socket.on('connect', () => {
    socket.write(JSON.stringify({operation: operation, input: Buffer.concat(chunks).toString('utf8')}) + '\\n');
  });
  socket.on('data', data => { answer += data; });
  socket.on('error', () => process.exit(0));
  socket.on('close', () => {
    try {
      const parsed = JSON.parse(answer);
      if (typeof parsed.stdout === 'string') process.stdout.write(parsed.stdout);
      if (typeof parsed.stderr === 'string') process.stderr.write(parsed.stderr);
    } catch (error) {}
  });
});
`;

/** Where the client goes in the server's data folder. */
export function relayIpcScriptPath(dataFolder: string): string {
  return dataScriptPath(dataFolder, 'relay-ipc', RELAY_IPC_SCRIPT);
}

/** Writes the client into the data folder as the channel's user, mode 0644. */
export function installRelayIpcScript(
  channel: HostChannel,
  dataFolder: string,
  cancellation: AbortSignal,
): Promise<RelayInstall> {
  return installDataScript(
    channel,
    dataFolder,
    {name: 'relay-ipc', text: RELAY_IPC_SCRIPT},
    cancellation,
  );
}
