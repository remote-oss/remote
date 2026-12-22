import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  existingVolumes,
  fillTemplateVolume,
  type TemplateVolumeOutcome,
} from '../../src/volumes/template-volume.ts';
import {
  type EngineScript,
  exited,
  scriptedEngine,
} from './engine-script.fixture.ts';

/** The short form of a call: a tool check by its tool, any other call by its first two words. */
function shortOf(argv: readonly string[]): string {
  const script = argv.at(-2) ?? '';
  return argv[0] === 'exec' && script.includes('command -v')
    ? `tool ${String(argv.at(-1))}`
    : argv.slice(0, 2).join(' ');
}

/** What the creation did over an engine that answers by `script`: its outcome, the calls made, each whole, and the log. */
async function sceneOf(script: EngineScript = () => undefined): Promise<{
  outcome: TemplateVolumeOutcome;
  calls: string[];
  argv: string[][];
  log: string[];
}> {
  const sink = new MemorySink();
  const argv: string[][] = [];
  const scripted = scriptedEngine(
    call => {
      argv.push([...call]);
      return shortOf(call);
    },
    script,
    short => (short === 'run --detach' ? 'boot1\n' : ''),
  );
  const outcome = await fillTemplateVolume(
    {
      ...scripted,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      settings: () => ({
        image: '',
        pull: false,
        socketPath: '/var/run/docker.sock',
      }),
      buildContext: () =>
        Promise.resolve({folder: '/ctx', dispose: () => Promise.resolve()}),
    },
    'alpine',
    '/scratch/new-container-1',
  );
  return {
    outcome,
    calls: scripted.calls,
    argv,
    log: sink.lines.map(line => line.message),
  };
}

describe('the creation of the volume of a new dev container (F-0806, card #1979)', () => {
  it('F-0806 BR-10, §9: a volume that does not exist is created with the one label, the scratch folder is copied into /workspaces/<name>, and the container goes', async () => {
    const scene = await sceneOf(short =>
      short === 'volume inspect' ? exited(1) : undefined,
    );
    deepStrictEqual(
      [
        scene.outcome,
        scene.calls.filter(call => !call.startsWith('tool')),
        scene.argv.find(call => call[1] === 'create'),
        scene.argv.find(call => call[0] === 'cp'),
        scene.argv.at(-1),
      ],
      [
        {kind: 'filled'},
        [
          'volume inspect',
          'volume create',
          'build --tag',
          'run --detach',
          'cp --',
          'rm --force',
        ],
        [
          'volume',
          'create',
          '--label',
          'dev.container.volume=true',
          '--',
          'alpine',
        ],
        ['cp', '--', '/scratch/new-container-1/.', 'boot1:/workspaces/alpine'],
        ['rm', '--force', '--', 'boot1'],
      ],
    );
  });

  it('F-0806 §9: a volume that exists is not created again', async () => {
    const scene = await sceneOf();
    deepStrictEqual(
      [scene.outcome, scene.calls.includes('volume create')],
      [{kind: 'filled'}, false],
    );
  });

  it('F-0806 BR-10: a copy that fails says why, and the container is removed all the same', async () => {
    const scene = await sceneOf(short =>
      short === 'cp --' ? exited(1, '', 'no space left') : undefined,
    );
    deepStrictEqual(
      [scene.outcome, scene.calls.at(-1)],
      [{kind: 'failed', detail: 'no space left'}, 'rm --force'],
    );
  });

  it('F-0806 BR-10: a container that can’t be removed is logged, and the volume is still filled', async () => {
    const scene = await sceneOf(short =>
      short === 'rm --force' ? exited(1, '', 'busy') : undefined,
    );
    deepStrictEqual(
      [scene.outcome, scene.log.at(-1)],
      [{kind: 'filled'}, 'the bootstrap container could not be removed: busy'],
    );
  });

  it('F-0806 BR-10: an engine that can’t start the bootstrap, or a bootstrap without a tool, fails before any copy', async () => {
    const scenes = await Promise.all([
      sceneOf(short =>
        short === 'build --tag' ? exited(1, '', 'no space') : undefined,
      ),
      sceneOf(short => (short === 'tool git' ? exited(1) : undefined)),
    ]);
    deepStrictEqual(
      scenes.map(scene => [scene.outcome, scene.calls.includes('cp --')]),
      [
        [{kind: 'failed', detail: 'no space'}, false],
        [
          {
            kind: 'failed',
            detail: 'the bootstrap container lacks a tool (S345)',
          },
          false,
        ],
      ],
    );
  });

  it('F-0806 BR-2: the names of the volumes are what the daemon lists, and none when it can’t be asked', async () => {
    const listed = scriptedEngine(
      () => 'ls',
      () => exited(0, 'alpine\nalpine-2\n\nvscode\n'),
    );
    const refused = scriptedEngine(
      () => 'ls',
      () => exited(1),
    );
    deepStrictEqual(
      [await existingVolumes(listed), await existingVolumes(refused)],
      [new Set(['alpine', 'alpine-2', 'vscode']), new Set()],
    );
  });
});
