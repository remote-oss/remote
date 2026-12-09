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
  options: {
    existsRejects?: number;
    /** The log left for the volume; none when none was left. */
    log?: string;
    /** The local files that exist. */
    logsPresent?: readonly string[];
    /** What taking the log throws, and what opening it rejects with. */
    takeThrows?: unknown;
    openLogRejects?: unknown;
  } = {},
) {
  const calls: string[] = [];
  let left = options.log;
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
    takeLog: () => {
      if (options.takeThrows !== undefined) {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the row feeds a throw that is not an Error
        throw options.takeThrows;
      }
      const taken = left;
      left = undefined;
      return taken;
    },
    logExists: file => {
      calls.push(`exists log ${file}`);
      return Promise.resolve(options.logsPresent?.includes(file) === true);
    },
    openLog: file => {
      calls.push(`open log ${file}`);
      return options.openLogRejects === undefined
        ? Promise.resolve()
        : // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
          Promise.reject(options.openLogRejects);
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

  it('F-0410 AC-16: the failed attempt’s log opens beside the configuration, after it, and the notice does not wait for it', async () => {
    const log = '/logs/dev-containers-attempt-1.log';
    const scene = sceneOf(['.devcontainer/devcontainer.json'], {
      log,
      logsPresent: [log],
    });
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'notice',
      'open .devcontainer/devcontainer.json',
      `exists log ${log}`,
      `open log ${log}`,
    ]);
  });

  it('F-0410 AC-16: the log is taken once, so the window’s reload opens it no more, and the configuration still opens', async () => {
    const log = '/logs/dev-containers-attempt-1.log';
    const scene = sceneOf(['.devcontainer/devcontainer.json'], {
      log,
      logsPresent: [log],
    });
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    scene.calls.length = 0;
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(scene.calls, [
      'exists .devcontainer/devcontainer.json',
      'notice',
      'open .devcontainer/devcontainer.json',
    ]);
  });

  it('F-0410 AC-16: the log opens even when the repository has no configuration file', async () => {
    const log = '/logs/dev-containers-attempt-1.log';
    const scene = sceneOf([], {log, logsPresent: [log]});
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.includes(`open log ${log}`),
        scene.calls.some(call => call.startsWith('open .devcontainer')),
      ],
      [true, false],
    );
  });

  it('F-0410 AC-16: a log whose file is gone opens nothing more, and the configuration and the notice are as before', async () => {
    const scene = sceneOf(['.devcontainer/devcontainer.json'], {
      log: '/logs/gone.log',
    });
    await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
    deepStrictEqual(
      [
        scene.calls.some(call => call.startsWith('open log')),
        scene.calls.includes('open .devcontainer/devcontainer.json'),
        scene.calls.includes('notice'),
      ],
      [false, true, true],
    );
  });

  it('F-0410 AC-16: a log that cannot be opened is a warning and the notice still shows, whether it rejects with an Error or a text', async () => {
    const log = '/logs/dev-containers-attempt-1.log';
    const seen: Array<[string[], boolean]> = [];
    for (const openLogRejects of [new Error('no editor'), 'busy']) {
      const scene = sceneOf(['.devcontainer/devcontainer.json'], {
        log,
        logsPresent: [log],
        openLogRejects,
      });
      await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
      seen.push([
        scene.sink.lines.map(record => `${record.level}: ${record.message}`),
        scene.calls.includes('notice'),
      ]);
    }
    deepStrictEqual(seen, [
      [['warn: the log of the attempt could not be opened: no editor'], true],
      [['warn: the log of the attempt could not be opened: busy'], true],
    ]);
  });

  it('F-0410 AC-16: a left log that cannot be read is a warning, and the window opens the configuration and shows the notice without it', async () => {
    const seen: Array<[string[], boolean[]]> = [];
    for (const takeThrows of [new Error('unreadable'), 'locked']) {
      const scene = sceneOf(['.devcontainer/devcontainer.json'], {takeThrows});
      await recoveryWindowConnected(scene.ports, 'dev-container+7b7d', TARGET);
      seen.push([
        scene.sink.lines.map(record => `${record.level}: ${record.message}`),
        [
          scene.calls.includes('open .devcontainer/devcontainer.json'),
          scene.calls.includes('notice'),
          scene.calls.some(call => call.includes('log ')),
        ],
      ]);
    }
    deepStrictEqual(seen, [
      [
        ['warn: the log of the attempt could not be read: unreadable'],
        [true, true, false],
      ],
      [
        ['warn: the log of the attempt could not be read: locked'],
        [true, true, false],
      ],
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
