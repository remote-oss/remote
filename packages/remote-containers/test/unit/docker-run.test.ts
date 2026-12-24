import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {runDockerOf} from '../../src/shutdown/docker-run.ts';

const ENGINE = {dockerPath: process.execPath, environment: {}};

describe('the shutdown helper’s bounded docker run (card #6085)', () => {
  it('F-0417 POST-1: a run that hangs is killed at its bound and resolves as timed out, within a few seconds', async () => {
    const outcome = await Promise.race([
      runDockerOf(execFile, 300)(ENGINE, ['-e', 'setTimeout(() => {}, 60000)']),
      new Promise<'hung'>(resolve => {
        setTimeout(() => {
          resolve('hung');
        }, 5000).unref();
      }),
    ]);
    deepStrictEqual(outcome, {status: undefined, stdout: '', timedOut: true});
  });

  it('F-0417 POST-1: a quick run resolves its status and output with no timedOut, and a failing one its status', async () => {
    const run = runDockerOf(execFile, 5000);
    deepStrictEqual(
      [
        await run(ENGINE, ['-e', 'process.stdout.write("x")']),
        await run(ENGINE, ['-e', 'process.exit(3)']),
      ],
      [
        {status: 0, stdout: 'x'},
        {status: 3, stdout: ''},
      ],
    );
  });
});
