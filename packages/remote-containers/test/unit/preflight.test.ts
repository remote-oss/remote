import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {
  EngineHost,
  EngineOptions,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {
  containerRequirements,
  imageMissingReason,
  contextEndpoint,
  contextState,
  currentContext,
  daemonFigures,
  type EngineDialogPort,
  firstCheck,
  type PreflightDependencies,
  secondCheck,
} from '../../src/engine/preflight.ts';
import {
  effectiveEngineKey,
  endpointInEffect,
} from '../../src/engine/engine-key.ts';
import type {EngineSources} from '../../src/engine/effective-engine.ts';
import {boxesOf} from './boxes.fixture.ts';

const NEVER_ABORTED = new AbortController().signal;

const GOOD_REPLY = '{"Server":{"ApiVersion":"1.51"}}';
const OLD_REPLY = '{"Server":{"ApiVersion":"1.30"}}';

/** How the scripted engine answers an argv: a finished run, a failed spawn, or a run that never ends on its own. */
type Answer = EngineRunOutcome | 'never' | (() => EngineRunOutcome);

/** A run that finished with `status`. */
function finished(
  status: number | undefined,
  stdout = '',
  stderr = '',
): EngineRunOutcome {
  return {kind: 'ran', status, stdout, stderr};
}

const VERSION = ['--version'];
const STRUCTURED = ['version', '--format', '{{json .}}'];

/** The scripted surroundings, and everything they saw. */
interface Scene {
  dependencies: PreflightDependencies;
  files: string[];
  argvs: string[][];
  aborted: boolean[];
  dialogs: Array<[string, string, readonly string[]]>;
  opened: string[];
  logRevealed: number;
  lines: string[];
  timers: Array<{milliseconds: number; callback: () => void; stopped: boolean}>;
  /** What the check's clock reads, which a row moves. */
  now: number;
}

/** Surroundings whose engine answers each argv as `answers` says, and whose dialog answers `choices` in turn. */
function sceneOf(
  answers: Readonly<Record<string, Answer>>,
  options: {
    values?: unknown[];
    choices?: Array<string | undefined>;
    environmentSecret?: string;
    /** The endpoint in effect, when the scene has one. */
    endpoint?: string;
  } = {},
): Scene {
  const sink = new MemorySink();
  const scene: Scene = {
    dependencies: undefined as unknown as PreflightDependencies,
    files: [],
    argvs: [],
    aborted: [],
    dialogs: [],
    opened: [],
    logRevealed: 0,
    lines: [],
    timers: [],
    now: 0,
  };
  const values = [...(options.values ?? ['docker'])];
  const choices = [...(options.choices ?? [])];
  const engine: EngineHost = {
    // eslint-disable-next-line id-length -- the method of the EngineHost port is named run
    run: (argv: readonly string[], input, runOptions: EngineOptions) => {
      scene.argvs.push([...argv]);
      const answer = answers[argv.join(' ')] ?? finished(1, '', 'unscripted');
      if (typeof answer === 'function') {
        return Promise.resolve(answer());
      }
      if (answer !== 'never') {
        return Promise.resolve(answer);
      }
      return new Promise(resolve => {
        runOptions.cancellation.addEventListener('abort', () => {
          scene.aborted.push(true);
          resolve(finished(undefined));
        });
      });
    },
    spawn: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
  };
  const dialogs: EngineDialogPort = {
    showError: (message, detail, items) => {
      scene.dialogs.push([message, detail, items]);
      return Promise.resolve(choices.shift());
    },
    openExternal: address => {
      scene.opened.push(address);
      return Promise.resolve(undefined);
    },
    revealLog: () => {
      scene.logRevealed += 1;
    },
  };
  scene.dependencies = {
    platform: 'linux',
    engineFor: file => {
      scene.files.push(file);
      return engine;
    },
    dockerPath: () => (values.length > 1 ? values.shift() : values[0]),
    dialogs,
    translate: template => template,
    setTimer: (milliseconds, callback) => {
      const timer = {milliseconds, callback, stopped: false};
      scene.timers.push(timer);
      return () => {
        timer.stopped = true;
      };
    },
    clock: () => scene.now,
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    searchPath: () => '/usr/bin:/bin',
    ...(options.endpoint === undefined
      ? {}
      : {endpoint: () => Promise.resolve(options.endpoint)}),
  };
  Object.defineProperty(scene, 'lines', {
    get: () => sink.lines.map(line => `${line.level}: ${line.message}`),
  });
  return scene;
}

const PASSING: Record<string, Answer> = {
  [VERSION.join(' ')]: finished(0),
  [STRUCTURED.join(' ')]: finished(0, GOOD_REPLY),
};

function notFoundDialog(detail: string): [string, string, readonly string[]] {
  return [
    'Docker version 17.12.0 or later required.',
    detail,
    ['Install', 'License'],
  ];
}

const ERROR_DIALOG: [string, string, readonly string[]] = [
  'Docker returned an error.',
  'Make sure the Docker daemon is running.',
  ['Show Log'],
];

describe('the first check', () => {
  it('F-0201 AC-48: two queries, and nothing else, pass the check', async () => {
    const scene = sceneOf(PASSING);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.argvs,
      ],
      ['proceed', [VERSION, STRUCTURED]],
    );
  });

  it('F-0201 AC-2: a program that is not there shows the dialog with the value as written, and no third query is made', async () => {
    const scene = sceneOf(
      {
        '--version': {
          kind: 'failed',
          detail: 'spawn no-such-docker-cli-0201 ENOENT',
        },
      },
      {values: ['no-such-docker-cli-0201'], choices: [undefined]},
    );
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.argvs,
      ],
      [
        'stopped',
        [
          notFoundDialog(
            "Command not found: 'no-such-docker-cli-0201'. Check the license for details.",
          ),
        ],
        [VERSION],
      ],
    );
  });

  for (const [button, address] of [
    ['Install', 'https://docs.docker.com/engine/install/'],
    [
      'License',
      'https://www.docker.com/legal/docker-subscription-service-agreement/',
    ],
  ] as const) {
    it(`F-0201 AC-3: ${button} opens its address once and stops`, async () => {
      const scene = sceneOf(
        {'--version': {kind: 'failed', detail: 'spawn dk ENOENT'}},
        {values: ['dk'], choices: [button]},
      );
      deepStrictEqual(
        [
          await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
          scene.opened,
        ],
        ['stopped', [address]],
      );
    });
  }

  for (const value of ['docker', undefined]) {
    it(`F-0201 AC-15: dockerPath ${String(value)} shows only the license hint in the detail`, async () => {
      const scene = sceneOf(
        {'--version': {kind: 'failed', detail: 'spawn docker ENOENT'}},
        {values: [value]},
      );
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(scene.dialogs, [
        notFoundDialog('Check the license for details.'),
      ]);
    });
  }

  it('F-0201 AC-7, AC-32: permission denied names docker whatever the value, and Documentation opens its address', async () => {
    const scene = sceneOf(
      {
        '--version': finished(0),
        [STRUCTURED.join(' ')]: finished(1, '', 'Error: Permission Denied'),
      },
      {values: ['dk-0201'], choices: ['Documentation']},
    );
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.opened,
      ],
      [
        'stopped',
        [
          [
            "Current user does not have permission to run 'docker'.",
            "Try adding the user to the 'docker' group.",
            ['Documentation'],
          ],
        ],
        ['https://docs.docker.com/engine/install/linux-postinstall/'],
      ],
    );
  });

  it('F-0201 AC-21, AC-31: an old engine offers Ignore, which proceeds; the other buttons stop; every call asks again', async () => {
    const oldEngine: Record<string, Answer> = {
      '--version': finished(0),
      [STRUCTURED.join(' ')]: finished(0, OLD_REPLY),
    };
    const scene = sceneOf(oldEngine, {
      choices: ['Ignore', 'Install', undefined, 'Ignore'],
    });
    const results = [];
    for (let call = 0; call < 4; call++) {
      results.push(
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
      );
    }
    deepStrictEqual(
      [results, scene.dialogs[0]?.[2], scene.dialogs.length, scene.opened],
      [
        ['proceed', 'stopped', 'stopped', 'proceed'],
        ['Install', 'License', 'Ignore'],
        4,
        ['https://docs.docker.com/engine/install/'],
      ],
    );
  });

  it('F-0201 AC-8: a reply that names no version passes without a dialog', async () => {
    const scene = sceneOf({
      '--version': finished(0),
      [STRUCTURED.join(' ')]: finished(0, 'not-a-version-string'),
    });
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
      ],
      ['proceed', []],
    );
  });

  for (const code of ['EACCES', 'ENOTDIR']) {
    it(`F-0201 AC-16: a spawn that fails with ${code} shows the engine error dialog`, async () => {
      const scene = sceneOf({
        '--version': {kind: 'failed', detail: `spawn dk ${code}`},
      });
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(scene.dialogs, [ERROR_DIALOG]);
    });
  }

  it('F-0201 AC-16: Show Log reveals the log once and stops', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn dk EACCES'}},
      {choices: ['Show Log']},
    );
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.logRevealed,
      ],
      ['stopped', 1],
    );
  });

  it('F-0201 AC-25: an engine that is not running shows the engine error dialog', async () => {
    const scene = sceneOf({
      '--version': finished(0),
      [STRUCTURED.join(' ')]: finished(
        1,
        '',
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      ),
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(scene.dialogs, [ERROR_DIALOG]);
  });

  it('F-0408 AC-7: a check whose signal was aborted stops with no dialog, whatever the killed queries printed', async () => {
    const scene = sceneOf({
      '--version': finished(0),
      [STRUCTURED.join(' ')]: finished(undefined),
    });
    const answer = await firstCheck(
      scene.dependencies,
      undefined,
      AbortSignal.abort(),
    );
    deepStrictEqual([answer, scene.dialogs], ['stopped', []]);
  });

  it('F-0201 AC-20: a query that never ends is ended at 60 000 ms, and only then is the dialog shown', async () => {
    const scene = sceneOf({'--version': 'never'});
    const checking = firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await Promise.resolve();
    const before = [scene.dialogs.length, scene.aborted.length];
    scene.timers[0]?.callback();
    await checking;
    deepStrictEqual(
      [before, scene.timers[0]?.milliseconds, scene.aborted, scene.dialogs],
      [[0, 0], 60_000, [true], [ERROR_DIALOG]],
    );
  });

  it('F-0201 AC-22: the setting is read at every call', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn x ENOENT'}},
      {values: ['missing-a', 'missing-b']},
    );
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.dialogs.map(dialog => dialog[1]),
      [
        "Command not found: 'missing-a'. Check the license for details.",
        "Command not found: 'missing-b'. Check the license for details.",
      ],
    );
  });

  for (const value of ['~/bin/dk', '/usr/bin/docker --debug']) {
    it(`F-0201 AC-38: ${value} is named as written`, async () => {
      const scene = sceneOf(
        {'--version': {kind: 'failed', detail: 'spawn x ENOENT'}},
        {values: [value]},
      );
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(
        scene.dialogs[0]?.[1],
        `Command not found: '${value}'. Check the license for details.`,
      );
    });
  }

  it('F-0201 BR-1, AC-55: a relative value with no base names the value and runs no query', async () => {
    const scene = sceneOf({}, {values: ['tools/dk']});
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [scene.dialogs[0]?.[1], scene.argvs],
      ["Command not found: 'tools/dk'. Check the license for details.", []],
    );
  });

  it('contracts 6: a value with spaces and quotes reaches the engine unchanged', async () => {
    const scene = sceneOf(PASSING, {values: ["/opt/my docker/dk 'q'"]});
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(scene.files, [
      "/opt/my docker/dk 'q'",
      "/opt/my docker/dk 'q'",
    ]);
  });

  it('contracts 6, R-26: no argv holds a secret of the environment', async () => {
    const scene = sceneOf(PASSING);
    process.env.CONTAINERS_TEST_TOKEN = 'secret-0201';
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    delete process.env.CONTAINERS_TEST_TOKEN;
    deepStrictEqual(
      scene.argvs.flat().filter(word => word.includes('secret-0201')),
      [],
    );
  });

  it('F-0201 7.E1: a spawn that fails with ENOENT is logged with the PATH searched', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn dk ENOENT'}},
      {values: ['dk']},
    );
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(scene.lines, [
      'debug: docker: --version → ENOENT (0 ms)',
      'warn: dk was not found; PATH: /usr/bin:/bin',
    ]);
  });

  it('coverage-117: a spawn that fails with no system code is logged as failed, with no path line', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn dk'}},
      {values: ['dk']},
    );
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [scene.lines, scene.dialogs],
      [['debug: docker: --version → failed (0 ms)'], [ERROR_DIALOG]],
    );
  });
});

