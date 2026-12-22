import {deepStrictEqual} from 'node:assert';
import type {spawn} from 'node:child_process';
import {firstCheckOutcomeOf} from '../../src/engine/check-outcome.ts';
import {nodeEngineHost} from '../../src/engine/node-engine-host.ts';

/** A `child_process.spawn` that refuses at once, as Node does for a `.cmd` or `.bat` file started without a shell on Windows. */
const refusing = (() => {
  throw Object.assign(new Error('spawn EINVAL'), {code: 'EINVAL'});
}) as unknown as typeof spawn;

describe('the Docker CLI over child_process.spawn', () => {
  it('F-0201: a dockerPath the platform refuses to start, such as a .cmd file on Windows, fails the query and the first check ends in the engine error, not a wait', async () => {
    const dockerPath = 'C:\\Users\\u\\tools\\docker.cmd';
    const outcome = await nodeEngineHost(dockerPath, refusing).run(
      ['version'],
      {kind: 'none'},
      {cancellation: new AbortController().signal},
    );
    deepStrictEqual(
      [
        outcome,
        firstCheckOutcomeOf(
          {kind: 'spawn', file: dockerPath, written: dockerPath},
          [
            outcome.kind === 'failed'
              ? outcome
              : {kind: 'failed', detail: 'ran'},
          ],
        ),
      ],
      [{kind: 'failed', detail: 'spawn EINVAL'}, 'engineError'],
    );
  });
});
