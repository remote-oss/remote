import {deepStrictEqual} from 'node:assert';
import {PassThrough} from 'node:stream';
import {deferred} from '../../src/deferred.ts';
import {askingEngine, freshOutcome} from '../../src/engine/asking-engine.ts';
import type {
  EngineHost,
  EngineOptions,
  EngineSpawn,
} from '../../src/engine/engine-host.ts';
import type {QuestionMode} from '../../src/engine/ssh-questions.ts';
import {routerSceneOf} from './ssh-questions.fixture.ts';

const FIRST = 'ssh://first';
const SECOND = 'ssh://second';
const PASSWORD = "pwuser@host's password: ";

/** One relay the scene opened: what it adds to a process's environment, how it was asked, and whether it ended. */
interface OpenedRelay {
  environment: Record<string, string>;
  putQuestion(question: string): Promise<string | undefined>;
  closed: boolean;
}

/** Lets the promises that are ready run. */
function settled(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/** A window whose router opens boxes the test closes, and a relay port that records its relays. */
function sceneOf(endpoints: Array<string | undefined>) {
  const {router, boxes} = routerSceneOf();
  const relays: OpenedRelay[] = [];
  const ports = {
    router,
    endpoint: () => Promise.resolve(endpoints.shift()),
    openRelay: (
      answering: (question: string) => Promise<string | undefined>,
    ) => {
      const relay: OpenedRelay = {
        environment: {SSH_ASKPASS: `relay-${String(relays.length)}`},
        putQuestion: answering,
        closed: false,
      };
      relays.push(relay);
      return Promise.resolve({
        environment: relay.environment,
        close: () => {
          relay.closed = true;
          return Promise.resolve();
        },
      });
    },
  };
  return {boxes, relays, ports};
}

/** A process that has not exited, with the way to end it. */
function liveProcess(): {spawned: EngineSpawn; exit(): void} {
  const exited = deferred<number | undefined>();
  return {
    spawned: {
      kind: 'spawned',
      process: {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exited: exited.promise,
        kill: () => undefined,
      },
    },
    exit: () => {
      exited.resolve(0);
    },
  };
}

/** What a recording engine saw of its calls. */
interface Seen {
  environments: Array<Readonly<Record<string, string>> | undefined>;
  directories: Array<string | undefined>;
}

/** An engine that records the environment of its calls, and runs `during` before a run ends. */
function recordingEngine(
  seen: Seen,
  during: (options: EngineOptions) => Promise<void> = () => Promise.resolve(),
  spawned: EngineSpawn = {kind: 'failed', detail: 'no process'},
): EngineHost {
  return {
    run: async (argv, input, options) => {
      seen.environments.push(options.environment);
      seen.directories.push(options.workingDirectory);
      await during(options);
      return {kind: 'ran', status: 0, stdout: '', stderr: ''};
    },
    spawn: (argv, options) => {
      seen.environments.push(options.environment);
      seen.directories.push(options.workingDirectory);
      return Promise.resolve(spawned);
    },
  };
}

const CANCELLATION = new AbortController().signal;

/** Runs `ps` on `engine` in `mode`. */
function ranIn(
  engine: EngineHost,
  environment?: Record<string, string>,
): Promise<unknown> {
  return engine.run(
    ['ps'],
    {kind: 'none'},
    {cancellation: CANCELLATION, ...(environment ? {environment} : {})},
  );
}

describe('the engine of an operation against an SSH endpoint (card #3605, F-0205)', () => {
  it('F-0413 AC-67: the working directory of a run or a spawn reaches the engine behind the relay', async () => {
    const seen: Seen = {environments: [], directories: []};
    const run = askingEngine(
      recordingEngine(seen),
      sceneOf([FIRST]).ports,
      'command',
    );
    await run.run(
      ['compose', 'config'],
      {kind: 'none'},
      {cancellation: CANCELLATION, workingDirectory: '/w'},
    );
    const spawn = askingEngine(
      recordingEngine(seen),
      sceneOf([FIRST]).ports,
      'command',
    );
    await spawn.spawn(['compose', 'config'], {
      cancellation: CANCELLATION,
      workingDirectory: '/w',
    });
    deepStrictEqual(seen.directories, ['/w', '/w']);
  });

  it('F-0205 AC-3: a run against an ssh:// endpoint takes its own relay’s variables, which the caller’s cannot replace, and ends the relay when it ends', async () => {
    const {relays, ports} = sceneOf([FIRST]);
    const seen: Seen = {environments: [], directories: []};
    const engine = askingEngine(recordingEngine(seen), ports, 'command');
    await ranIn(engine, {SSH_ASKPASS: 'caller', EXTRA: 'y'});
    deepStrictEqual(
      [seen.environments, relays.map(relay => relay.closed)],
      [[{SSH_ASKPASS: 'relay-0', EXTRA: 'y'}], [true]],
    );
  });

  it('F-0205 AC-3: a question the relay is asked during a run opens the router’s box, masked for a password, and its answer goes back to the relay', async () => {
    const {boxes, relays, ports} = sceneOf([FIRST]);
    const seen: Seen = {environments: [], directories: []};
    let answer: string | undefined;
    const engine = askingEngine(
      recordingEngine(seen, async () => {
        const asked = relays[0]?.putQuestion(PASSWORD);
        await settled();
        boxes[0]?.close('secret');
        answer = await asked;
      }),
      ports,
      'command',
    );
    await ranIn(engine);
    deepStrictEqual(
      [answer, boxes.map(opened => [opened.prompt, opened.masked])],
      ['secret', [[PASSWORD, true]]],
    );
  });

  it('F-0205 BR-14: a question of an automatic operation is refused with no box, and one of a view or a command operation opens one', async () => {
    const outcomes: Array<[QuestionMode, string | undefined, number]> = [];
    for (const mode of ['automatic', 'view', 'command'] as const) {
      const {boxes, relays, ports} = sceneOf([FIRST]);
      let answer: string | undefined = 'unset';
      const engine = askingEngine(
        recordingEngine({environments: [], directories: []}, async () => {
          const asked = relays[0]?.putQuestion(PASSWORD);
          await settled();
          boxes[0]?.close('secret');
          answer = await asked;
        }),
        ports,
        mode,
      );
      await ranIn(engine);
      outcomes.push([mode, answer, boxes.length]);
    }
    deepStrictEqual(outcomes, [
      ['automatic', undefined, 0],
      ['view', 'secret', 1],
      ['command', 'secret', 1],
    ]);
  });

  it('F-0205 BR-20: what the questions of an engine’s processes come to is added to the outcome its caller gave, and to no other', async () => {
    const refusing = freshOutcome();
    const answered = freshOutcome();
    const untouched = freshOutcome();
    const automatic = sceneOf([FIRST, FIRST]);
    const automaticEngine = askingEngine(
      recordingEngine({environments: [], directories: []}, async () => {
        await automatic.relays[0]?.putQuestion(PASSWORD);
        await automatic.relays[1]?.putQuestion(PASSWORD);
      }),
      automatic.ports,
      'automatic',
      refusing,
    );
    await ranIn(automaticEngine);
    const viewing = sceneOf([FIRST]);
    const viewEngine = askingEngine(
      recordingEngine({environments: [], directories: []}, async () => {
        const asked = viewing.relays[0]?.putQuestion(PASSWORD);
        await settled();
        viewing.boxes[0]?.close('secret');
        await asked;
      }),
      viewing.ports,
      'view',
      answered,
    );
    await ranIn(viewEngine);
    deepStrictEqual(
      [refusing, answered, untouched],
      [
        {
          boxClosed: false,
          refused: true,
          replayed: false,
          declinedApplied: false,
        },
        {
          boxClosed: true,
          refused: false,
          replayed: false,
          declinedApplied: false,
        },
        {
          boxClosed: false,
          refused: false,
          replayed: false,
          declinedApplied: false,
        },
      ],
    );
  });

  it('F-0205 AC-3: an endpoint that is not an ssh:// one, or that can’t be read, gets the engine as it is, with no relay', async () => {
    const {relays, ports} = sceneOf([
      undefined,
      'unix:///var/run/docker.sock',
      'tcp://far:2376',
      'unix:///var/run/docker.sock',
    ]);
    const seen: Seen = {environments: [], directories: []};
    const engine = askingEngine(recordingEngine(seen), ports, 'command');
    await ranIn(engine);
    await ranIn(engine);
    await ranIn(engine, {DOCKER_HOST: 'tcp://far:2376'});
    await engine.spawn(['events'], {cancellation: CANCELLATION});
    deepStrictEqual(
      [seen.environments, relays.length],
      [[undefined, undefined, {DOCKER_HOST: 'tcp://far:2376'}, undefined], 0],
    );
  });

  it('F-0205 AC-3: the relay ends when the run throws', async () => {
    const {relays, ports} = sceneOf([FIRST]);
    const engine = askingEngine(
      recordingEngine({environments: [], directories: []}, () =>
        Promise.reject(new Error('the run failed')),
      ),
      ports,
      'command',
    );
    await ranIn(engine).catch(() => undefined);
    deepStrictEqual(
      relays.map(relay => relay.closed),
      [true],
    );
  });

  it('F-0205 AC-3: the relay ends when a spawn throws, and the throw goes on', async () => {
    const {relays, ports} = sceneOf([FIRST]);
    const engine = askingEngine(
      {
        run: () => Promise.resolve({kind: 'failed', detail: ''}),
        spawn: () => Promise.reject(new Error('the spawn failed')),
      },
      ports,
      'view',
    );
    const thrown = await engine
      .spawn(['events'], {cancellation: CANCELLATION})
      .then(
        () => 'returned',
        (caught: unknown) => (caught as Error).message,
      );
    deepStrictEqual(
      [thrown, relays.map(relay => relay.closed)],
      ['the spawn failed', [true]],
    );
  });

  it('F-0205 AC-3: a spawn’s relay lives until its process exits, and a spawn that failed ends it at once', async () => {
    const {relays, ports} = sceneOf([FIRST, FIRST]);
    const live = liveProcess();
    const seen: Seen = {environments: [], directories: []};
    const spawning = askingEngine(
      recordingEngine(seen, undefined, live.spawned),
      ports,
      'view',
    );
    await spawning.spawn(['events'], {cancellation: CANCELLATION});
    const whileLive = relays.map(relay => relay.closed);
    live.exit();
    await settled();
    const afterExit = relays.map(relay => relay.closed);
    await askingEngine(recordingEngine(seen), ports, 'view').spawn(['events'], {
      cancellation: CANCELLATION,
    });
    deepStrictEqual(
      [whileLive, afterExit, relays.map(relay => relay.closed)],
      [[false], [true], [true, true]],
    );
  });

  it('F-0205 BR-14: two runs at once each have a relay and an environment of their own; the same question of the same endpoint is one box for both, and a question of another endpoint a box of its own', async () => {
    const {boxes, relays, ports} = sceneOf([FIRST, FIRST, SECOND]);
    const seen: Seen = {environments: [], directories: []};
    const answers: Array<string | undefined> = [];
    const releasing: Array<() => void> = [];
    const engine = askingEngine(
      recordingEngine(seen, async () => {
        const index = seen.environments.length - 1;
        const asked = relays[index]?.putQuestion(PASSWORD);
        await new Promise<void>(resolve => {
          releasing.push(resolve);
        });
        answers.push(await asked);
      }),
      ports,
      'command',
    );
    const runs = [ranIn(engine), ranIn(engine), ranIn(engine)];
    await settled();
    await settled();
    const opened = boxes.map(opened => opened.prompt);
    boxes[0]?.close('first-password');
    boxes[1]?.close('second-password');
    await settled();
    for (const release of releasing) {
      release();
    }
    await Promise.all(runs);
    deepStrictEqual(
      [
        seen.environments,
        opened,
        answers.sort(),
        relays.map(relay => relay.closed),
      ],
      [
        [
          {SSH_ASKPASS: 'relay-0'},
          {SSH_ASKPASS: 'relay-1'},
          {SSH_ASKPASS: 'relay-2'},
        ],
        [PASSWORD, PASSWORD],
        ['first-password', 'first-password', 'second-password'],
        [true, true, true],
      ],
    );
  });
});
