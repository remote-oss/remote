/**
 * @fileoverview F-1003 AC-1, AC-2, AC-3, AC-5 and AC-20 (card #4796): with the run's agent reachable from the editor's
 * process, the terminals of a dev container have a relay socket that shows the live state of that agent.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {redact} from 'lib-log';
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

const execFileAsync = promisify(execFile);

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

  it('F-1003 AC-1 (c180-agent-path-part): two terminals of the container reached by reopening the folder have the same container-local relay socket path as SSH_AUTH_SOCK', async () => {
    const [shown] = await terminalOutput(
      name,
      'c180-path',
      `printf '%s\\n' "$SSH_AUTH_SOCK"`,
    );
    const [again] = await terminalOutput(
      name,
      'c180-path-again',
      `printf '%s\\n' "$SSH_AUTH_SOCK"`,
    );
    relayPath = shown ?? '';
    deepStrictEqual([RELAY_PATH.test(relayPath), again], [true, relayPath]);
  });

  it('F-1003 AC-5 (c180-agent-empty): ssh-add -l in the terminal of an agent that holds no identity says so, rather than failing to connect', async () => {
    deepStrictEqual(await terminalOutput(name, 'c180-empty', 'ssh-add -l'), [
      'The agent has no identities.',
      'c180-empty-end:1',
    ]);
  });

  it('F-1003 AC-2 (c180-agent-live): ssh-add -l in a terminal reports a key the agent got after the container was created', async () => {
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
      containersLog().filter(line =>
        line.startsWith('ssh-agent: SSH_AUTH_SOCK in container'),
      ),
      [
        `ssh-agent: SSH_AUTH_SOCK in container (${relayPath}) forwarded to local host (${redact(variable('HARNESS_AGENT_SOCKET'), [])}).`,
      ],
    );
  });

  it('F-1003 AC-3 (c180-agent-ssh): a plain ssh in the container to a reachable sshd authenticates with only the forwarded agent, which holds a passphrase-protected key, and the container holds no private key file', async () => {
    const server = await gitSshServer({passphrase: true});
    try {
      const address = server.scpUrlFor('x').split(':')[0] ?? '';
      await inContainer(
        await containerOf(folder),
        'root',
        `printf '%s\\n' '${server.knownHostsLine}' > /tmp/c180-known-hosts`,
      );
      const lines = await withClientKey(server, () =>
        terminalOutput(
          name,
          'c180-ssh',
          `ssh -o UserKnownHostsFile=/tmp/c180-known-hosts -o BatchMode=yes -o LogLevel=ERROR ${address}`,
        ),
      );
      const keyFiles = await inContainer(
        await containerOf(folder),
        'root',
        'ls /root/.ssh /home/*/.ssh 2>/dev/null | grep -c "^id_" || true',
      );
      const keyNeedsPassphrase = await execFileAsync('ssh-keygen', [
        '-y',
        '-P',
        '',
        '-f',
        server.clientKeyFile,
      ]).then(
        () => false,
        () => true,
      );
      deepStrictEqual(
        [
          keyNeedsPassphrase,
          lines.some(line => line.includes('Permission denied')),
          lines.some(line =>
            line.includes('Interactive git shell is not enabled'),
          ),
          keyFiles,
        ],
        [true, false, true, '0'],
      );
    } finally {
      await server.stop();
    }
  });
});
