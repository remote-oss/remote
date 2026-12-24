import {deepStrictEqual} from 'node:assert';
import {localExecServer} from '../../src/testing/local-exec-server.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

/** What a command of this machine needs to find the shell's tools. */
const HOST_BASE = {PATH: process.env.PATH ?? '/usr/bin:/bin'};

describe('the exec server over this machine, a program that cannot start (card #6065)', () => {
  it('a program that cannot start ends with status 1 and ends its streams, with no error left unhandled', async () => {
    const run = await localExecServer(HOST_BASE).spawn(
      '/nonexistent-program-6065',
      [],
    );
    const exit = await run.onExit;
    await run.stdout.onEnd;
    await run.stderr.onEnd;
    deepStrictEqual(exit, {status: 1});
  });
});

describeHostScriptRuns(
  'the exec server over this machine, a program that closed its input (card #6065)',
  () => {
    it('a program that closed its input before the rest was written ends as it would, with no error left unhandled', async () => {
      const run = await localExecServer(HOST_BASE).spawn('sh', [
        '-c',
        'exec <&-; sleep 0.3',
      ]);
      await new Promise(resolve => setTimeout(resolve, 100));
      run.stdin.write(new TextEncoder().encode('x'.repeat(200_000)));
      run.stdin.write(new TextEncoder().encode('y'.repeat(200_000)));
      run.stdin.end();
      deepStrictEqual(await run.onExit, {status: 0});
    });
  },
);
