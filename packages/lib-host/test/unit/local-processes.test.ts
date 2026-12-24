import {deepStrictEqual, throws} from 'node:assert';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {localProcesses} from '../../src/testing/local-processes.ts';

// The harness of the local channel, which is a POSIX machine's channel with no composition root of a product to build it
// (docs/architecture/l3/transport-and-server/contracts.md, H1, 2026-12-24): it reads `ps` and ends with SIGKILL, so the row runs
// on the Linux and macOS jobs.
describeHostScriptRuns(
  'the local processes of a contract harness: a running process',
  () => {
    it('ends a running process, and one that is gone is not an error', async () => {
      const child = spawn('sleep', ['30']);
      const processId = child.pid ?? 0;
      const running = await localProcesses.alive(processId);
      await localProcesses.end(processId);
      await once(child, 'exit');
      const ended = await localProcesses.alive(processId);
      await localProcesses.end(processId);
      deepStrictEqual([running, ended], [true, false]);
    });
  },
);

describe('the local processes of a contract harness', () => {
  it('fails for an id that is no process id, which is not a process that is gone', () => {
    throws(() => localProcesses.end(Number.NaN), TypeError);
  });
});