describe('the second check', () => {
  for (const [name, answer, expected] of [
    ['an exit of 0', finished(0), {kind: 'passed'}],
    [
      'a spawn failure',
      {kind: 'failed', detail: 'spawn dk ENOENT'},
      {kind: 'failed', detail: 'S339'},
    ],
    [
      'permission denied',
      finished(
        1,
        '',
        'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock',
      ),
      {kind: 'failed', detail: 'S104'},
    ],
    ['another exit', finished(1, '', 'boom'), {kind: 'failed', detail: 'S144'}],
  ] as ReadonlyArray<[string, EngineRunOutcome, unknown]>) {
    it(`F-0201 7.E14, 7.E16: ${name} is ${JSON.stringify(expected)} and shows no dialog`, async () => {
      const scene = sceneOf({version: answer});
      deepStrictEqual(
        [
          await secondCheck(scene.dependencies, undefined, NEVER_ABORTED),
          scene.dialogs,
        ],
        [expected, []],
      );
    });
  }

  it('F-0201 AC-36, AC-46: a query that never ends fails with S144 at 60 000 ms', async () => {
    const scene = sceneOf({version: 'never'});
    const checking = secondCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await Promise.resolve();
    scene.timers[0]?.callback();
    deepStrictEqual(
      [await checking, scene.timers[0]?.milliseconds],
      [{kind: 'failed', detail: 'S144'}, 60_000],
    );
  });

  it('F-0202 AC-39: a daemon that is down starts Docker Desktop, and the repeated query passes with no dialog', async () => {
    const answers: Record<string, Answer> = {
      version: finished(
        1,
        '',
        'failed to connect to the docker API at npipe:////./pipe/docker_engine',
      ),
    };
    const scene = sceneOf(answers);
    const started: string[] = [];
    scene.dependencies.desktop = {
      data: {
        application: 'C:/Docker.exe',
        start: {program: 'Docker.exe', parameters: []},
        listing: {
          program: 'tasklist',
          parameters: [],
          processName: 'Docker.exe',
        },
        recheckIntervalMilliseconds: 1,
        rechecks: {
          running: {kind: 'count', limit: 2},
          started: {kind: 'count', limit: 2},
        },
      },
      installed: () => Promise.resolve(true),
      running: () => Promise.resolve(false),
      start: () => {
        started.push('start');
        answers.version = finished(0);
        return Promise.resolve();
      },
      wait: () => Promise.resolve(),
      now: () => 0,
    };
    deepStrictEqual(
      [
        await secondCheck(scene.dependencies, undefined, NEVER_ABORTED),
        started,
        scene.dialogs,
      ],
      [{kind: 'passed'}, ['start'], []],
    );
  });

  it('F-0201 BR-1: a relative value with no base fails with S339 and runs nothing', async () => {
    const scene = sceneOf({}, {values: ['tools/dk']});
    deepStrictEqual(
      [
        await secondCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.argvs,
      ],
      [{kind: 'failed', detail: 'S339'}, []],
    );
  });
});

