/**
 * @fileoverview F-1003 AC-4 (card #4796): with no SSH_AUTH_SOCK in the editor's environment, the terminals of a dev
 * container have none either.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {agentFolder, reopened, terminalOutput} from './support.ts';

describe('a dev container with no agent for the editor (card #4796, F-1003)', function () {
  this.timeout(600_000);

  it('F-1003 AC-4 (c180-agent-none): SSH_AUTH_SOCK is unset in two terminals of the container, and ssh-add -l fails with the message about the missing connection', async () => {
    const folder = agentFolder('c180-none');
    const name = await reopened(folder);
    try {
      const unset = await terminalOutput(
        name,
        'c180-unset',
        `printf 'sock:%s\\n' "\${SSH_AUTH_SOCK-unset}"`,
      );
      const again = await terminalOutput(
        name,
        'c180-unset-again',
        `printf 'sock:%s\\n' "\${SSH_AUTH_SOCK-unset}"`,
      );
      const listed = await terminalOutput(name, 'c180-none-list', 'ssh-add -l');
      deepStrictEqual(
        [unset, again, listed],
        [
          ['sock:unset', 'c180-unset-end:0'],
          ['sock:unset', 'c180-unset-again-end:0'],
          [
            'Could not open a connection to your authentication agent.',
            'c180-none-list-end:2',
          ],
        ],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
