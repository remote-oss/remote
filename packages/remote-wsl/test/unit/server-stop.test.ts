import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {
  SERVER_START_TIME_SCRIPT,
  SERVER_STOP_SCRIPT,
  serverStartTimeOf,
  serverStartTimeRequest,
  serverStopRequest,
  serverStopResult,
} from '../../src/proxy/server-stop.ts';

/** How a child ended: its exit status and the signal that ended it. */
interface Ending {
  status: number | null;
  signal: NodeJS.Signals | null;
}

describe('the server stop script (card #5262)', () => {
  it('the request carries the process id, the node and the start time as variables, the fixed script and the POSIX shell, and the text has none of them', () => {
    const request = serverStopRequest(
      123,
      '/x/node',
      '98765',
      new AbortController().signal,
    );
    deepStrictEqual(
      {
        environment: request.environment,
        script: request.script === SERVER_STOP_SCRIPT,
        interpreter: request.interpreter,
        textHasPid: request.script.includes('123'),
        textHasNode: request.script.includes('/x/node'),
        textHasStart: request.script.includes('98765'),
      },
      {
        environment: {
          REMOTE_OSS_SERVER_PID: '123',
          REMOTE_OSS_SERVER_NODE: '/x/node',
          REMOTE_OSS_SERVER_START: '98765',
        },
        script: true,
        interpreter: 'posixShell',
        textHasPid: false,
        textHasNode: false,
        textHasStart: false,
      },
    );
  });

  it('con6-start-time: the start-time request carries only the process id, the fixed script and the POSIX shell', () => {
    const request = serverStartTimeRequest(123, new AbortController().signal);
    deepStrictEqual(
      [
        request.environment,
        request.script === SERVER_START_TIME_SCRIPT,
        request.interpreter,
        request.script.includes('123'),
      ],
      [{REMOTE_OSS_SERVER_PID: '123'}, true, 'posixShell', false],
    );
  });

  it('con6-start-time: a start time is the first line when it is digits alone; none, an empty line or other text gives none', () => {
    deepStrictEqual(
      [
        serverStartTimeOf(['98765']),
        serverStartTimeOf([' 98765 ', 'x']),
        serverStartTimeOf(undefined),
        serverStartTimeOf([]),
        serverStartTimeOf(['']),
        serverStartTimeOf(['12a']),
      ],
      ['98765', '98765', undefined, undefined, undefined, undefined],
    );
  });

  it('an exit status means stopped, a bad pid, not ours or still running, and any other is unknown', () => {
    deepStrictEqual([0, 2, 3, 4, 1].map(serverStopResult), [
      'stopped',
      'badPid',
      'notOurs',
      'stillRunning',
      'unknown',
    ]);
  });
});