describe('the first check, when Docker Desktop is started (card containers-200)', () => {
  /** Start data for a host whose application is installed, with the given bound. */
  function desktopOf(
    started: () => void,
    waits: number[],
    options: {running?: boolean; limit?: number} = {},
  ): NonNullable<PreflightDependencies['desktop']> {
    return {
      data: {
        application: 'C:/Docker.exe',
        start: {program: 'Docker.exe', parameters: []},
        listing: {
          program: 'tasklist',
          parameters: [],
          processName: 'Docker.exe',
        },
        recheckIntervalMilliseconds: 5,
        rechecks: {
          running: {kind: 'count', limit: options.limit ?? 2},
          started: {kind: 'count', limit: options.limit ?? 2},
        },
      },
      installed: () => Promise.resolve(true),
      running: () => Promise.resolve(options.running ?? false),
      start: () => {
        started();
        return Promise.resolve();
      },
      wait: milliseconds => {
        waits.push(milliseconds);
        return Promise.resolve();
      },
      now: () => 0,
    };
  }

  const DOWN = finished(
    1,
    '',
    'failed to connect to the docker API at npipe:////./pipe/docker_engine',
  );

  it('F-0202 AC-23, AC-24: a structured query that finds the daemon down starts Docker Desktop, and the re-check passes with no dialog', async () => {
    const answers: Record<string, Answer> = {
      ...PASSING,
      [STRUCTURED.join(' ')]: DOWN,
    };
    const scene = sceneOf(answers);
    const waits: number[] = [];
    scene.dependencies.desktop = desktopOf(() => {
      answers[STRUCTURED.join(' ')] = finished(0, GOOD_REPLY);
    }, waits);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        waits,
        scene.dialogs,
      ],
      ['proceed', [5], []],
    );
  });

  it('F-0201 AC-20 (card #3784): a re-check after Docker Desktop was started has a budget of its own, whatever the first attempt spent', async () => {
    const answers: Record<string, Answer> = {};
    const scene = sceneOf(answers);
    answers[VERSION.join(' ')] = () => {
      scene.now += 40_000;
      return finished(0);
    };
    answers[STRUCTURED.join(' ')] = DOWN;
    scene.dependencies.desktop = desktopOf(() => {
      answers[STRUCTURED.join(' ')] = finished(0, GOOD_REPLY);
    }, []);
    const result = await firstCheck(
      scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    deepStrictEqual(
      [result, scene.timers.map(timer => timer.milliseconds)],
      ['proceed', [60_000, 20_000, 60_000, 20_000]],
    );
  });

  it('F-0202 AC-24: a daemon that stays down after the re-checks shows the check’s own dialog once', async () => {
    const scene = sceneOf({...PASSING, [STRUCTURED.join(' ')]: DOWN});
    const waits: number[] = [];
    let starts = 0;
    scene.dependencies.desktop = desktopOf(
      () => {
        starts += 1;
      },
      waits,
      {limit: 2},
    );
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        starts,
        waits,
        scene.dialogs.length,
      ],
      ['stopped', 1, [5, 5], 1],
    );
  });

  it('F-0202 AC-44: a Docker Desktop that already runs is not started again', async () => {
    const scene = sceneOf({...PASSING, [STRUCTURED.join(' ')]: DOWN});
    let starts = 0;
    scene.dependencies.desktop = desktopOf(
      () => {
        starts += 1;
      },
      [],
      {running: true, limit: 1},
    );
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(starts, 0);
  });

  it('F-0202 AC-32: a check cancelled during the re-checks ends stopped with no dialog', async () => {
    const scene = sceneOf({...PASSING, [STRUCTURED.join(' ')]: DOWN});
    const controller = new AbortController();
    const desktop = desktopOf(() => undefined, []);
    scene.dependencies.desktop = {
      ...desktop,
      wait: () => {
        controller.abort();
        return Promise.resolve();
      },
    };
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, controller.signal),
        scene.dialogs,
      ],
      ['stopped', []],
    );
  });
});

