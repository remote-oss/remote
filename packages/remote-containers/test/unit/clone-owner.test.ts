import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {handCloneTo} from '../../src/volumes/clone-owner.ts';
import {fakeEngine} from './fake-engine.ts';

describe('the owner of a volume clone (F-0701 BR-19)', () => {
  it('a folder that is not in /workspaces gives only itself, with its links left alone, and a numeric user is passed after --', async () => {
    const engine = fakeEngine();
    engine.answer = {kind: 'ran', status: 0, stdout: '1000\n', stderr: ''};
    const sink = new MemorySink();
    await handCloneTo(
      {
        engine,
        options: {cancellation: new AbortController().signal},
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
      },
      'c1',
      '1000',
      '/data/clone',
    );
    deepStrictEqual(engine.runs, [
      ['exec', '-u', 'root', 'c1', 'id', '-u', '--', '1000'],
      ['exec', '-u', 'root', 'c1', 'id', '-g', '--', '1000'],
      [
        'exec',
        '-u',
        'root',
        'c1',
        'chown',
        '-hR',
        '1000:1000',
        '--',
        '/data/clone',
      ],
    ]);
  });

  it('an id that is no number is a failure to read it, and nothing is changed', async () => {
    const engine = fakeEngine();
    engine.answer = {
      kind: 'ran',
      status: 0,
      stdout: 'no such user\n',
      stderr: '',
    };
    const sink = new MemorySink();
    await handCloneTo(
      {
        engine,
        options: {cancellation: new AbortController().signal},
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
      },
      'c1',
      'node',
      '/workspaces/r',
    );
    deepStrictEqual(
      [engine.runs.length, sink.lines.map(line => line.message)],
      [
        1,
        [
          'the owner of /workspaces/r was not changed: the ids of node could not be read: the id is "no such user"',
        ],
      ],
    );
  });
});
