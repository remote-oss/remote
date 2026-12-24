/**
 * @fileoverview The relay's client in the container: a Node program that runs with the installed server's own `node`
 * as a credential helper's body. `node relay-ipc.js git-credential <get|store|erase>` and `node relay-ipc.js
 * docker-credential <get|store|erase|list>` read the helper's request from their standard input, send it as one JSON line
 * to the socket the `REMOTE_CONTAINERS_IPC` variable names, and print the host's answer: its standard output and its
 * error output. A Docker helper called with any other subcommand, or none, sends the operation `other` and never the
 * subcommand's text. A process without the variable, or with one that names no listening socket, gets no answer and no
 * error.
 */

import type {HostChannel} from 'lib-host';
import {
  dataScriptPath,
  installDataScript,
  type RelayInstall,
} from '../exec/relay-script.ts';
import {IPC_VARIABLE} from './credential-relay.ts';

/**
 * The script, in CommonJS for the server's `node`; its request and answer are those of `credential-relay.ts`. A Git
 * client always ends with status 0, and sends nothing for a subcommand it doesn't have. A Docker client ends with the
 * status the host answered, and with 255 and no output when it has no variable, no socket that answers or an answer
 * that is no line of the protocol: the status of a caller the window did not start.
 */
export const RELAY_IPC_SCRIPT = `'use strict';
const net = require('net');
const TOOLS = {
  'git-credential': {get: 'fill', store: 'approve', erase: 'reject'},
  'docker-credential': {get: 'get', store: 'store', erase: 'erase', list: 'list'},
};
const tool = process.argv[2];
const operations = Object.prototype.hasOwnProperty.call(TOOLS, tool) ? TOOLS[tool] : {};
const docker = tool === 'docker-credential';
const other = docker ? 'other' : undefined;
const operation = Object.prototype.hasOwnProperty.call(operations, process.argv[3]) ? operations[process.argv[3]] : other;
const failure = docker ? 255 : 0;
const path = process.env.${IPC_VARIABLE};
if (operation === undefined || !path) process.exit(failure);
const chunks = [];
process.stdin.on('data', chunk => chunks.push(chunk));
process.stdin.on('end', () => {
  const socket = net.connect(path);
  let answer = '';
  socket.on('connect', () => {
    socket.write(JSON.stringify({tool: tool, operation: operation, input: Buffer.concat(chunks).toString('utf8')}) + '\\n');
  });
  socket.on('data', data => { answer += data; });
  socket.on('error', () => process.exit(failure));
  socket.on('close', () => {
    try {
      const parsed = JSON.parse(answer);
      if (typeof parsed.stdout === 'string') process.stdout.write(parsed.stdout);
      if (typeof parsed.stderr === 'string') process.stderr.write(parsed.stderr);
      if (docker) process.exitCode = Number.isInteger(parsed.status) ? parsed.status : failure;
    } catch (error) {
      process.exitCode = failure;
    }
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
