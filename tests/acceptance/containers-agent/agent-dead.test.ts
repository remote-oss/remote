/**
 * @fileoverview F-1003 AC-8 and, in part, AC-19 (card #4796): with SSH_AUTH_SOCK naming a socket where nothing listens, the
 * container still gets a relay socket, the terminal names it, and a list of the agent's keys fails with the communication error.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {
  RELAY_PATH,
  agentFolder,
  containerOf,
  inContainer,
  reopened,
  terminalOutput,
} from './support.ts';

describe('a dev container whose agent path has nothing listening (card #4796, F-1003)', function () {
  this.timeout(600_000);

  let folder = '';
  let name = '';
  let relayPath = '';

  before(async () => {
    folder = agentFolder('c180-dead', {remoteUser: 'node'});
    name = await reopened(folder);
    const [shown] = await terminalOutput(
      name,
      'c180-dead-path',
      `printf '%s\\n' "$SSH_AUTH_SOCK"`,
    );
    relayPath = shown ?? '';
  });

  after(async () => {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder).catch(() => undefined);
  });

  it('F-1003 AC-8 (c180-agent-dead-file): with nothing listening at the agent path, the relay socket (BR-8’s path) in the relay host’s folder is a socket owned by the remote user, and it is SSH_AUTH_SOCK in two terminals', async () => {
    const container = await containerOf(folder);
    const [second] = await terminalOutput(
      name,
      'c180-dead-second',
      `printf '%s\\n' "$SSH_AUTH_SOCK"`,
    );
    const owner = await inContainer(
      container,
      'root',
      `stat -c '%F %U' ${relayPath}`,
    );
    const [remoteUser] = await terminalOutput(name, 'c180-dead-user', 'id -un');
    deepStrictEqual(
      [RELAY_PATH.test(relayPath), second === relayPath, owner],
      [true, true, `socket ${remoteUser ?? ''}`],
    );
  });

  it('F-1003 AC-19 (c180-agent-dead-list-part): ssh-add -l in the terminal fails with the communication error, not the missing-connection one', async () => {
    deepStrictEqual(
      await terminalOutput(name, 'c180-dead-list', 'ssh-add -l'),
      [
        'error fetching identities: communication with agent failed',
        'c180-dead-list-end:1',
      ],
    );
  });
});
