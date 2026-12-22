import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HAS_PROCESS_GROUPS} from '../../../../tools/platform-scope.ts';
import {
  killGroupOn,
  systemCliPorts,
  terminalSizeChannelAt,
} from '../../src/cli/node-cli-ports.ts';

const OPTIONS: Parameters<typeof systemCliPorts.spawn>[2] = {
  shell: false,
  detached: true,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
};

describe('the system ports of the CLI host (card containers-04)', () => {
  it('C3: a program that runs gives its output and its exit status', async () => {
    const started = await systemCliPorts.spawn(
      process.execPath,
      ['-e', 'console.log("hi"); process.exitCode = 3'],
      OPTIONS,
    );
    if (started.kind !== 'spawned') {
      throw new Error('the program should start');
    }
    const printed: Buffer[] = [];
    started.process.stdout.on('data', (chunk: Buffer) => printed.push(chunk));
    deepStrictEqual(
      [await started.process.exited, Buffer.concat(printed).toString()],
      [3, 'hi\n'],
    );
  });

  it('C3: a program that is not there fails to start, with the system’s message', async () => {
    const started = await systemCliPorts.spawn(
      '/nonexistent/program',
      [],
      OPTIONS,
    );
    deepStrictEqual(
      started.kind === 'failed' ? started.message.includes('ENOENT') : started,
      true,
    );
  });

  it('C3: a signal to the group ends a program that leads one, and exits null', async () => {
    const started = await systemCliPorts.spawn(
      process.execPath,
      ['-e', 'setInterval(() => undefined, 1000)'],
      OPTIONS,
    );
    if (started.kind !== 'spawned' || started.process.processId === undefined) {
      throw new Error('the program should start');
    }
    systemCliPorts.killGroup(started.process.processId, 'SIGTERM');
    const status = await started.process.exited;
    deepStrictEqual(
      HAS_PROCESS_GROUPS ? status : typeof status,
      HAS_PROCESS_GROUPS ? null : 'number',
    );
  });

  it('C3: a signal to a group that is gone throws', async () => {
    const started = await systemCliPorts.spawn(
      process.execPath,
      ['-e', ''],
      OPTIONS,
    );
    if (started.kind !== 'spawned' || started.process.processId === undefined) {
      throw new Error('the program should start');
    }
    const {processId} = started.process;
    await started.process.exited;
    let thrown = false;
    try {
      systemCliPorts.killGroup(processId, 'SIGKILL');
    } catch {
      thrown = true;
    }
    // Without process groups the signal is a fire-and-forget end of the tree, so a program that is gone is no error.
    deepStrictEqual(thrown, HAS_PROCESS_GROUPS);
  });

  it('#3504: on Windows, which has no process groups, the first signal ends the CLI’s whole process tree, and a later one does nothing', () => {
    const ended: number[] = [];
    const killGroup = killGroupOn({
      posix: false,
      killTree: leader => {
        ended.push(leader);
      },
    });
    killGroup(4321, 'SIGTERM');
    const afterTerm = [...ended];
    killGroup(4321, 'SIGKILL');
    deepStrictEqual([afterTerm, ended], [[4321], [4321]]);
  });

  it('ADR-0011 amendment 4: the size channel names its file, writes each size to it whole before it signals the process, and removes it on close', async function () {
    if (!HAS_PROCESS_GROUPS) {
      this.skip();
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'size-channel-'));
    const file = path.join(folder, 'size.json');
    const listener = spawn(
      process.execPath,
      [
        '-e',
        `process.on('SIGWINCH', () => { process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(file)}, 'utf8')); process.exit(0); }); process.stdout.write('ready\\n'); setInterval(() => undefined, 1000);`,
      ],
      {stdio: ['ignore', 'pipe', 'inherit']},
    );
    try {
      const printed: string[] = [];
      const ready = new Promise<void>(resolve => {
        listener.stdout.on('data', (chunk: Buffer) => {
          printed.push(chunk.toString());
          resolve();
        });
      });
      const ended = new Promise(resolve => listener.once('exit', resolve));
      await ready;
      const channel = terminalSizeChannelAt(file);
      const reached = channel.resize(listener.pid ?? 0, {
        rows: 30,
        columns: 100,
      });
      await ended;
      channel.close();
      deepStrictEqual(
        [channel.environment, reached, printed.join(''), existsSync(file)],
        [
          {REMOTE_OSS_TERMINAL_SIZE: file},
          true,
          'ready\n{"rows":30,"columns":100}',
          false,
        ],
      );
    } finally {
      listener.kill();
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('ADR-0011 amendment 4: a size the channel cannot write says so, and close leaves nothing behind', () => {
    const missing = path.join(tmpdir(), 'no-such-folder-for-size', 'size.json');
    const channel = terminalSizeChannelAt(missing);
    const reached = channel.resize(1, {rows: 1, columns: 1});
    channel.close();
    deepStrictEqual([reached, existsSync(missing)], [false, false]);
  });

  it('ADR-0011 amendment 4: a size after close writes nothing', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'size-channel-'));
    try {
      const file = path.join(folder, 'size.json');
      const channel = terminalSizeChannelAt(file);
      channel.close();
      deepStrictEqual(
        [channel.resize(1, {rows: 2, columns: 2}), existsSync(file)],
        [false, false],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('ADR-0011 amendment 4: the system ports give a size channel whose file is in the temporary folder', () => {
    const channel = systemCliPorts.terminalSize?.();
    const file = channel?.environment.REMOTE_OSS_TERMINAL_SIZE ?? '';
    channel?.close();
    deepStrictEqual(path.dirname(file), tmpdir());
  });
});
