import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, spawn} from 'node:child_process';
import {copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SERVER_STOP_SCRIPT,
  serverStopRequest,
  serverStopResult,
} from '../../src/proxy/server-stop.ts';

/** How a child ended: its exit status and the signal that ended it. */
interface Ending {
  status: number | null;
  signal: NodeJS.Signals | null;
}

describe('the server stop script (card #5262)', function () {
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

  /** Runs the stop script for the process id `processId` and the node at `node`, and gives its exit status. */
  async function stopped(
    processId: string,
    node: string,
  ): Promise<number | null> {
    const script = spawn('/bin/sh', ['-c', SERVER_STOP_SCRIPT], {
      env: {
        PATH: process.env.PATH,
        REMOTE_OSS_SERVER_PID: processId,
        REMOTE_OSS_SERVER_NODE: node,
      },
      stdio: 'ignore',
    });
    children.push(script);
    return await new Promise(resolve => {
      script.on('exit', status => {
        resolve(status);
      });
    });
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

  it('on Linux, a process that runs our node is sent TERM and is gone: exit 0, ended by SIGTERM', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    const server = started(ourNode, ['-e', 'setInterval(() => {}, 1000)']);
    const status = await stopped(String(server.child.pid), ourNode);
    deepStrictEqual(
      {status, ended: (await server.ended).signal},
      {status: 0, ended: 'SIGTERM'},
    );
  });

  it('on Linux, a process id that another program has is not signalled: exit 3, and it still runs', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    const other = started('sleep', ['30']);
    const status = await stopped(String(other.child.pid), ourNode);
    deepStrictEqual(
      {status, running: exists(other.child.pid)},
      {status: 3, running: true},
    );
  });

  it('on Linux, a process that has exited is already stopped: exit 0', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    const gone = started('true', []);
    await gone.ended;
    deepStrictEqual(await stopped(String(gone.child.pid), ourNode), 0);
  });

  it('on Linux, a process id that is no number is refused: exit 2 each', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    deepStrictEqual(
      [
        await stopped('', ourNode),
        await stopped('12a', ourNode),
        await stopped('-1', ourNode),
      ],
      [2, 2, 2],
    );
  });

  it('on Linux, a process that ignores TERM is still running after 5 s: exit 4 in under 7 s', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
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

  it('the request carries the process id and the node as variables, the fixed script and the POSIX shell, and the text has neither value', () => {
    const request = serverStopRequest(
      123,
      '/x/node',
      new AbortController().signal,
    );
    deepStrictEqual(
      {
        environment: request.environment,
        script: request.script === SERVER_STOP_SCRIPT,
        interpreter: request.interpreter,
        textHasPid: request.script.includes('123'),
        textHasNode: request.script.includes('/x/node'),
      },
      {
        environment: {
          REMOTE_OSS_SERVER_PID: '123',
          REMOTE_OSS_SERVER_NODE: '/x/node',
        },
        script: true,
        interpreter: 'posixShell',
        textHasPid: false,
        textHasNode: false,
      },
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