describe('the queries of the host requirements check (card containers-202)', () => {
  const INFO = 'info --format {{json .}}';
  const LISTED =
    'ps -a -q --filter label=devcontainer.local_folder=/w/p --filter label=devcontainer.config_file=/w/p/.devcontainer/devcontainer.json';
  const LABEL =
    'inspect --format {{index .Config.Labels "devcontainer.metadata"}} abc123';
  const IDENTITY = {
    folder: '/w/p',
    configFile: '/w/p/.devcontainer/devcontainer.json',
  };

  it('F-0206 BR-1, BR-2: the daemon’s figures are read from docker info, and none when it fails or prints no figures', async () => {
    function figures(answer: EngineRunOutcome) {
      return daemonFigures(
        sceneOf({[INFO]: answer}).dependencies,
        undefined,
        NEVER_ABORTED,
      );
    }
    deepStrictEqual(
      [
        await figures(
          finished(0, '{"NCPU":8,"MemTotal":1000,"Runtimes":{"nvidia":{}}}'),
        ),
        await figures(finished(1, '', 'down')),
        await figures(finished(0, 'not json')),
      ],
      [{cpus: 8, memory: 1000, nvidia: true}, undefined, undefined],
    );
  });

  it('F-0206 BR-1: the figures of a docker that is not found are none, and nothing is run', async () => {
    const scene = sceneOf({}, {values: ['tools/dk']});
    deepStrictEqual(
      [
        await daemonFigures(scene.dependencies, undefined, NEVER_ABORTED),
        scene.argvs,
      ],
      [undefined, []],
    );
  });

  it('F-0206 BR-13: an image the engine does not hold gives the first line of the inspect’s message, and a local image or no docker gives none', async () => {
    const INSPECT = 'image inspect --format {{.Id}} -- r/i:1';
    function reason(answers: Record<string, EngineRunOutcome>) {
      return imageMissingReason(
        sceneOf(answers).dependencies,
        undefined,
        'r/i:1',
        NEVER_ABORTED,
      );
    }
    deepStrictEqual(
      [
        await reason({
          [INSPECT]: finished(1, '', 'Error: No such image: r/i:1\nmore\n'),
        }),
        await reason({[INSPECT]: finished(1, '', '')}),
        await reason({[INSPECT]: finished(0, 'sha256:abc\n')}),
        await imageMissingReason(
          sceneOf({}, {values: ['tools/dk']}).dependencies,
          undefined,
          'r/i:1',
          NEVER_ABORTED,
        ),
      ],
      ['Error: No such image: r/i:1', 'exit status 1', undefined, undefined],
    );
  });

  it('F-0206 BR-13: an image that starts with a dash or holds an unsubstituted ${...} reaches the inspect as a name after the end of the options, and is reported as missing', async () => {
    const dashed = sceneOf({
      'image inspect --format {{.Id}} -- --all': finished(
        1,
        '',
        'Error: No such image: --all\n',
      ),
    });
    const variable = sceneOf({
      'image inspect --format {{.Id}} -- ${localEnv:IMAGE}': finished(
        1,
        '',
        'Error: No such image: ${localEnv:IMAGE}\n',
      ),
    });
    deepStrictEqual(
      [
        await imageMissingReason(
          dashed.dependencies,
          undefined,
          '--all',
          NEVER_ABORTED,
        ),
        await imageMissingReason(
          variable.dependencies,
          undefined,
          '${localEnv:IMAGE}',
          NEVER_ABORTED,
        ),
        dashed.argvs,
        variable.argvs,
      ],
      [
        'Error: No such image: --all',
        'Error: No such image: ${localEnv:IMAGE}',
        [['image', 'inspect', '--format', '{{.Id}}', '--', '--all']],
        [
          [
            'image',
            'inspect',
            '--format',
            '{{.Id}}',
            '--',
            '${localEnv:IMAGE}',
          ],
        ],
      ],
    );
  });

  it('F-0206 BR-18, AC-36: the container made for the folder and the configuration gives the requirements its label records', async () => {
    const scene = sceneOf({
      [LISTED]: finished(0, 'abc123\n'),
      [LABEL]: finished(
        0,
        '[{"hostRequirements":{"cpus":16}},{"id":"feature"}]\n',
      ),
    });
    deepStrictEqual(
      await containerRequirements(
        scene.dependencies,
        undefined,
        IDENTITY,
        NEVER_ABORTED,
      ),
      {cpus: 16, needsGpu: false},
    );
  });

  it('F-0206 BR-18, AC-36: with no container, an empty label, a failing list or a failing inspect there are no requirements', async () => {
    function requirements(answers: Record<string, EngineRunOutcome>) {
      return containerRequirements(
        sceneOf(answers).dependencies,
        undefined,
        IDENTITY,
        NEVER_ABORTED,
      );
    }
    deepStrictEqual(
      [
        await requirements({[LISTED]: finished(0, '\n')}),
        await requirements({
          [LISTED]: finished(0, 'abc123\n'),
          [LABEL]: finished(0, '\n'),
        }),
        await requirements({[LISTED]: finished(1, '', 'down')}),
        await requirements({
          [LISTED]: finished(0, 'abc123\n'),
          [LABEL]: finished(1, '', 'gone'),
        }),
      ],
      [undefined, undefined, undefined, undefined],
    );
  });
});

