import {deepStrictEqual} from 'node:assert';
import type {CommandHandler} from 'lib-identifiers';
import {createLogger, type LogLine} from 'lib-log';
import type {InstallWslOutcome} from 'lib-wsl';
import {
  GATED_COMMANDS,
  gatedByPresence,
  type PresenceGatePorts,
  withPresenceGate,
} from '../../src/commands/presence-gate.ts';
import {presenceBoundMilliseconds} from '../../src/defaults.ts';

const TEXTS = {
  notDetected: 'not detected',
  installNow: 'Install Now',
  documentation: 'Documentation',
};

/** What the gate did in a scene: the messages shown, the pages opened, the installs started, the log. */
interface Scene {
  ports: PresenceGatePorts;
  shown: Array<{message: string; buttons: readonly string[]}>;
  opened: number;
  installs: number;
  lines: string[];
  presenceAsked: number;
  timers: Array<{milliseconds: number; fire: () => void; stopped: boolean}>;
}

/** A scene whose presence is `presence` (a promise that settles as the row wants) and whose user presses `button`. */
function sceneOf(
  presence: (signal: AbortSignal) => PromiseLike<{
    kind: 'absent' | 'noDistro' | 'present';
  }>,
  options: {
    button?: string | undefined;
    install?: InstallWslOutcome;
    gated?: boolean;
    openFails?: boolean;
  } = {},
): Scene {
  const scene: Scene = {
    shown: [],
    opened: 0,
    installs: 0,
    lines: [],
    presenceAsked: 0,
    timers: [],
    ports: undefined as unknown as PresenceGatePorts,
  };
  scene.ports = {
    gated: options.gated ?? true,
    presence: signal => {
      scene.presenceAsked += 1;
      return presence(signal);
    },
    boundMilliseconds: presenceBoundMilliseconds,
    startTimer: (milliseconds, callback) => {
      const timer = {milliseconds, fire: callback, stopped: false};
      scene.timers.push(timer);
      return () => {
        timer.stopped = true;
      };
    },
    showError: (message, buttons) => {
      scene.shown.push({message, buttons});
      return Promise.resolve(options.button);
    },
    texts: TEXTS,
    openDocumentation: () => {
      scene.opened += 1;
      return options.openFails === true
        ? Promise.reject(new Error('no browser'))
        : Promise.resolve();
    },
    install: () => {
      scene.installs += 1;
      return Promise.resolve(options.install ?? {kind: 'exited', status: 0});
    },
    cancellation: new AbortController().signal,
    logger: createLogger(
      {
        write: (line: LogLine) => {
          scene.lines.push(line.message);
        },
      },
      {minimumLevel: () => 'trace'},
    ),
  };
  return scene;
}

/** A handler that counts its runs. */
function counting(): {handler: CommandHandler; runs: () => number} {
  let runs = 0;
  return {
    handler: {
      execute: () => {
        runs += 1;
        return 'ran';
      },
    },
    runs: () => runs,
  };
}

/** A presence that is absent. */
function ABSENT(): Promise<{kind: 'absent'}> {
  return Promise.resolve({kind: 'absent'});
}

