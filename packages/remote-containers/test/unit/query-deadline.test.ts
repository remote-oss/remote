import {deepStrictEqual} from 'node:assert';
import {spawn, type SpawnOptions} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {engineListingOf} from '../../src/explorer/engine-listing.ts';
import type {EngineHost} from '../../src/engine/engine-host.ts';
import {nodeEngineHost} from '../../src/engine/node-engine-host.ts';
import {
  QUERY_TIMEOUT_MILLISECONDS,
  runUnderDeadline,
} from '../../src/engine/query-deadline.ts';

/** The folders of the fake dockers this file made. */
const folders: string[] = [];

/** A timer that never fires by itself: the row fires it, and sees whether it was stopped. */
function manualTimer(): {
  setTimer: (milliseconds: number, callback: () => void) => () => void;
  fire: () => void;
  asked: number[];
  stopped: number;
} {
  let pending: (() => void) | undefined;
  const timer = {
    asked: [] as number[],
    stopped: 0,
    setTimer: (milliseconds: number, callback: () => void) => {
      timer.asked.push(milliseconds);
      pending = callback;
      return () => {
        timer.stopped += 1;
        pending = undefined;
      };
    },
    fire: () => {
      pending?.();
    },
  };
  return timer;
}

/** The engine host of the fake docker `file`, a script that Node runs, so that no platform's way to run a script is needed. */
function fakeEngine(file: string): EngineHost {
  function startedByNode(
    program: string,
    programArguments: readonly string[],
    options: SpawnOptions,
  ) {
    return spawn(process.execPath, [program, ...programArguments], options);
  }
  return nodeEngineHost(file, startedByNode as unknown as typeof spawn);
}

/** A `docker` script that writes its process id to `<folder>/pid`, then hangs, or prints `output` and exits when `hang` is false. */
function fakeDocker(
  hang: boolean,
  output: string,
): {file: string; pidFile: string} {
  const folder = mkdtempSync(path.join(tmpdir(), 'query-deadline-'));
  folders.push(folder);
  const file = path.join(folder, 'docker');
  const pidFile = path.join(folder, 'pid');
  writeFileSync(
    file,
    `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${
      hang
        ? 'setInterval(() => {}, 1000);'
        : `process.stdout.write(${JSON.stringify(output)});`
    }\n`,
  );
  return {file, pidFile};
}

/** Waits until the file holds the id of a process that has started. */
async function startedPid(file: string): Promise<number> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const text = readFileSync(file, 'utf8');
      if (text !== '') {
        return Number(text);
      }
    } catch {
      // not written yet
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`no process id in ${file}`);
}

/** Whether process `processId` is still alive, after it was given up to 5 s to end. */
async function aliveAfterWaiting(processId: number): Promise<boolean> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      process.kill(processId, 0);
    } catch {
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return true;
}

describe('the deadline of a query to the engine (card #4896, F-0201 AC-20)', () => {
  after(() => {
    for (const folder of folders) {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('F-0201 AC-20 (c4896-deadline): a docker that never exits is ended when the 60 s deadline is up: the call returns with no status, and no process of that docker is left running', async () => {
    const docker = fakeDocker(true, '');
    const timer = manualTimer();
    const running = runUnderDeadline(
      fakeEngine(docker.file),
      ['ps', '-a', '-q', '--no-trunc'],
      timer.setTimer,
      new AbortController().signal,
    );
    const processId = await startedPid(docker.pidFile);
    timer.fire();
    const outcome = await running;
    deepStrictEqual(
      [
        timer.asked,
        outcome.kind === 'ran' ? outcome.status : outcome.kind,
        await aliveAfterWaiting(processId),
      ],
      [[QUERY_TIMEOUT_MILLISECONDS], undefined, false],
    );
  });

  it('F-0201 AC-20 (c4896-normal): a call that exits in time gives its output, and the deadline’s timer is stopped', async () => {
    const docker = fakeDocker(false, 'abc\n');
    const timer = manualTimer();
    const outcome = await runUnderDeadline(
      fakeEngine(docker.file),
      ['volume', 'ls', '-q'],
      timer.setTimer,
      new AbortController().signal,
    );
    deepStrictEqual(
      [
        outcome.kind === 'ran'
          ? [outcome.status, outcome.stdout]
          : outcome.kind,
        timer.stopped,
      ],
      [[0, 'abc\n'], 1],
    );
  });

  it('F-0201 AC-20 (c4896-cancel): a call whose caller cancels is ended at once, with the deadline not yet up', async () => {
    const docker = fakeDocker(true, '');
    const timer = manualTimer();
    const cancellation = new AbortController();
    const running = runUnderDeadline(
      fakeEngine(docker.file),
      ['ps', '-a', '-q', '--no-trunc'],
      timer.setTimer,
      cancellation.signal,
    );
    const processId = await startedPid(docker.pidFile);
    cancellation.abort();
    const outcome = await running;
    deepStrictEqual(
      [
        outcome.kind === 'ran' ? outcome.status : outcome.kind,
        await aliveAfterWaiting(processId),
        timer.stopped,
      ],
      [undefined, false, 1],
    );
  });

  it('F-0201 AC-20 (c4896-volumes): the view’s volume listing is ended at the deadline, and rejects as a failed command', async () => {
    const docker = fakeDocker(true, '');
    const timer = manualTimer();
    const listing = engineListingOf({
      engine: () => fakeEngine(docker.file),
      program: () => 'docker',
      cancellation: new AbortController().signal,
      setTimer: timer.setTimer,
    });
    const volumes = listing.volumes().then(
      () => 'listed',
      (failure: unknown) => String(failure),
    );
    const processId = await startedPid(docker.pidFile);
    timer.fire();
    deepStrictEqual(
      [await volumes, await aliveAfterWaiting(processId)],
      ['Error: Command failed: docker volume ls -q', false],
    );
  });
});
