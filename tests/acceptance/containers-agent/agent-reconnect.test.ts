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

/**
 * What a folder with `configuration` shows after its window is closed and the folder reopened without a rebuild: the
 * relay paths before and after in the relay form and distinct, the same container, the previous path's type, and what
 * ssh-add -l says in the reconnected window against the previous path.
 */
async function reconnected(
  name: string,
  configuration: Readonly<Record<string, unknown>>,
): Promise<{
  value: unknown[];
  container: string;
}> {
  const folder = agentFolder(name, configuration);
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
    const unused = await terminalOutput(
      second,
      'c180-unused',
      `SSH_AUTH_SOCK=${previous ?? ''} ssh-add -l`,
    );
    return {
      container,
      value: [
        RELAY_PATH.test(previous ?? ''),
        RELAY_PATH.test(current ?? ''),
        current !== previous,
        await containerOf(folder),
        await inContainer(container, 'root', `stat -c '%F' ${previous ?? ''}`),
        unused,
      ],
    };
  } finally {
    await closeWindow(first).catch(() => undefined);
    if (second !== '') {
      await closeWindow(second).catch(() => undefined);
    }
    await removeContainers(folder).catch(() => undefined);
  }
}

/** What `reconnected` gives for a container that was not rebuilt, whose previous relay socket is on disk and refuses. */
function expectedAfter(container: string): unknown[] {
  return [
    true,
    true,
    true,
    container,
    'socket',
    ['Error connecting to agent: Connection refused', 'c180-unused-end:2'],
  ];
}

describe('a dev container reopened without a rebuild (card #4879, F-1003)', function () {
  this.timeout(900_000);

  it('F-1003 AC-12 (c180-agent-reconnect): after the window is closed and the folder reopened, a terminal has a new relay socket (BR-8’s path), and the previous one is still a socket on the container’s disk, present but unused: ssh-add -l against it is refused (exit 2)', async () => {
    const seen = await reconnected('c180-reconnect', {});
    deepStrictEqual(seen.value, expectedAfter(seen.container));
  });

  it('F-1003 AC-12 (c180-agent-reconnect-kept): the same with the container kept running when the window closes (shutdownAction none): the previous relay socket is a socket nothing serves, and ssh-add -l against it is refused (exit 2)', async () => {
    const seen = await reconnected('c180-reconnect-kept', {
      shutdownAction: 'none',
    });
    deepStrictEqual(seen.value, expectedAfter(seen.container));
  });
});
