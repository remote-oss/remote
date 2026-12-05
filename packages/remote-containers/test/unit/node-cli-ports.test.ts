import {deepStrictEqual} from 'node:assert';
import {killGroupOn, systemCliPorts} from '../../src/cli/node-cli-ports.ts';

/** Whether this machine has process groups to signal; a Windows one ends the program's tree by its process id, with a status. */
const HAS_PROCESS_GROUPS = process.platform !== 'win32';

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
});
