/**
 * @fileoverview F-1003 AC-12 (card #4879): a window closed and the same folder reopened without a rebuild gets a new
 * relay socket, and the previous connection's socket file stays on the container's disk.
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

describe('a dev container reopened without a rebuild (card #4879, F-1003)', function () {
  this.timeout(900_000);

  it('F-1003 AC-12 (c180-agent-reconnect): after the window is closed and the folder reopened, a terminal has a new relay socket and the previous one is still a socket on the container’s disk', async () => {
    const folder = agentFolder('c180-reconnect');
    const first = await reopened(folder);
    let second = '';
    try {
      const [previous] = await terminalOutput(
        first,
        'c180-before',
        `printf '%s\\n' "$SSH_AUTH_SOCK"`,
      );
      const container = await containerOf(folder);
      await closeWindow(first);
      second = await reopened(folder);
      const [current] = await terminalOutput(
        second,
        'c180-after',
        `printf '%s\\n' "$SSH_AUTH_SOCK"`,
      );
      deepStrictEqual(
        [
          RELAY_PATH.test(previous ?? ''),
          RELAY_PATH.test(current ?? ''),
          current !== previous,
          await containerOf(folder),
          await inContainer(
            container,
            'root',
            `stat -c '%F' ${previous ?? ''}`,
          ),
        ],
        [true, true, true, container, 'socket'],
      );
    } finally {
      await closeWindow(first).catch(() => undefined);
      if (second !== '') {
        await closeWindow(second).catch(() => undefined);
      }
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
