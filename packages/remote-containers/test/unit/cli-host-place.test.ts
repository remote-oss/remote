import {deepStrictEqual} from 'node:assert';
import {createWslRunner} from 'lib-wsl';
import {fakeWsl} from 'lib-wsl/testing/fake-wsl';
import {cliBridgeOf} from '../../src/cli/cli-bridge.ts';
import {BUILT_IN_BOOTSTRAP_CLI} from '../../src/cli/cli-paths.ts';
import {containerCliHost} from '../../src/cli/container-cli-host.ts';
import {execServerCliHost} from '../../src/cli/exec-server-cli-host.ts';
import {nodeCliHost} from '../../src/cli/node-cli-host.ts';
import {wslCliHost} from '../../src/cli/wsl-cli-host.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';
import {fakeSystem} from './cli-system.fixture.ts';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {createLogger} from 'lib-log';

describe('where each CLI host runs the CLI (card #6023)', () => {
  it('F-0413 AC-49: only the editor’s own node runs the CLI on the client; the bootstrap container, the SSH host and the WSL distro do not', () => {
    const {ports} = fakeSystem();
    deepStrictEqual(
      {
        client: nodeCliHost(
          {...BUILT_IN_BOOTSTRAP_CLI, node: '/usr/bin/node'},
          {},
          ports,
        ).onClient,
        container: containerCliHost(
          '/usr/bin/docker',
          'c1',
          BUILT_IN_BOOTSTRAP_CLI,
          {},
          ports,
        ).onClient,
        sshHost: execServerCliHost(
          {
            spawn: () => Promise.reject(new Error('never spawned')),
            env: () => Promise.reject(new Error('never asked')),
          },
          BUILT_IN_BOOTSTRAP_CLI,
        ).onClient,
        wslDistro: wslCliHost(
          createWslRunner(fakeWsl(() => ({kind: 'exits', status: 0}))),
          'Ubuntu-24.04' as RegisteredDistro,
          BUILT_IN_BOOTSTRAP_CLI,
        ).onClient,
      },
      {client: true, container: false, sshHost: false, wslDistro: false},
    );
  });

  it('F-0413 AC-49: a bridge says where its host runs the CLI', () => {
    const sink = new MemorySink();
    const [onClient, remote] = [true, false].map(
      place =>
        cliBridgeOf(
          {onClient: place, run: () => Promise.reject(new Error('never run'))},
          {readText: () => Promise.resolve('')},
          {write: () => Promise.resolve(''), remove: () => Promise.resolve()},
          {},
          createLogger(sink, {minimumLevel: () => 'info'}),
        ).onClient,
    );
    deepStrictEqual([onClient, remote], [true, false]);
  });
});
