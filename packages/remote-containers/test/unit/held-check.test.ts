import {deepStrictEqual} from 'node:assert';
import type {HeldConnection} from '../../src/connect/connector.ts';
import type {EngineHost} from '../../src/engine/engine-host.ts';
import {heldCheckDependencies} from '../../src/engine/held-check.ts';
import type {PreflightDependencies} from '../../src/engine/preflight.ts';

const IDLE_ENGINE: EngineHost = {
  run: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
  spawn: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
};

const LOCAL = {
  engineFor: () => IDLE_ENGINE,
  dockerPath: () => 'local-docker',
  remote: {remoteName: () => 'dev-container'},
} as unknown as PreflightDependencies;

const HELD_ENGINE: EngineHost = {
  run: () => Promise.resolve({kind: 'failed', detail: 'held'}),
  spawn: () => Promise.resolve({kind: 'failed', detail: 'held'}),
};

function heldOf(
  engineHost: HeldConnection['engineHost'],
  podWindow?: true,
): HeldConnection {
  return {
    containerId: 'held',
    hostPath: '/held',
    remoteWorkspaceFolder: '/workspaces/held',
    engine: HELD_ENGINE,
    shell: HELD_ENGINE,
    dockerPath: '/host/docker',
    engineHost,
    remoteUser: 'root',
    configFile: '/held/devcontainer.json',
    created: false,
    ...(podWindow === undefined ? {} : {podWindow}),
  };
}

describe('the first check of a window that holds a connection (card #4979, brief-remote-ssh-engines §3)', () => {
  it('brief-remote-ssh-engines §3: no connection, a pod window and an engine on this machine each give this machine’s dependencies themselves', () => {
    deepStrictEqual(
      [
        heldCheckDependencies(LOCAL, undefined) === LOCAL,
        heldCheckDependencies(LOCAL, heldOf('ssh', true)) === LOCAL,
        heldCheckDependencies(LOCAL, heldOf('local')) === LOCAL,
      ],
      [true, true, true],
    );
  });

  it('brief-remote-ssh-engines §3: a connection made on an SSH host or in a distro gives its engine and its program to the check, and where it runs, and leaves the window’s remote alone', () => {
    const results = (['ssh', 'distro'] as const).map(engineHost => {
      const dependencies = heldCheckDependencies(LOCAL, heldOf(engineHost));
      return [
        dependencies.engineFor('anything') === HELD_ENGINE,
        dependencies.dockerPath(),
        dependencies.checkHost,
        dependencies.remote === LOCAL.remote,
      ];
    });
    deepStrictEqual(
      [...results, LOCAL.dockerPath()],
      [
        [true, '/host/docker', 'remote', true],
        [true, '/host/docker', 'distro', true],
        'local-docker',
      ],
    );
  });
});
