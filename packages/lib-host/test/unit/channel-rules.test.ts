import {deepStrictEqual} from 'node:assert';
import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from 'node:child_process';
import {promisify} from 'node:util';
import {
  BoundedLines,
  JOINED_ERRORS,
  LONGEST_PENDING_LINE,
  TREE_KILL_SCRIPT,
} from '../../src/index.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const runFile = promisify(execFile);

/** The lines `pieces` give, pushed in order and flushed. */
function linesOf(...pieces: string[]): string[] {
  const told: string[] = [];
  const lines = new BoundedLines(line => told.push(line));
  for (const piece of pieces) {
    lines.push(piece);
  }
  lines.flush();
  return told;
}

/** Whether the child `child` of this process has ended, waiting for its exit for up to 2 s. */
function endedWithin(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      resolve(false);
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/**
 * Whether the process `processId`, not a child of this one, has ended, polling for up to 2 s. A process that was killed
 * and has not been reaped yet, which whatever inherited it reaps at its own pace, still answers `kill -0` and counts as
 * ended; one that is running does not.
 */
async function goneWithin(processId: number): Promise<boolean> {
  for (let tries = 0; tries < 40 && (await running(processId)); tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return !(await running(processId));
}

/** Whether the process `processId` is running: it exists and is not a zombie, which `ps` shows as `Z`. */
async function running(processId: number): Promise<boolean> {
  if (!alive(processId)) {
    return false;
  }
  try {
    const {stdout} = await runFile('ps', [
      '-o',
      'stat=',
      '-p',
      String(processId),
    ]);
    return !stdout.trim().startsWith('Z');
  } catch (error) {
    if (isNoSuchProcess(error)) {
      return false;
    }
    throw error;
  }
}

/** Whether `error` is `ps` exiting 1 with no output, which is how it says the process has gone since `kill -0` answered. */
function isNoSuchProcess(error: unknown): boolean {
  const failure = error as {code?: unknown; stdout?: unknown};
  return failure.code === 1 && failure.stdout === '';
}

/** Whether the process `processId` is running. */
function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** The process id the `shell`'s first line of standard output prints. */
function reportedIdOf(shell: ChildProcessWithoutNullStreams): Promise<number> {
  return new Promise<number>(resolve => {
    shell.stdout.once('data', (data: Buffer) => {
      resolve(Number(String(data).trim()));
    });
  });
}

/** Runs the tree-kill script under `sh` for `processId`, resolving when it ends. */
async function treeKill(processId: number): Promise<void> {
  await runFile('sh', ['-c', TREE_KILL_SCRIPT, 'tree-kill', String(processId)]);
}

describeHostScriptRuns(
  'the front that joins a script’s standard error to its standard output',
  () => {
    it('#3776: joins the script’s standard error to its standard output in order, and keeps the shell’s own standard error open on descriptor 3', async () => {
      const {stdout, stderr} = await runFile('/bin/sh', [
        '-c',
        `${JOINED_ERRORS}echo one; echo two >&2; echo three >&3`,
      ]);
      deepStrictEqual([stdout, stderr], ['one\ntwo\n', 'three\n']);
    });
  },
);

describe('the lines of a channel', () => {
  it('tells each line without its end, a CR LF end read as one, across pieces, and the last line with no end', () => {
    deepStrictEqual(linesOf('one\r\ntw', 'o\n', '\nthree\r'), [
      'one',
      'two',
      '',
      'three',
    ]);
  });

  it('tells nothing for no output', () => {
    deepStrictEqual(linesOf(), []);
  });

  it('cuts a pending line at the bound as it grows, before any line end or flush, and keeps all of it', () => {
    const told: number[] = [];
    const lines = new BoundedLines(line => told.push(line.length));
    lines.push('x'.repeat(LONGEST_PENDING_LINE));
    const atTheBound = [...told];
    lines.push('x'.repeat(LONGEST_PENDING_LINE + 10));
    const pastIt = [...told];
    lines.flush();
    deepStrictEqual(
      [atTheBound, pastIt, told],
      [
        [],
        [LONGEST_PENDING_LINE, LONGEST_PENDING_LINE],
        [LONGEST_PENDING_LINE, LONGEST_PENDING_LINE, 10],
      ],
    );
  });

  it('cuts a whole line longer than the bound into parts too', () => {
    deepStrictEqual(
      linesOf(`${'y'.repeat(LONGEST_PENDING_LINE + 1)}\nend`).map(
        line => line.length,
      ),
      [LONGEST_PENDING_LINE, 1, 3],
    );
  });
});

describeHostScriptRuns('the tree-kill script', function () {
  this.timeout(15000);

  it('ends a shell and the child it backgrounded, and leaves a process that left the tree', async () => {
    // The sleeps carry a number of seconds of this test's own, so that the scan for what left the tree finds only them
    // and never a process another test or another worker of this machine has left behind.
    const seconds = String(1000 + Math.floor(Math.random() * 8000));
    const shell = spawn('sh', [
      '-c',
      `sleep ${seconds} & printf "%s\\n" "$!"; (sleep ${seconds} >/dev/null 2>&1 &); sleep ${seconds}`,
    ]);
    const childId = await reportedIdOf(shell);
    await new Promise(resolve => setTimeout(resolve, 200));
    const shellId = shell.pid ?? 0;
    const {stdout: table} = await runFile('ps', [
      '-A',
      '-o',
      'pid=',
      '-o',
      'ppid=',
      '-o',
      'args=',
    ]);
    const detached = table
      .split('\n')
      .map(entry => entry.trim().split(/\s+/u))
      .filter(
        entry =>
          entry[1] === '1' && entry.slice(2).join(' ') === `sleep ${seconds}`,
      )
      .map(entry => Number(entry[0]));
    await treeKill(shellId);
    const outcome = [
      await endedWithin(shell),
      await goneWithin(childId),
      detached.some(alive),
    ];
    for (const processId of detached) {
      process.kill(processId);
    }
    deepStrictEqual(outcome, [true, true, true]);
  });

  it('ends a grandchild of the process, not only its children', async () => {
    const shell = spawn('sh', [
      '-c',
      'sh -c \'sleep 40 & printf "%s\\n" "$!"; wait\' & wait',
    ]);
    const grandchildId = await reportedIdOf(shell);
    await treeKill(shell.pid ?? 0);
    deepStrictEqual(
      [await endedWithin(shell), await goneWithin(grandchildId)],
      [true, true],
    );
  });

  it('#3320: stops the tree, parents first, before it signals any member, then continues each process before its parent and the process last', async () => {
    const shell = spawn('sh', [
      '-c',
      'sh -c \'sleep 40 & printf "%s\\n" "$!"; wait\' & wait',
    ]);
    const grandchildId = await reportedIdOf(shell);
    const {stdout: parent} = await runFile('ps', [
      '-o',
      'ppid=',
      '-p',
      String(grandchildId),
    ]);
    const childId = parent.trim();
    const shellId = String(shell.pid ?? 0);
    // A function named kill stands in for the builtin, so the script's signals are printed in the order it sends them.
    const recorder =
      'kill() { [ "$1" = -0 ] || printf \'%s\\n\' "$*"; command kill "$@"; }\n';
    const {stdout: sent} = await runFile('sh', [
      '-c',
      recorder + TREE_KILL_SCRIPT,
      'tree-kill',
      shellId,
    ]);
    await endedWithin(shell);
    deepStrictEqual(sent.trim().split('\n'), [
      `-s STOP ${shellId}`,
      `-s STOP ${childId} ${String(grandchildId)}`,
      `-s TERM ${String(grandchildId)} ${childId} ${shellId}`,
      `-s CONT ${String(grandchildId)} ${childId} ${shellId}`,
    ]);
  });

  it('#3320: continues what it stopped and ends when it is itself sent TERM before it signals the tree', async () => {
    const shell = spawn('sh', [
      '-c',
      'sh -c \'sleep 40 & printf "%s\\n" "$!"; wait\' & wait',
    ]);
    const grandchildId = String(await reportedIdOf(shell));
    const {stdout: parent} = await runFile('ps', [
      '-o',
      'ppid=',
      '-p',
      grandchildId,
    ]);
    const members = [String(shell.pid ?? 0), parent.trim(), grandchildId];
    // The stand-in for the builtin sends the script a TERM of its own once the descendants are stopped.
    const interrupter =
      'kill() { command kill "$@"; [ "$1 $2" = "-s STOP" ] && [ "$3" != "$root" ] && command kill -s TERM $$; }\n';
    await runFile('sh', [
      '-c',
      interrupter + TREE_KILL_SCRIPT,
      'tree-kill',
      members[0] ?? '',
    ]).catch(() => undefined);
    const states = await runFile('ps', [
      '-o',
      'stat=',
      '-p',
      members.join(','),
    ]);
    await treeKill(Number(members[0]));
    deepStrictEqual(
      states.stdout
        .trim()
        .split('\n')
        .map(state => state.trim().startsWith('T')),
      [false, false, false],
    );
  });

  it('kills a process that ignores TERM once the wait for it has passed', async () => {
    const stubborn = spawn('sh', [
      '-c',
      'trap "" TERM; printf "ready\\n"; sleep 40',
    ]);
    await new Promise(resolve => {
      stubborn.stdout.once('data', resolve);
    });
    const started = Date.now();
    await treeKill(stubborn.pid ?? 0);
    deepStrictEqual(
      [await endedWithin(stubborn), Date.now() - started >= 4500],
      [true, true],
    );
  });

  it('ends a TERM-ignoring process that is not a child of the run, once the KILL has been waited for', async () => {
    const shell = spawn('sh', [
      '-c',
      `sh -c 'trap "" TERM; sleep 40' & printf "%s\\n" "$!"; wait`,
    ]);
    const stubbornId = await reportedIdOf(shell);
    await treeKill(shell.pid ?? 0);
    deepStrictEqual(await goneWithin(stubbornId), true);
  });

  it('ends a process with no children, and does nothing for one that is gone', async () => {
    const lone = spawn('sleep', ['40']);
    const loneId = lone.pid ?? 0;
    await treeKill(loneId);
    await treeKill(loneId);
    deepStrictEqual(await endedWithin(lone), true);
  });
});
