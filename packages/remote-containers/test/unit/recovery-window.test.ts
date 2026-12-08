import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type RecoveryWindowPorts,
  recoveryWindowConnected,
} from '../../src/volumes/recovery-window.ts';
import type {DevContainerVolume} from '../../src/volumes/volume-payload.ts';

const TARGET: DevContainerVolume = {
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: 'data',
  folder: 'my repo',
  inspectVolume: true,
  recovery: true,
};

const BASE = 'vscode-remote://dev-container+7b7d/workspaces/my%20repo/';

/** A window whose remote holds the files `present`; the calls are recorded in order. */
function sceneOf(
  present: readonly string[],
  options: {existsRejects?: number} = {},
) {
  const calls: string[] = [];
  let rejected = 0;
  const sink = new MemorySink();
  const ports: RecoveryWindowPorts = {
    global: {get: () => undefined, update: () => Promise.resolve()},
    show: () => {
      calls.push('notice');
      return Promise.resolve(undefined);
    },
    reopen: () => Promise.resolve(),
    exists: address => {
      calls.push(`exists ${address.slice(BASE.length)}`);
      rejected += 1;
      return rejected <= (options.existsRejects ?? 0)
        ? Promise.reject(new Error('no remote'))
        : Promise.resolve(present.includes(address.slice(BASE.length)));
    },
    wait: milliseconds => {
      calls.push(`wait ${String(milliseconds)}`);
      return Promise.resolve();
    },
    openPreview: address => {
      calls.push(`open ${address.slice(BASE.length)}`);
      return Promise.resolve();
    },
    translate: template => template,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  return {ports, calls, sink};
}

describe('the connected Recovery Container window (card #4403, F-0410 AC-16)', () => {
  it('F-0410 AC-16: the repository’s configuration opens as a preview, then the notice shows', async () => {
    const scene = sceneOf(['.devcontainer/devcontainer.json']);
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'notice',
      'open .devcontainer/devcontainer.json',
    ]);
  });

  it('F-0410 AC-16: a repository whose configuration is the root file opens that one', async () => {
    const scene = sceneOf(['.devcontainer.json']);
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'notice',
      'exists .devcontainer.json',
      'open .devcontainer.json',
    ]);
  });

  it('a repository with no configuration file opens nothing, says so in the log, and shows the notice', async () => {
    const scene = sceneOf([]);
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.some(call => call.startsWith('open')),
        scene.calls.includes('notice'),
        scene.sink.lines.some(record =>
          record.message.includes('no configuration file'),
        ),
      ],
      [false, true, true],
    );
  });

  it('a remote whose file system is not ready is asked again after two seconds until it answers, and the notice does not wait for it', async () => {
    const scene = sceneOf(['.devcontainer/devcontainer.json'], {
      existsRejects: 2,
    });
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'notice',
      'wait 2000',
      'exists .devcontainer/devcontainer.json',
      'wait 2000',
      'exists .devcontainer/devcontainer.json',
      'open .devcontainer/devcontainer.json',
    ]);
  });

  it('a remote that never answers is a warning after the last of its fifteen asks, never an error shown, and the notice still showed', async () => {
    const scene = sceneOf([], {existsRejects: 100});
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.filter(call => call.startsWith('exists')).length,
        scene.calls.filter(call => call.startsWith('wait')).length,
        scene.calls.includes('notice'),
        scene.sink.lines.some(
          record =>
            record.level === 'warn' && record.message.includes('no remote'),
        ),
      ],
      [15, 14, true, true],
    );
  });
});
