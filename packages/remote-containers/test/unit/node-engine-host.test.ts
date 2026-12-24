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

  /** What `spawn` was given as its options for a run that names `workingDirectory`, started with `placement`. */
  async function optionsOf(
    workingDirectory: string | undefined,
    placement?: {platform: NodeJS.Platform; temporary: string},
  ): Promise<Record<string, unknown>> {
    let seen: Record<string, unknown> = {};
    const capturing = ((
      program: string,
      argumentList: string[],
      given: object,
    ) => {
      seen = {...given};
      throw new Error('stop');
    }) as unknown as typeof spawn;
    await nodeEngineHost('docker', capturing, placement).run(
      ['version'],
      {kind: 'none'},
      {
        cancellation: new AbortController().signal,
        ...(workingDirectory === undefined ? {} : {workingDirectory}),
      },
    );
    return seen;
  }

  it('F-0413 AC-67: a run that names a working directory starts in it, and one that names none starts where the editor is', async () => {
    const named = await optionsOf('/w');
    const none = await optionsOf(undefined);
    deepStrictEqual([named.cwd, 'cwd' in none], ['/w', false]);
  });

  it('F-0413 AC-67: on Windows a folder the system cannot start a process in is replaced by the temporary folder, and one it can is kept', async () => {
    const windows = {platform: 'win32', temporary: 'C:\\Temp'} as const;
    const trimmed = await optionsOf('C:\\work\\dir.', windows);
    const long = await optionsOf(`C:\\${'a'.repeat(300)}`, windows);
    const fine = await optionsOf('C:\\work\\dir', windows);
    const linux = await optionsOf('/w', {platform: 'linux', temporary: '/tmp'});
    deepStrictEqual(
      [trimmed.cwd, long.cwd, fine.cwd, linux.cwd],
      ['C:\\Temp', 'C:\\Temp', 'C:\\work\\dir', '/w'],
    );
  });
});
