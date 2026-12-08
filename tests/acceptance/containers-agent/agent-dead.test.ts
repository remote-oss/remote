/**
 * @fileoverview F-1003 AC-8 and AC-19 (card #4796): with SSH_AUTH_SOCK naming a socket where nothing listens, the
 * container still gets a relay socket, the terminal names it, and the user is told the agent could not be reached.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, variable} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {notificationsSettled} from '../windows/renderer.ts';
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
    folder = agentFolder('c180-dead');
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

  it('F-1003 AC-8 (c180-agent-dead-file): the terminal’s SSH_AUTH_SOCK is a /tmp/vscode-ssh-auth-<uuid>.sock file in the container, owned by the remote user', async () => {
    const container = await containerOf(folder);
    const owner = await inContainer(
      container,
      'root',
      `stat -c '%U' ${relayPath}`,
    );
    const remoteUser = await inContainer(container, 'root', 'id -un');
    deepStrictEqual([RELAY_PATH.test(relayPath), owner], [true, remoteUser]);
  });

  it('F-1003 AC-19 (c180-agent-dead-notice): one info notification says the agent at the run’s dead path could not be reached, and ssh-add -l fails with the communication error', async () => {
    const dead = `${variable('HARNESS_RUN_FOLDER')}/dead-agent.sock`;
    const listed = await terminalOutput(name, 'c180-dead-list', 'ssh-add -l');
    const shown = (await notificationsSettled(name)).filter(text =>
      text.includes('Could not connect to ssh-agent'),
    );
    deepStrictEqual(
      [shown.length, shown[0]?.includes(dead), listed],
      [
        1,
        true,
        [
          'error fetching identities: communication with agent failed',
          'c180-dead-list-end:2',
        ],
      ],
    );
  });
});