describeHostScriptRuns(
  'the server stop script, run for real (card #5262)',
  function () {
    this.timeout(10_000);
    const children: ChildProcess[] = [];
    let folder: string;
    let ourNode: string;

    beforeEach(() => {
      folder = mkdtempSync(path.join(os.tmpdir(), 'server-stop-'));
      ourNode = path.join(folder, 'node');
      copyFileSync(process.execPath, ourNode);
    });

    afterEach(() => {
      for (const child of children.splice(0)) {
        child.kill('SIGKILL');
      }
      rmSync(folder, {recursive: true, force: true});
    });

    /** Starts `program` with `argv` and holds it for the afterEach to end; it gives the child, what its end will be and when it first wrote to its standard output. */
    function started(
      program: string,
      argv: string[],
    ): {child: ChildProcess; ended: Promise<Ending>; written: Promise<void>} {
      const child = spawn(program, argv, {stdio: ['ignore', 'pipe', 'ignore']});
      children.push(child);
      const written = new Promise<void>(resolve => {
        child.stdout.once('data', () => {
          resolve();
        });
      });
      const ended = new Promise<Ending>(resolve => {
        child.on('exit', (status, signal) => {
          resolve({status, signal});
        });
      });
      return {child, ended, written};
    }

    /** Runs `script` with the variables `variables`, and gives its exit status and its standard output. */
    async function scriptRun(
      script: string,
      variables: Record<string, string>,
    ): Promise<{status: number | null; output: string}> {
      const child = spawn('/bin/sh', ['-c', script], {
        env: {PATH: process.env.PATH, ...variables},
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      children.push(child);
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      return await new Promise(resolve => {
        child.on('close', status => {
          resolve({status, output});
        });
      });
    }

    /** The start time of the process `processId` as the kernel gives it: field 22 of its stat line. */
    function startTimeOf(processId: number | undefined): string {
      const line = readFileSync(`/proc/${String(processId)}/stat`, 'utf8');
      return line.slice(line.lastIndexOf(') ') + 2).split(' ')[19] ?? '';
    }

    /**
     * Runs the stop script for the process id `processId`, the node at `node` and the start time `start` (by default the
     * process's own), and gives its exit status.
     */
    async function stopped(
      processId: string,
      node: string,
      start?: string,
    ): Promise<number | null> {
      const {status} = await scriptRun(SERVER_STOP_SCRIPT, {
        REMOTE_OSS_SERVER_PID: processId,
        REMOTE_OSS_SERVER_NODE: node,
        REMOTE_OSS_SERVER_START:
          start ??
          (/^[0-9]+$/.test(processId) && exists(Number(processId))
            ? startTimeOf(Number(processId))
            : ''),
      });
      return status;
    }

    /** Whether the process `processId` still exists. */
    function exists(processId: number | undefined): boolean {
      try {
        process.kill(processId ?? 0, 0);
        return true;
      } catch {
        return false;
      }
    }

    it('a process that runs our node is sent TERM and is gone: exit 0, ended by SIGTERM', async () => {
      const server = started(ourNode, ['-e', 'setInterval(() => {}, 1000)']);
      const status = await stopped(String(server.child.pid), ourNode);
      deepStrictEqual(
        {status, ended: (await server.ended).signal},
        {status: 0, ended: 'SIGTERM'},
      );
    });

    it('con6-start-time: a process of our node that started at another time, as a later server with a reused id does, is not signalled: exit 3, and it still runs', async () => {
      const server = started(ourNode, ['-e', 'setInterval(() => {}, 1000)']);
      const real = startTimeOf(server.child.pid);
      const status = await stopped(
        String(server.child.pid),
        ourNode,
        String(Number(real) - 1),
      );
      deepStrictEqual(
        {status, running: exists(server.child.pid)},
        {status: 3, running: true},
      );
    });

    it('con6-start-time: an empty start time, one that could not be read, matches no process: exit 3, and it still runs', async () => {
      const server = started(ourNode, ['-e', 'setInterval(() => {}, 1000)']);
      const status = await stopped(String(server.child.pid), ourNode, '');
      deepStrictEqual(
        {status, running: exists(server.child.pid)},
        {status: 3, running: true},
      );
    });

    it('con6-start-time: the start-time script writes the start time the kernel gives, also for a program name with spaces and parentheses; a gone process is exit 1, a bad pid exit 2', async () => {
      const oddNode = path.join(folder, 'n (o) de');
      copyFileSync(process.execPath, oddNode);
      const server = started(oddNode, ['-e', 'setInterval(() => {}, 1000)']);
      const gone = started('true', []);
      await gone.ended;
      const read = await scriptRun(SERVER_START_TIME_SCRIPT, {
        REMOTE_OSS_SERVER_PID: String(server.child.pid),
      });
      deepStrictEqual(
        [
          read,
          (
            await scriptRun(SERVER_START_TIME_SCRIPT, {
              REMOTE_OSS_SERVER_PID: String(gone.child.pid),
            })
          ).status,
          (
            await scriptRun(SERVER_START_TIME_SCRIPT, {
              REMOTE_OSS_SERVER_PID: 'x',
            })
          ).status,
        ],
        [{status: 0, output: `${startTimeOf(server.child.pid)}\n`}, 1, 2],
      );
    });

    it('a process id that another program has is not signalled: exit 3, and it still runs', async () => {
      const other = started('sleep', ['30']);
      const status = await stopped(String(other.child.pid), ourNode);
      deepStrictEqual(
        {status, running: exists(other.child.pid)},
        {status: 3, running: true},
      );
    });

    it('a process that has exited is already stopped: exit 0', async () => {
      const gone = started('true', []);
      await gone.ended;
      deepStrictEqual(await stopped(String(gone.child.pid), ourNode), 0);
    });

    it('a process id that is no number is refused: exit 2 each', async () => {
      deepStrictEqual(
        [
          await stopped('', ourNode),
          await stopped('12a', ourNode),
          await stopped('-1', ourNode),
        ],
        [2, 2, 2],
      );
    });

    it('a process that ignores TERM is still running after 5 s: exit 4 in under 7 s', async () => {
      const stubborn = started(ourNode, [
        '-e',
        "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)",
      ]);
      await stubborn.written;
      const before = Date.now();
      const status = await stopped(String(stubborn.child.pid), ourNode);
      deepStrictEqual(
        {status, underSevenSeconds: Date.now() - before < 7000},
        {status: 4, underSevenSeconds: true},
      );
    });
  },
);
