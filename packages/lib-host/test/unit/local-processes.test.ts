import {deepStrictEqual, throws} from 'node:assert';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {localProcesses} from '../../src/testing/local-processes.ts';

describe('the local processes of a contract harness', () => {
  // The harness of a `posixShell` channel (ADR-0013 §2), which reads `ps` and ends with SIGKILL: a Windows host is a `powershell` channel, and the
  // users of this module run only where `/bin/sh` exists, so the row runs on the Linux and macOS jobs.
  (process.platform === 'win32' ? it.skip : it)(
    'ends a running process, and one that is gone is not an error',
    async () => {
      const child = spawn('sleep', ['30']);
      const processId = child.pid ?? 0;
      const running = await localProcesses.alive(processId);
      await localProcesses.end(processId);
      await once(child, 'exit');
      const ended = await localProcesses.alive(processId);
      await localProcesses.end(processId);
      deepStrictEqual([running, ended], [true, false]);
    },
  );

  it('fails for an id that is no process id, which is not a process that is gone', () => {
    throws(() => localProcesses.end(Number.NaN), TypeError);
  });
});