/** Lets the button's follow-up run. */
function settled(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

describe('the presence gate of the WSL commands (F-6101 7.E1)', () => {
  it('AC-10: each of the six commands, with WSL absent, shows the error with Install Now then Documentation and does not run, no matter what it was given', async () => {
    const shown: unknown[] = [];
    const runs: number[] = [];
    for (const name of GATED_COMMANDS) {
      const scene = sceneOf(ABSENT);
      const {handler, runs: count} = counting();
      const gated = withPresenceGate({[name]: handler}, scene.ports);
      await gated[name]?.execute('argument');
      shown.push(scene.shown);
      runs.push(count());
    }
    deepStrictEqual(
      [shown, runs],
      [
        GATED_COMMANDS.map(() => [
          {
            message: 'not detected',
            buttons: ['Install Now', 'Documentation'],
          },
        ]),
        GATED_COMMANDS.map(() => 0),
      ],
    );
  });

  it('AC-15: with no distro, or with distros, the handler runs with its arguments, nothing is shown, and each run asks again', async () => {
    const results: unknown[] = [];
    for (const kind of ['noDistro', 'present'] as const) {
      const scene = sceneOf(() => Promise.resolve({kind}));
      const seen: unknown[][] = [];
      const gated = gatedByPresence(
        {
          execute: (...commandArguments) => {
            seen.push(commandArguments);
            return 'ran';
          },
        },
        scene.ports,
      );
      const first = await gated.execute('a', 1);
      await gated.execute();
      results.push([first, seen, scene.shown, scene.presenceAsked]);
    }
    deepStrictEqual(results, [
      ['ran', [['a', 1], []], [], 2],
      ['ran', [['a', 1], []], [], 2],
    ]);
  });

  it('AC-17: off Windows there is no presence call and the handler runs as it would', async () => {
    const scene = sceneOf(ABSENT, {gated: false});
    const {handler, runs} = counting();
    await gatedByPresence(handler, scene.ports).execute();
    deepStrictEqual([scene.presenceAsked, scene.shown, runs()], [0, [], 1]);
  });

  it('a gated handler keeps its own availability, and a command outside the six is not gated', async () => {
    const scene = sceneOf(ABSENT);
    const available: CommandHandler = {
      isAvailable: () => true,
      execute: () => 1,
    };
    const other = counting();
    const gated = withPresenceGate(
      {connect: available, showLog: other.handler},
      scene.ports,
    );
    await gated.showLog.execute();
    deepStrictEqual(
      [gated.connect.isAvailable?.(), other.runs(), scene.presenceAsked],
      [true, 1, 0],
    );
  });

  it('F-6101 BR-2: a presence that gives no answer within the bound runs the handler, with one line and no error, and a late answer changes nothing', async () => {
    let answer: ((result: {kind: 'absent'}) => void) | undefined;
    let signal: AbortSignal | undefined;
    const scene = sceneOf(given => {
      signal = given;
      return new Promise(resolve => {
        answer = resolve;
      });
    });
    const {handler, runs} = counting();
    const running = gatedByPresence(handler, scene.ports).execute();
    scene.timers[0]?.fire();
    await running;
    answer?.({kind: 'absent'});
    await settled();
    deepStrictEqual(
      [
        scene.timers[0]?.milliseconds,
        signal?.aborted,
        scene.lines,
        scene.shown,
        runs(),
      ],
      [
        presenceBoundMilliseconds,
        true,
        [
          `the WSL presence check gave no answer within ${String(presenceBoundMilliseconds)} ms`,
        ],
        [],
        1,
      ],
    );
  });

  it('a presence check that fails, or throws at once, stops the bound and runs the handler', async () => {
    const outcomes: unknown[] = [];
    for (const presence of [
      () => Promise.reject(new Error('no wsl.exe')),
      () => {
        throw new Error('no runner');
      },
    ]) {
      const scene = sceneOf(presence);
      const {handler, runs} = counting();
      await gatedByPresence(handler, scene.ports).execute();
      outcomes.push([runs(), scene.timers[0]?.stopped, scene.shown]);
    }
    deepStrictEqual(outcomes, [
      [1, true, []],
      [1, true, []],
    ]);
  });

  it('AC-11, F-6208 AC-13: Documentation opens the page, once, and nothing else happens', async () => {
    const scene = sceneOf(ABSENT, {button: 'Documentation'});
    await gatedByPresence(counting().handler, scene.ports).execute();
    await settled();
    deepStrictEqual([scene.opened, scene.installs, scene.lines], [1, 0, []]);
  });

  it('AC-12: Install Now starts the install, and a declined elevation writes one line and shows nothing more', async () => {
    const started = sceneOf(ABSENT, {button: 'Install Now'});
    const declined = sceneOf(ABSENT, {
      button: 'Install Now',
      install: {kind: 'exited', status: 1},
    });
    const refused = sceneOf(ABSENT, {
      button: 'Install Now',
      install: {kind: 'failed', detail: 'SystemRoot is not set'},
    });
    for (const scene of [started, declined, refused]) {
      await gatedByPresence(counting().handler, scene.ports).execute();
      await settled();
    }
    deepStrictEqual(
      [started, declined, refused].map(scene => [
        scene.installs,
        scene.shown.length,
        scene.lines,
      ]),
      [
        [1, 1, []],
        [1, 1, ['the WSL install was not started: PowerShell ended with 1']],
        [1, 1, ['the WSL install did not start: SystemRoot is not set']],
      ],
    );
  });

  it('a dismissed error does nothing, and a button that fails is logged, not thrown', async () => {
    const dismissed = sceneOf(ABSENT);
    const failing = sceneOf(ABSENT, {button: 'Documentation', openFails: true});
    const refusing = sceneOf(ABSENT, {button: 'Documentation'});
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row is for a rejection that is no Error
    refusing.ports.openDocumentation = () => Promise.reject('closed');
    for (const scene of [dismissed, failing, refusing]) {
      await gatedByPresence(counting().handler, scene.ports).execute();
      await settled();
    }
    deepStrictEqual(
      [dismissed, failing, refusing].map(scene => [
        scene.opened,
        scene.installs,
        scene.lines,
      ]),
      [
        [0, 0, []],
        [1, 0, ["the WSL error's button failed: no browser"]],
        [0, 0, ["the WSL error's button failed: closed"]],
      ],
    );
  });
});
