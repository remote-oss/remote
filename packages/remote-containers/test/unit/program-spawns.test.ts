import {deepStrictEqual} from 'node:assert';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {
  PROBE_MILLISECONDS,
  programSpawns,
} from '../../src/engine/program-spawns.ts';

const NEVER = new AbortController().signal;

/** An engine whose every run ends with `outcome`, or, for none, runs until its signal aborts. */
function engineOf(outcome: EngineRunOutcome | undefined): {
  engine: EngineHost;
  aborted: boolean[];
} {
  const aborted: boolean[] = [];
  return {
    aborted,
    engine: {
      // eslint-disable-next-line id-length -- the port's method is named run
      run: (argv, input, options) =>
        outcome === undefined
          ? new Promise(resolve => {
              options.cancellation.addEventListener('abort', () => {
                aborted.push(true);
                resolve({
                  kind: 'ran',
                  status: undefined,
                  stdout: '',
                  stderr: '',
                });
              });
            })
          : Promise.resolve(outcome),
      spawn: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
    },
  };
}

/** A timer the row fires by hand. */
function timers() {
  const started: Array<{
    milliseconds: number;
    callback: () => void;
    stopped: boolean;
  }> = [];
  return {
    started,
    setTimer: (milliseconds: number, callback: () => void) => {
      const timer = {milliseconds, callback, stopped: false};
      started.push(timer);
      return () => {
        timer.stopped = true;
      };
    },
  };
}

describe('whether the engine program can be spawned (card #3808, F-0201 AC-50)', () => {
  it('F-0201 AC-50 (card #3808): a program that cannot be started (ENOENT, EACCES) does not spawn, and one that answers, whatever its exit, does', async () => {
    const answers: boolean[] = [];
    for (const outcome of [
      {kind: 'failed', detail: 'spawn /x/docker ENOENT'},
      {kind: 'failed', detail: 'spawn /x/docker EACCES'},
      {kind: 'failed', detail: 'spawn /x/docker EMFILE'},
      {kind: 'ran', status: 0, stdout: '', stderr: ''},
      {kind: 'ran', status: 1, stdout: '', stderr: 'no'},
    ] as const) {
      answers.push(
        await programSpawns(
          () => engineOf(outcome).engine,
          '/x/docker',
          NEVER,
          timers().setTimer,
        ),
      );
    }
    deepStrictEqual(answers, [false, false, true, true, true]);
  });

  it('F-0201 AC-50 (card #3808): a program that starts and never ends counts as one that spawns, after the bound, and its run is ended', async () => {
    const {engine, aborted} = engineOf(undefined);
    const clock = timers();
    const asking = programSpawns(
      () => engine,
      '/x/docker',
      NEVER,
      clock.setTimer,
    );
    await Promise.resolve();
    const before = aborted.length;
    clock.started[0]?.callback();
    deepStrictEqual(
      [
        await asking,
        before,
        aborted,
        clock.started.map(timer => timer.milliseconds),
      ],
      [true, 0, [true], [PROBE_MILLISECONDS]],
    );
  });

  it('F-0201 AC-50 (card #3808): the probe stops its timer when the program answers', async () => {
    const clock = timers();
    await programSpawns(
      () => engineOf({kind: 'ran', status: 0, stdout: '', stderr: ''}).engine,
      '/x/docker',
      NEVER,
      clock.setTimer,
    );
    deepStrictEqual(
      clock.started.map(timer => timer.stopped),
      [true],
    );
  });
});