describe('the first check, when the version reply names no server (card containers-108)', () => {
  /** `podman version --format '{{json .}}'` as Podman 5.8.9 rootless answered it: a client and no server. */
  const PODMAN_REPLY =
    '{"Client":{"APIVersion":"5.8.9","Version":"5.8.9","GoVersion":"go1.26.9-X:nodwarf5","GitCommit":"40030f4073bd4e1bf4f2fd9df2f6952b4d9d350a","BuiltTime":"Mon Oct 12 00:00:00 2026","Built":1791763200,"OsArch":"linux/amd64","Os":"linux"}}';

  /** What the first check gave over this reply to the structured query, and the lines it logged about the API check. */
  async function checked(reply: string) {
    const scene = sceneOf({
      [VERSION.join(' ')]: finished(0),
      [STRUCTURED.join(' ')]: finished(0, reply),
    });
    return {
      result: await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
      lines: scene.lines.filter(line => line.includes('API check')),
      dialogs: scene.dialogs.length,
    };
  }

  it('F-0201 AC-4, containers-108: the reply of Podman passes, and the skipped API check is logged once at info', async () => {
    deepStrictEqual(await checked(PODMAN_REPLY), {
      result: 'proceed',
      lines: [
        "info: the engine's version reply names no server API version; the API check was skipped",
      ],
      dialogs: 0,
    });
  });

  it('F-0201 BR-5, containers-108: the reply of Docker, which names a server, logs nothing of the API check', async () => {
    deepStrictEqual(await checked(GOOD_REPLY), {
      result: 'proceed',
      lines: [],
      dialogs: 0,
    });
  });

  it('containers-108: a first check whose client query failed has no version reply to say anything about', async () => {
    const scene = sceneOf({
      [VERSION.join(' ')]: finished(1),
      [STRUCTURED.join(' ')]: finished(0, PODMAN_REPLY),
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.lines.filter(line => line.includes('API check')),
      [],
    );
  });
});

describe('the current context', () => {
  for (const [name, answer, expected] of [
    ['default', finished(0, 'default\n'), undefined],
    ['a named context', finished(0, 'desktop-linux\n'), 'desktop-linux'],
    ['an empty answer', finished(0, ''), undefined],
  ] as ReadonlyArray<[string, EngineRunOutcome, string | undefined]>) {
    it(`F-0501 BR-2a: ${name} gives ${String(expected)}`, async () => {
      const scene = sceneOf({'context show': answer});
      deepStrictEqual(
        await currentContext(scene.dependencies, undefined, NEVER_ABORTED),
        expected,
      );
    });
  }

  for (const [name, answer, line] of [
    [
      'an exit of 125, as Podman answers a command it does not have',
      finished(125),
      'debug: the Docker context could not be read: 125',
    ],
    [
      'an exit of 1',
      finished(1),
      'debug: the Docker context could not be read: 1',
    ],
    [
      'a query that did not finish',
      finished(undefined),
      'warn: the Docker context could not be read: signal',
    ],
    [
      'a spawn that fails',
      {kind: 'failed', detail: 'spawn dk ENOENT'},
      'warn: the Docker context could not be read: ENOENT',
    ],
  ] as ReadonlyArray<[string, EngineRunOutcome, string]>) {
    it(`F-0501 BR-2a: ${name} gives no context and is logged`, async () => {
      const scene = sceneOf({'context show': answer});
      deepStrictEqual(
        [
          await currentContext(scene.dependencies, undefined, NEVER_ABORTED),
          scene.lines.filter(entry => entry.includes('could not be read')),
        ],
        [undefined, [line]],
      );
    });
  }

  it('F-0501 BR-2a: a relative value with no base gives no context and is logged', async () => {
    const scene = sceneOf({}, {values: ['tools/dk']});
    deepStrictEqual(
      [
        await currentContext(scene.dependencies, undefined, NEVER_ABORTED),
        scene.lines,
      ],
      [undefined, ['warn: the Docker context could not be read: not found']],
    );
  });
});

describe('what the engine says of its contexts (card containers-142)', () => {
  for (const [name, answer, expected] of [
    [
      'a named context',
      finished(0, 'desktop-linux\n'),
      {kind: 'context', name: 'desktop-linux'},
    ],
    ['an empty answer', finished(0, ''), {kind: 'context', name: ''}],
    ['an exit of 125, as Podman answers', finished(125), {kind: 'noContexts'}],
    ['a query that did not finish', finished(undefined), {kind: 'unreadable'}],
    [
      'a spawn that fails',
      {kind: 'failed', detail: 'spawn dk ENOENT'},
      {kind: 'unreadable'},
    ],
  ] as ReadonlyArray<[string, EngineRunOutcome, unknown]>) {
    it(`F-0205 BR-17: ${name} gives ${JSON.stringify(expected)}`, async () => {
      const scene = sceneOf({'context show': answer});
      deepStrictEqual(
        await contextState(scene.dependencies, undefined, NEVER_ABORTED),
        expected,
      );
    });
  }

  it('F-0205 BR-17: a relative value with no base is unreadable', async () => {
    const scene = sceneOf({}, {values: ['tools/dk']});
    deepStrictEqual(
      await contextState(scene.dependencies, undefined, NEVER_ABORTED),
      {kind: 'unreadable'},
    );
  });

  const INSPECT =
    'context inspect default --format {{json .Endpoints.docker.Host}}';

  for (const [name, answer, expected] of [
    [
      'a text endpoint',
      finished(0, '"unix:///var/run/docker.sock"\n'),
      'unix:///var/run/docker.sock',
    ],
    ['a null endpoint', finished(0, 'null\n'), undefined],
    ['an answer that is no JSON', finished(0, 'oops'), undefined],
    ['a failed query', finished(1), undefined],
  ] as ReadonlyArray<[string, EngineRunOutcome, string | undefined]>) {
    it(`F-0205 BR-17: ${name} gives ${String(expected)}, for the default context named by an empty text`, async () => {
      const scene = sceneOf({[INSPECT]: answer});
      deepStrictEqual(
        await contextEndpoint(scene.dependencies, undefined, '', NEVER_ABORTED),
        expected,
      );
    });
  }

  it('F-0205 BR-17: a named context is inspected by its name, and a relative value with no base gives nothing', async () => {
    const scene = sceneOf({
      'context inspect box --format {{json .Endpoints.docker.Host}}': finished(
        0,
        '"tcp://box:2376"',
      ),
    });
    const relative = sceneOf({}, {values: ['tools/dk']});
    deepStrictEqual(
      [
        await contextEndpoint(
          scene.dependencies,
          undefined,
          'box',
          NEVER_ABORTED,
        ),
        await contextEndpoint(
          relative.dependencies,
          undefined,
          'box',
          NEVER_ABORTED,
        ),
      ],
      ['tcp://box:2376', undefined],
    );
  });
});

describe('the key of the effective engine (card containers-142)', () => {
  const TRUSTED = {folder: undefined, trusted: true};

  const NO_SETTINGS: EngineSources = {
    containersEnvironment: undefined,
    dockerEnvironment: undefined,
    dockerHost: undefined,
    certPath: undefined,
    tlsVerify: undefined,
    processEnvironment: {},
  };
  const ENDPOINT =
    'context inspect box --format {{json .Endpoints.docker.Host}}';

  it('F-0205 BR-17: the current context and its endpoint make the key, so a switch changes it', async () => {
    const first = sceneOf({
      'context show': finished(0, 'box\n'),
      [ENDPOINT]: finished(0, '"tcp://box:2376"'),
    });
    const second = sceneOf({
      'context show': finished(0, 'default\n'),
      'context inspect default --format {{json .Endpoints.docker.Host}}':
        finished(0, '"unix:///var/run/docker.sock"'),
    });
    const keys = [
      await effectiveEngineKey(
        NO_SETTINGS,
        first.dependencies,
        TRUSTED,
        NEVER_ABORTED,
      ),
      await effectiveEngineKey(
        NO_SETTINGS,
        second.dependencies,
        TRUSTED,
        NEVER_ABORTED,
      ),
    ];
    deepStrictEqual(
      [keys[0] !== keys[1], keys[1]?.includes('"context":"default"')],
      [true, true],
    );
  });

  it('F-0205 AC-39, BR-17: a host or a context from a setting names the engine alone, and no command runs', async () => {
    const scene = sceneOf({});
    deepStrictEqual(
      [
        await effectiveEngineKey(
          {...NO_SETTINGS, dockerHost: 'tcp://far:2376'},
          scene.dependencies,
          TRUSTED,
          NEVER_ABORTED,
        ),
        await effectiveEngineKey(
          {...NO_SETTINGS, processEnvironment: {DOCKER_CONTEXT: 'fixed'}},
          scene.dependencies,
          TRUSTED,
          NEVER_ABORTED,
        ),
        scene.argvs,
      ],
      ['{"DOCKER_HOST":"tcp://far:2376"}', '{"DOCKER_CONTEXT":"fixed"}', []],
    );
  });

  it('F-0205 BR-17: an engine without contexts is noContexts, and one that cannot be read has no key', async () => {
    const podman = sceneOf({'context show': finished(125)});
    const broken = sceneOf({'context show': finished(undefined)});
    const noEndpoint = sceneOf({
      'context show': finished(0, 'box\n'),
      [ENDPOINT]: finished(1),
    });
    deepStrictEqual(
      [
        await effectiveEngineKey(
          NO_SETTINGS,
          podman.dependencies,
          TRUSTED,
          NEVER_ABORTED,
        ),
        await effectiveEngineKey(
          NO_SETTINGS,
          broken.dependencies,
          TRUSTED,
          NEVER_ABORTED,
        ),
        await effectiveEngineKey(
          NO_SETTINGS,
          noEndpoint.dependencies,
          TRUSTED,
          NEVER_ABORTED,
        ),
      ],
      ['noContexts', undefined, undefined],
    );
  });

  it('F-0201 AC-55, F-0205 BR-17: a relative dockerPath is the folder’s own file, so with the folder untrusted no command runs and there is no key, and once it is trusted the program is run', async () => {
    const untrusted = sceneOf({}, {values: ['tools/dk']});
    const trusted = sceneOf({}, {values: ['tools/dk']});
    const folder = '/work/untrusted-folder';
    deepStrictEqual(
      [
        await effectiveEngineKey(
          NO_SETTINGS,
          untrusted.dependencies,
          {folder, trusted: false},
          NEVER_ABORTED,
        ),
        untrusted.argvs,
        await effectiveEngineKey(
          NO_SETTINGS,
          trusted.dependencies,
          {folder, trusted: true},
          NEVER_ABORTED,
        ),
        trusted.argvs.length > 0,
      ],
      [undefined, [], 'noContexts', true],
    );
  });

  describe('over an ssh Docker host (card containers-173)', () => {
    const DENIED = finished(
      1,
      '',
      'error during connect: stderr=user@box: Permission denied (publickey).',
    );

    it('F-0205 AC-12a, 7.E4: a host that starts with a dash shows the dialog with the host and runs no query', async () => {
      const scene = sceneOf(PASSING, {
        endpoint: 'ssh://user@-badhost:22',
        choices: [undefined],
      });
      deepStrictEqual(
        [
          await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
          scene.dialogs,
          scene.argvs,
        ],
        [
          'stopped',
          [['Hostname must not start with a dash: -badhost', '', ['Show Log']]],
          [],
        ],
      );
    });

    it('F-0205 AC-7, AC-8: a refused key shows the S056 dialog, and Show Log reveals the log', async () => {
      const scene = sceneOf(
        {'--version': DENIED},
        {endpoint: 'ssh://user@box', choices: ['Show Log']},
      );
      deepStrictEqual(
        [
          await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
          scene.dialogs,
          scene.logRevealed,
        ],
        [
          'stopped',
          [
            [
              "Cannot connect to Docker daemon using 'ssh'.",
              'Make sure public/private keys are set up for connecting without keyboard interaction.',
              ['Show Log'],
            ],
          ],
          1,
        ],
      );
    });

    it('F-0205 BR-8: nothing of a failure is remembered, so the next check asks the engine again', async () => {
      const scene = sceneOf(
        {'--version': DENIED},
        {endpoint: 'ssh://user@box', choices: [undefined, undefined]},
      );
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(
        [scene.argvs, scene.dialogs.length],
        [[VERSION, VERSION], 2],
      );
    });

    it('F-0205 BR-5: a Permission denied from an engine that is not over ssh keeps the permission dialog', async () => {
      const scene = sceneOf(
        {'--version': finished(1, '', 'permission denied')},
        {endpoint: 'unix:///var/run/docker.sock', choices: [undefined]},
      );
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(
        scene.dialogs[0]?.[0],
        "Current user does not have permission to run 'docker'.",
      );
    });
  });

  describe('the endpoint in effect (card containers-173)', () => {
    it('F-0205 BR-17: a host setting is the endpoint, a context from the environment is that context’s, and the current context is the last resort', async () => {
      function inspect(name: string): string {
        return `context inspect ${name} --format {{json .Endpoints.docker.Host}}`;
      }
      const scene = sceneOf({
        'context show': finished(0, 'box\n'),
        [inspect('box')]: finished(0, '"ssh://user@box"'),
        [inspect('fixed')]: finished(0, '"tcp://far:2376"'),
      });
      deepStrictEqual(
        [
          await endpointInEffect(
            {...NO_SETTINGS, dockerHost: 'ssh://h'},
            scene.dependencies,
            undefined,
            NEVER_ABORTED,
          ),
          await endpointInEffect(
            {...NO_SETTINGS, processEnvironment: {DOCKER_CONTEXT: 'fixed'}},
            scene.dependencies,
            undefined,
            NEVER_ABORTED,
          ),
          await endpointInEffect(
            NO_SETTINGS,
            scene.dependencies,
            undefined,
            NEVER_ABORTED,
          ),
        ],
        ['ssh://h', 'tcp://far:2376', 'ssh://user@box'],
      );
    });

    it('F-0205 BR-17: an engine without contexts, and one whose context cannot be read, have no endpoint', async () => {
      const without = sceneOf({'context show': finished(125)});
      const unreadable = sceneOf({
        'context show': {kind: 'failed', detail: 'spawn ENOENT'},
      });
      deepStrictEqual(
        [
          await endpointInEffect(
            NO_SETTINGS,
            without.dependencies,
            undefined,
            NEVER_ABORTED,
          ),
          await endpointInEffect(
            NO_SETTINGS,
            unreadable.dependencies,
            undefined,
            NEVER_ABORTED,
          ),
        ],
        [undefined, undefined],
      );
    });
  });
});

/** Waits for the promises the check has pending, which a fake timer does not end. */
function settle(): Promise<void> {
  return new Promise(resolve => {
    setImmediate(resolve);
  });
}

describe('the queries of one attempt of the first check share one budget (card #3784, F-0201 AC-20)', () => {
  /** A scene whose endpoint read runs the engine's `context show` as the editor's does, over the budget it is given. */
  function sceneWithRead(answers: Record<string, Answer>): Scene {
    const scene = sceneOf(answers);
    scene.dependencies.endpoint = (base, cancellation, budget) =>
      contextState(
        budget === undefined
          ? scene.dependencies
          : {...scene.dependencies, queryBudget: budget},
        base,
        cancellation,
      ).then(() => undefined);
    return scene;
  }

  it('F-0201 AC-20: a context read that never ends gives the dialog at 60 000 ms, not at 120 000, and no --version starts', async () => {
    const scene = sceneWithRead({
      'context show': 'never',
      '--version': 'never',
    });
    const checking = firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await settle();
    scene.now = 60_000;
    scene.timers[0]?.callback();
    await checking;
    deepStrictEqual(
      [
        scene.argvs,
        scene.timers.map(timer => timer.milliseconds),
        scene.dialogs,
      ],
      [[['context', 'show']], [60_000], [ERROR_DIALOG]],
    );
  });

  it('F-0201 AC-20: a context read that fails at 10 000 ms leaves the first query 50 000 ms', async () => {
    const answers: Record<string, Answer> = {'--version': 'never'};
    const scene = sceneWithRead(answers);
    answers['context show'] = () => {
      scene.now = 10_000;
      return finished(1, '', 'no such command');
    };
    const checking = firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await settle();
    scene.timers[1]?.callback();
    await checking;
    deepStrictEqual(
      [scene.timers.map(timer => timer.milliseconds), scene.dialogs],
      [[60_000, 50_000], [ERROR_DIALOG]],
    );
  });

  it('F-0201 AC-20: the time a box is open does not count, so that it moves the dialog by as long', async () => {
    const scene = sceneWithRead({
      'context show': 'never',
      '--version': 'never',
    });
    const boxes = boxesOf();
    scene.dependencies.boxes = boxes.counter;
    const checking = firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await settle();
    scene.now = 30_000;
    boxes.change(1);
    scene.now = 50_000;
    boxes.change(0);
    const waits = [
      scene.timers[0]?.stopped,
      scene.timers.map(timer => timer.milliseconds),
    ];
    scene.now = 80_000;
    scene.timers[1]?.callback();
    await checking;
    deepStrictEqual(
      [waits, scene.dialogs],
      [[true, [60_000, 30_000]], [ERROR_DIALOG]],
    );
  });
});
