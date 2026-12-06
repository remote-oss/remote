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
  options: {existsRejects?: boolean} = {},
) {
  const calls: string[] = [];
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
      return options.existsRejects === true
        ? Promise.reject(new Error('no remote'))
        : Promise.resolve(present.includes(address.slice(BASE.length)));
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
      'open .devcontainer/devcontainer.json',
      'notice',
    ]);
  });

  it('F-0410 AC-16: a repository whose configuration is the root file opens that one', async () => {
    const scene = sceneOf(['.devcontainer.json']);
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'exists .devcontainer.json',
      'open .devcontainer.json',
      'notice',
    ]);
  });

  it('a repository with no configuration file opens nothing, says so in the log, and shows the notice', async () => {
    const scene = sceneOf([]);
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.some(call => call.startsWith('open')),
        scene.calls.at(-1),
        scene.sink.lines.some(record =>
          record.message.includes('no configuration file'),
        ),
      ],
      [false, 'notice', true],
    );
  });

  it('a remote that cannot be read is a warning, never an error shown, and the notice still shows', async () => {
    const scene = sceneOf([], {existsRejects: true});
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.at(-1),
        scene.sink.lines.some(
          record =>
            record.level === 'warn' && record.message.includes('no remote'),
        ),
      ],
      ['notice', true],
    );
  });
});
