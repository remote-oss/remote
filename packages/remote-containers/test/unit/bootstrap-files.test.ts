import {deepStrictEqual} from 'node:assert';
import type {
  EngineInput,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {
  bootstrapFilesOf,
  bootstrapOverrideStoreOf,
  bootstrapPlace,
} from '../../src/volumes/bootstrap-files.ts';
import type {EngineStepPorts} from '../../src/volumes/engine-step.ts';
import {exited, settled} from './engine-script.fixture.ts';

/** An engine that answers every call with `outcome`, and records each call's arguments and input. */
function recording(outcome: EngineRunOutcome): EngineStepPorts & {
  seen: Array<{argv: readonly string[]; input: EngineInput}>;
} {
  const seen: Array<{argv: readonly string[]; input: EngineInput}> = [];
  return {
    seen,
    engine: {
      run: (argv, input) => {
        seen.push({argv, input});
        return Promise.resolve(outcome);
      },
    },
    options: {cancellation: new AbortController().signal},
  };
}

describe('the bridge’s files in the bootstrap container (card containers-151)', () => {
  it('the configuration is read with cat in the container, and a read that fails rejects with the engine’s text', async () => {
    const readable = recording(exited(0, '{"name": "r"}'));
    const unreadable = recording(exited(1, '', "cat: can't open"));
    deepStrictEqual(
      [
        await bootstrapFilesOf(readable, 'c1').readText(
          '/workspaces/r/.devcontainer.json',
        ),
        readable.seen[0]?.argv,
        await settled(bootstrapFilesOf(unreadable, 'c1').readText('/x')),
      ],
      [
        '{"name": "r"}',
        ['exec', 'c1', 'cat', '/workspaces/r/.devcontainer.json'],
        "rejected: cat: can't open",
      ],
    );
  });

  it('an override is written by root alone, its text on stdin, under a random name in the container’s temporary folder', async () => {
    const engine = recording(exited(0));
    const file = await bootstrapOverrideStoreOf(engine, 'c1').write('{"a": 1}');
    deepStrictEqual(
      [/^\/tmp\/cli-overrides\/[0-9a-f]{16}\.json$/.test(file), engine.seen],
      [
        true,
        [
          {
            argv: [
              'exec',
              '--interactive',
              'c1',
              '/bin/sh',
              '-c',
              'umask 077 && mkdir -p "${0%/*}" && cat > "$0"',
              file,
            ],
            input: {kind: 'text', text: '{"a": 1}'},
          },
        ],
      ],
    );
  });

  it('a write that the container refuses or the engine can’t run rejects, and a removal is rm -f', async () => {
    const removing = recording(exited(1));
    await bootstrapOverrideStoreOf(removing, 'c1').remove(
      '/tmp/cli-overrides/a.json',
    );
    deepStrictEqual(
      [
        await settled(
          bootstrapOverrideStoreOf(recording(exited(1)), 'c1').write('x'),
        ),
        await settled(
          bootstrapOverrideStoreOf(
            recording({kind: 'failed', detail: 'ENOENT'}),
            'c1',
          ).write('x'),
        ),
        removing.seen[0]?.argv,
      ],
      [
        'rejected: the override file could not be written in c1',
        'rejected: the override file could not be written in c1',
        ['exec', 'c1', 'rm', '-f', '/tmp/cli-overrides/a.json'],
      ],
    );
  });

  it('F-0413 6.4a (c6013-place): a file is written with the bytes of a local file on stdin, its folder made, and executable only when asked; a write that fails rejects', async () => {
    const plain = recording(exited(0));
    const marked = recording(exited(0));
    await bootstrapPlace(plain, 'c1', '/tmp/a/b.txt', '/host/b.txt', false);
    await bootstrapPlace(marked, 'c1', '/tmp/a/run.sh', '/host/run.sh', true);
    const script =
      'mkdir -p "${0%/*}" && cat > "$0" && { [ "$1" != x ] || chmod +x "$0"; }';
    deepStrictEqual(
      [
        plain.seen,
        marked.seen,
        await settled(
          bootstrapPlace(recording(exited(1)), 'c1', '/tmp/x', 'y', false),
        ),
        await settled(
          bootstrapPlace(
            recording({kind: 'failed', detail: 'ENOENT'}),
            'c1',
            '/tmp/x',
            'y',
            false,
          ),
        ),
      ],
      [
        [
          {
            argv: [
              'exec',
              '--interactive',
              'c1',
              '/bin/sh',
              '-c',
              script,
              '/tmp/a/b.txt',
              '-',
            ],
            input: {kind: 'file', localFile: '/host/b.txt'},
          },
        ],
        [
          {
            argv: [
              'exec',
              '--interactive',
              'c1',
              '/bin/sh',
              '-c',
              script,
              '/tmp/a/run.sh',
              'x',
            ],
            input: {kind: 'file', localFile: '/host/run.sh'},
          },
        ],
        'rejected: /tmp/x could not be written in c1',
        'rejected: /tmp/x could not be written in c1',
      ],
    );
  });
});
