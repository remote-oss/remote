import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {EngineHost} from '../../src/engine/engine-host.ts';
import {exploredFacts} from '../../src/volumes/explored-content.ts';

/** `exploredFacts` over an engine whose one answer is `answer`, with the calls it saw and the lines it logged. */
async function readOver(answer: Awaited<ReturnType<EngineHost['run']>>) {
  const calls: string[][] = [];
  const sink = new MemorySink();
  const engine: Pick<EngineHost, 'run'> = {
    run: argv => {
      calls.push([...argv]);
      return Promise.resolve(answer);
    },
  };
  const facts = await exploredFacts(
    {
      engine,
      options: {cancellation: new AbortController().signal},
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    'c1',
  );
  return {facts, calls, lines: sink.lines.map(line => line.message)};
}

const RAN_OUTCOME = {kind: 'ran' as const, stderr: ''};

describe('what an explored volume holds (card #5810, F-0504 AC-12, AC-13)', () => {
  it('F-0504 AC-12: a listing of nothing is an empty volume, read with ls -A as an argument array', async () => {
    const read = await readOver({...RAN_OUTCOME, status: 0, stdout: '\n'});
    deepStrictEqual(read, {
      facts: {kind: 'explore', empty: true},
      calls: [['exec', 'c1', 'ls', '-A', '/volume']],
      lines: [],
    });
  });

  it('F-0504 AC-13: a listing that names anything, a hidden file too, is a volume that holds something', async () => {
    const read = await readOver({...RAN_OUTCOME, status: 0, stdout: '.git\n'});
    deepStrictEqual(read.facts, {kind: 'explore', empty: false});
  });

  it('F-0504 AC-13: a listing that failed, by status or by the engine, is none, with one line that says the label names the volume', async () => {
    const [byStatus, byEngine] = await Promise.all([
      readOver({
        ...RAN_OUTCOME,
        status: 127,
        stdout: '',
        stderr: 'ls: not found',
      }),
      readOver({kind: 'failed', detail: 'no engine'}),
    ]);
    deepStrictEqual(
      [byStatus.facts, byStatus.lines, byEngine.facts, byEngine.lines],
      [
        {kind: 'explore', empty: undefined},
        [
          "the volume's content could not be read, so its Open Recent label names it: ls: not found",
        ],
        {kind: 'explore', empty: undefined},
        [
          "the volume's content could not be read, so its Open Recent label names it: no engine",
        ],
      ],
    );
  });
});
