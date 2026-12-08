/**
 * @fileoverview F-1003 AC-1, AC-2, AC-3, AC-5 and AC-20 (card #4796): with the run's agent reachable from the editor's
 * process, the terminals of a dev container have a relay socket that shows the live state of that agent.
 */

import {deepStrictEqual, match} from 'node:assert';
import path from 'node:path';
import {
  agentAdd,
  agentClear,
  closeWindow,
  containersLog,
  fingerprintOf,
  newKeyPair,
  variable,
} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {gitSshServer, withClientKey} from '../windows/git-ssh-server.ts';
import {
  RELAY_PATH,
  agentFolder,
  containerOf,
  inContainer,
  reopened,
  terminalOutput,
} from './support.ts';

describe('a dev container with the run’s agent reachable (card #4796, F-1003)', function () {
  this.timeout(900_000);

  let folder = '';
  let name = '';
  let relayPath = '';

  before(async () => {
    await agentClear();
    folder = agentFolder('c180-agent');
    name = await reopened(folder);
  });

  after(async () => {
    await agentClear().catch(() => undefined);
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder).catch(() => undefined);
  });

  it('F-1003 AC-1 (c180-agent-path): a terminal of the container has SSH_AUTH_SOCK set to a container-local relay socket path', async () => {
    const [shown] = await terminalOutput(
      name,
      'c180-path',
      `printf '%s\\n' "$SSH_AUTH_SOCK"`,
    );
    match(shown ?? '', RELAY_PATH);
    relayPath = shown ?? '';
  });

  it('F-1003 AC-5 (c180-agent-empty): ssh-add -l in the terminal of an agent that holds no identity says so, rather than failing to connect', async () => {
    deepStrictEqual(await terminalOutput(name, 'c180-empty', 'ssh-add -l'), [
      'The agent has no identities.',
      'c180-empty-end:1',
    ]);
  });

  it('F-1003 AC-2 (c180-agent-live): ssh-add -l in a terminal opened before the key was added reports the key an agent got after the container was created', async () => {
    const key = path.join(variable('HARNESS_RUN_FOLDER'), 'c180-agent-key');
    await newKeyPair(key);
    await agentAdd(key, {confirm: false});
    const lines = await terminalOutput(name, 'c180-live', 'ssh-add -l');
    const fingerprint = await fingerprintOf(key);
    deepStrictEqual(
      [lines.some(line => line.includes(fingerprint)), lines.at(-1)],
      [true, 'c180-live-end:0'],
    );
    await agentClear();
  });

  it('F-1003 AC-20 (c180-agent-log): the Dev Containers log says the container’s socket is forwarded to the run’s agent, naming both paths', () => {
    deepStrictEqual(
      containersLog().includes(
        `ssh-agent: SSH_AUTH_SOCK in container (${relayPath}) forwarded to local host (${variable('HARNESS_AGENT_SOCKET')}).`,
      ),
      true,
    );
  });

  it('F-1003 AC-3 (c180-agent-ssh-part): a plain ssh in the container to a reachable sshd authenticates with only the forwarded agent, and the container holds no private key file', async () => {
    const server = await gitSshServer();
    try {
      const address = server.scpUrlFor('x').split(':')[0] ?? '';
      const lines = await withClientKey(server, () =>
        terminalOutput(
          name,
          'c180-ssh',
          `ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR ${address}`,
        ),
      );
      const keyFiles = await inContainer(
        await containerOf(folder),
        'root',
        'ls /root/.ssh /home/*/.ssh 2>/dev/null | grep -c "^id_" || true',
      );
      deepStrictEqual(
        [
          lines.some(line => line.includes('Permission denied')),
          lines.some(line =>
            line.includes('Interactive git shell is not enabled'),
          ),
          keyFiles,
        ],
        [false, true, '0'],
      );
    } finally {
      await server.stop();
    }
  });
});
