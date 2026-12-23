import {offerFakesOf} from './fake-offer-ports.ts';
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
  dockerResolves,
  type EngineDialogPort,
  engineCheckStamper,
  firstCheck,
  firstCheckEnd,
  type FirstCheckResult,
  type PreflightDependencies,
  secondCheck,
} from '../../src/engine/preflight.ts';
import {mementoOf} from './offer-memento.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';
import {
  effectiveEngineKey,
  endpointInEffect,
  endpointKeyOf,
} from '../../src/engine/engine-key.ts';
import type {EngineSources} from '../../src/engine/effective-engine.ts';
import {hostCheckDependencies} from '../../src/engine/first-check-host.ts';

const NEVER_ABORTED = new AbortController().signal;

const GOOD_REPLY = '{"Server":{"ApiVersion":"1.51"}}';
const OLD_REPLY = '{"Server":{"ApiVersion":"1.30"}}';

/** How the scripted engine answers an argv: a finished run, a failed spawn, or a run that never ends on its own. */
type Answer = EngineRunOutcome | 'never';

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
  /** The icon and the close affordances of each dialog shown with its own icon or close. */
  modals: Array<[string, string[]]>;
  opened: string[];
  logRevealed: number;
  /** How many times a dialog's button ran Install Docker in WSL. */
  installs: number;
  lines: string[];
  timers: Array<{milliseconds: number; callback: () => void; stopped: boolean}>;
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
    /** Whether the endpoint lookup never ends until its cancellation aborts. */
    endpointHangs?: boolean;
  } = {},
): Scene {
  const sink = new MemorySink();
  const scene: Scene = {
    dependencies: undefined as unknown as PreflightDependencies,
    files: [],
    argvs: [],
    aborted: [],
    dialogs: [],
    modals: [],
    opened: [],
    logRevealed: 0,
    installs: 0,
    lines: [],
    timers: [],
  };
  const values = [...(options.values ?? ['docker'])];
  const choices = [...(options.choices ?? [])];
  const engine: EngineHost = {
    run: (argv: readonly string[], input, runOptions: EngineOptions) => {
      scene.argvs.push([...argv]);
      const answer = answers[argv.join(' ')] ?? finished(1, '', 'unscripted');
      if (answer === 'never' || answer.kind === 'ran') {
        runOptions.started?.();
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
    showModal: (icon, message, detail, buttons) => {
      scene.dialogs.push([message, detail, buttons.map(each => each.title)]);
      scene.modals.push([
        icon,
        buttons
          .filter(each => each.isCloseAffordance === true)
          .map(each => each.title),
      ]);
      return Promise.resolve(choices.shift());
    },
    openExternal: address => {
      scene.opened.push(address);
      return Promise.resolve(undefined);
    },
    installInWSL: () => {
      scene.installs += 1;
      return Promise.resolve();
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
    clock: () => 0,
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    searchPath: () => '/usr/bin:/bin',
    ...(options.endpointHangs === true
      ? {
          endpoint: (base: string | undefined, cancellation: AbortSignal) =>
            new Promise<string | undefined>(resolve => {
              cancellation.addEventListener('abort', () => {
                scene.aborted.push(true);
                resolve(undefined);
              });
            }),
        }
      : options.endpoint === undefined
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

  it('F-0202 AC-4: an engine error of the client version query logs one error line with the query and the line breaks of the answer as "; "', async () => {
    const scene = sceneOf({
      '--version': finished(1, '', 'Cannot connect\nIs the daemon running?\n'),
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.lines.filter(line => line.startsWith('error: ')),
      [
        'error: the Docker daemon did not answer `docker --version`: Cannot connect; Is the daemon running?',
      ],
    );
  });

  it('F-0202 AC-4: an engine error of the structured version query logs the line with that query’s arguments', async () => {
    const scene = sceneOf({
      '--version': finished(0),
      [STRUCTURED.join(' ')]: finished(1, '', 'failed to connect'),
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.lines.filter(line => line.startsWith('error: ')),
      [
        'error: the Docker daemon did not answer `docker version --format {{json .}}`: failed to connect',
      ],
    );
  });

  it('F-0202 AC-4: a passing check logs no error line', async () => {
    const scene = sceneOf(PASSING);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.lines.filter(line => line.startsWith('error: ')),
      [],
    );
  });

  it('F-0202 AC-4: a program that is not there logs no error line of its own', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn no-such-docker ENOENT'}},
      {values: ['no-such-docker']},
    );
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      scene.lines.filter(line => line.startsWith('error: ')),
      [],
    );
  });

  it('F-0202 AC-4: a program that cannot be started for another reason than its absence is an engine error with no daemon answer to log', async () => {
    const scene = sceneOf({
      '--version': {kind: 'failed', detail: 'spawn docker EACCES'},
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [scene.dialogs, scene.lines.filter(line => line.startsWith('error: '))],
      [[ERROR_DIALOG], []],
    );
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

  it('F-0201 AC-20, BR-14: a context lookup that never ends is cut at 60 000 ms and the check shows the engine error with no query run', async () => {
    const scene = sceneOf({}, {endpointHangs: true});
    const checking = firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await Promise.resolve();
    scene.timers[0]?.callback();
    deepStrictEqual(
      [
        await checking,
        scene.timers[0]?.milliseconds,
        scene.argvs,
        scene.aborted,
        scene.dialogs,
      ],
      ['stopped', 60_000, [], [true], [ERROR_DIALOG]],
    );
  });

  it('F-0201 BR-14: a lookup that ends in time stops its deadline, and the queries run with their own timers', async () => {
    const scene = sceneOf(PASSING, {endpoint: 'unix:///var/run/docker.sock'});
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.timers.map(timer => timer.stopped),
        scene.argvs,
      ],
      ['proceed', [true, true, true], [VERSION, STRUCTURED]],
    );
  });

  /** What a check cancelled while its lookup hangs gives: the result, the dialogs and the lookup-cut-off lines; the deadline fires too when `deadlineFires`. */
  async function cancelledInLookup(
    deadlineFires: boolean,
  ): Promise<[string, unknown[], string[]]> {
    const scene = sceneOf({}, {endpointHangs: true});
    const cancelled = new AbortController();
    const checking = firstCheck(
      scene.dependencies,
      undefined,
      cancelled.signal,
    );
    await Promise.resolve();
    cancelled.abort();
    if (deadlineFires) {
      scene.timers[0]?.callback();
    }
    return [
      await checking,
      scene.dialogs,
      scene.lines.filter(line => line.includes('did not finish')),
    ];
  }

  it('F-0201 AC-20: a check cancelled during the lookup is stopped with no dialog', async () => {
    deepStrictEqual(await cancelledInLookup(false), ['stopped', [], []]);
  });

  it('F-0201 AC-20: a check cancelled as the lookup deadline fires is stopped with no dialog and no warning of a lookup cut off', async () => {
    deepStrictEqual(await cancelledInLookup(true), ['stopped', [], []]);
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

describe('the first check for a picker that opens while it runs (card #4756)', () => {
  it('F-0601 PRE-1, F-0101 AC-20: a pass is reported started once, at the first query only, and ends passed', async () => {
    const scene = sceneOf(PASSING);
    const starts: string[] = [];
    deepStrictEqual(
      [
        await firstCheckEnd(scene.dependencies, undefined, NEVER_ABORTED, () =>
          starts.push(String(scene.argvs.length)),
        ),
        starts,
      ],
      ['passed', ['1']],
    );
  });

  it('F-0601 PRE-1, F-0101 AC-20: a start of a Docker run of the endpoint lookup, before any query of the check, is reported too', async () => {
    const scene = sceneOf(PASSING);
    const starts: string[] = [];
    const looked: PreflightDependencies = {
      ...scene.dependencies,
      endpoint: (base, cancellation, started) => {
        started?.();
        return Promise.resolve(undefined);
      },
    };
    deepStrictEqual(
      [
        await firstCheckEnd(looked, undefined, NEVER_ABORTED, () =>
          starts.push(String(scene.argvs.length)),
        ),
        starts,
      ],
      ['passed', ['0', '1']],
    );
  });

  it('F-0601 PRE-1 (a): a program that cannot start is never reported started, and its dialog stops', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn docker ENOENT'}},
      {choices: [undefined]},
    );
    const starts: string[] = [];
    deepStrictEqual(
      [
        await firstCheckEnd(scene.dependencies, undefined, NEVER_ABORTED, () =>
          starts.push('started'),
        ),
        starts,
        scene.dialogs.length,
      ],
      ['stopped', [], 1],
    );
  });

  it('F-0601 PRE-1 (c): an old engine’s Ignore ends ignored, and its other buttons stopped', async () => {
    const scene = sceneOf(
      {
        '--version': finished(0),
        [STRUCTURED.join(' ')]: finished(0, OLD_REPLY),
      },
      {choices: ['Ignore', 'Install']},
    );
    deepStrictEqual(
      [
        await firstCheckEnd(scene.dependencies, undefined, NEVER_ABORTED),
        await firstCheckEnd(scene.dependencies, undefined, NEVER_ABORTED),
      ],
      ['ignored', 'stopped'],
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
    scene.dependencies.platform = 'darwin';
    scene.dependencies.desktop = {
      data: {
        installation: {kind: 'file', path: 'C:/Docker.exe'},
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

/** Start data for a host whose application is installed, with the given bound. */
function desktopOf(
  started: () => void,
  waits: number[],
  options: {running?: boolean; limit?: number} = {},
): NonNullable<PreflightDependencies['desktop']> {
  return {
    data: {
      installation: {kind: 'file', path: 'C:/Docker.exe'},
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

describe('the first check, when Docker Desktop is started (card containers-200)', () => {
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
    scene.dependencies.platform = 'darwin';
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

  it('F-0202 AC-48 (stamps): a check whose version query fails stamps its steps in order with the time since the stamper began, and a daemon found down on a host that can start Docker Desktop stamps the installed lookup too', async () => {
    const lines = [];
    for (const withDesktop of [false, true]) {
      const sink = new MemorySink();
      let now = 0;
      const stamp = engineCheckStamper(
        createLogger(sink, {minimumLevel: () => 'debug'}),
        () => {
          now += 10;
          return now;
        },
      );
      const scene = sceneOf(
        {...PASSING, [STRUCTURED.join(' ')]: DOWN},
        {choices: [undefined]},
      );
      scene.dependencies = {...scene.dependencies, stamp};
      if (withDesktop) {
        scene.dependencies.desktop = desktopOf(() => undefined, [], {
          limit: 0,
        });
      }
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      lines.push(sink.lines.map(line => line.message));
    }
    deepStrictEqual(lines, [
      [
        'engine check: executable +10 ms',
        'engine check: endpoint +20 ms',
        'engine check: spawn --version +30 ms',
        'engine check: spawned --version +40 ms',
        'engine check: exited --version +50 ms',
        'engine check: spawn version --format {{json .}} +60 ms',
        'engine check: spawned version --format {{json .}} +70 ms',
        'engine check: exited version --format {{json .}} +80 ms',
        'engine check: outcome +90 ms',
        'engine check: dialog +100 ms',
      ],
      [
        'engine check: executable +10 ms',
        'engine check: endpoint +20 ms',
        'engine check: spawn --version +30 ms',
        'engine check: spawned --version +40 ms',
        'engine check: exited --version +50 ms',
        'engine check: spawn version --format {{json .}} +60 ms',
        'engine check: spawned version --format {{json .}} +70 ms',
        'engine check: exited version --format {{json .}} +80 ms',
        'engine check: spawn context show +90 ms',
        'engine check: spawned context show +100 ms',
        'engine check: exited context show +110 ms',
        'engine check: installed +120 ms',
        'engine check: outcome +130 ms',
        'engine check: dialog +140 ms',
      ],
    ]);
  });

  it('F-0202 AC-24: a daemon that stays down after the re-checks shows the check’s own dialog once', async () => {
    const scene = sceneOf({...PASSING, [STRUCTURED.join(' ')]: DOWN});
    const waits: number[] = [];
    let starts = 0;
    scene.dependencies.platform = 'darwin';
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
    scene.dependencies.platform = 'darwin';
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
    scene.dependencies.platform = 'darwin';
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

  it('F-0205 AC-34: the key of the endpoint is the settings and the current context’s name, read with `docker context show` alone', async () => {
    const first = sceneOf({'context show': finished(0, 'box\n')});
    const second = sceneOf({'context show': finished(0, 'default\n')});
    const keys = [
      await endpointKeyOf(
        NO_SETTINGS,
        first.dependencies,
        undefined,
        NEVER_ABORTED,
      ),
      await endpointKeyOf(
        NO_SETTINGS,
        second.dependencies,
        undefined,
        NEVER_ABORTED,
      ),
    ];
    deepStrictEqual(
      [keys[0] !== keys[1], keys[0]?.endsWith('\nbox'), first.argvs.length],
      [true, true, 1],
    );
  });

  it('F-0205 AC-34: a host or a context from a setting is the whole key and no command runs; an engine without contexts is the settings alone, and one that can’t be read gives none', async () => {
    const scene = sceneOf({});
    const podman = sceneOf({'context show': finished(125)});
    const unreadable = sceneOf({'context show': finished(undefined)});
    deepStrictEqual(
      [
        await endpointKeyOf(
          {...NO_SETTINGS, dockerHost: 'tcp://far:2376'},
          scene.dependencies,
          undefined,
          NEVER_ABORTED,
        ),
        await endpointKeyOf(
          {...NO_SETTINGS, processEnvironment: {DOCKER_CONTEXT: 'fixed'}},
          scene.dependencies,
          undefined,
          NEVER_ABORTED,
        ),
        scene.argvs,
        await endpointKeyOf(
          NO_SETTINGS,
          podman.dependencies,
          undefined,
          NEVER_ABORTED,
        ),
        await endpointKeyOf(
          NO_SETTINGS,
          unreadable.dependencies,
          undefined,
          NEVER_ABORTED,
        ),
      ],
      [
        '{"DOCKER_HOST":"tcp://far:2376"}',
        '{"DOCKER_CONTEXT":"fixed"}',
        [],
        '{}',
        undefined,
      ],
    );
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

    it('F-0601 PRE-1 (card #4756): each Docker run the lookup makes is reported started, and a host setting makes none', async () => {
      const scene = sceneOf({
        'context show': finished(0, 'box\n'),
        'context inspect box --format {{json .Endpoints.docker.Host}}':
          finished(0, '"ssh://user@box"'),
      });
      const starts: string[] = [];
      function counted(): void {
        starts.push(scene.argvs.at(-1)?.slice(0, 2).join(' ') ?? '');
      }
      const fromHost = await endpointInEffect(
        {...NO_SETTINGS, dockerHost: 'ssh://h'},
        scene.dependencies,
        undefined,
        NEVER_ABORTED,
        counted,
      );
      const hostStarts = [...starts];
      deepStrictEqual(
        [
          fromHost,
          hostStarts,
          await endpointInEffect(
            NO_SETTINGS,
            scene.dependencies,
            undefined,
            NEVER_ABORTED,
            counted,
          ),
          starts,
        ],
        ['ssh://h', [], 'ssh://user@box', ['context show', 'context inspect']],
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

describe('whether the Docker CLI resolves (card containers-201)', () => {
  it('F-0203 AC-32: a program that runs resolves, whatever its reply and exit', async () => {
    const scene = sceneOf({'--version': finished(1, '', 'broken')});
    deepStrictEqual(
      [await dockerResolves(scene.dependencies, NEVER_ABORTED), scene.argvs],
      [true, [['--version']]],
    );
  });

  it('F-0203 AC-40: a name that cannot be started does not resolve', async () => {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn nowhere ENOENT'}},
      {values: ['nowhere']},
    );
    deepStrictEqual(
      await dockerResolves(scene.dependencies, NEVER_ABORTED),
      false,
    );
  });

  it('F-0203 AC-40: a relative value names no program, so none is started', async () => {
    const scene = sceneOf({}, {values: ['bin/docker']});
    deepStrictEqual(
      [await dockerResolves(scene.dependencies, NEVER_ABORTED), scene.argvs],
      [false, []],
    );
  });
});

describe('the first check in a window that has a remote (F-0705 AC-16b, card #3991)', () => {
  const DOWN: Record<string, Answer> = {
    '--version': finished(0),
    [STRUCTURED.join(' ')]: finished(
      1,
      '',
      'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
    ),
  };
  const REMOTE_DIALOG: [string, string, readonly string[]] = [
    '',
    'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.',
    ['Retry', 'Close Remote', 'More Actions...'],
  ];

  /** A scene whose window's remote is `remoteName`, whose pick answers `picks`, and the calls its remote saw. */
  function remoteSceneOf(
    remoteName: string | undefined,
    choices: Array<string | undefined>,
    picks: Array<string | undefined> = [],
  ): Scene & {
    calls: string[];
    picked: Array<[string, readonly string[]]>;
    closeAffordances: string[][];
  } {
    const scene = sceneOf(DOWN, {choices});
    const calls: string[] = [];
    const picked: Array<[string, readonly string[]]> = [];
    const closeAffordances: string[][] = [];
    scene.dependencies = {
      ...scene.dependencies,
      remote: {
        remoteName: () => remoteName,
        showError: (message, detail, buttons) => {
          scene.dialogs.push([
            message,
            detail,
            buttons.map(button => button.title),
          ]);
          closeAffordances.push(
            buttons
              .filter(button => button.isCloseAffordance)
              .map(button => button.title),
          );
          return Promise.resolve(choices.shift());
        },
        closeRemote: () => {
          calls.push('closeRemote');
          return Promise.resolve();
        },
        openRecent: () => {
          calls.push('openRecent');
          return Promise.resolve();
        },
        pick: (...parameters) => {
          picked.push([parameters[0], parameters[1]]);
          return Promise.resolve(picks.shift());
        },
      },
    };
    return Object.assign(scene, {calls, picked, closeAffordances});
  }

  it('AC-16b: the daemon down shows the already-remote dialog with Retry, Close Remote and More Actions..., no Cancel, and Escape stops', async () => {
    const scene = remoteSceneOf('ssh-remote', [undefined]);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.closeAffordances,
      ],
      ['stopped', [REMOTE_DIALOG], [['More Actions...']]],
    );
  });

  it('AC-16: a window with no remote keeps the local dialog', async () => {
    const scene = remoteSceneOf(undefined, [undefined]);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(scene.dialogs, [ERROR_DIALOG]);
  });

  it('AC-16b: Retry checks again and shows the same dialog while the daemon is still down', async () => {
    const scene = remoteSceneOf('ssh-remote', ['Retry', 'Retry', undefined]);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(scene.dialogs, [
      REMOTE_DIALOG,
      REMOTE_DIALOG,
      REMOTE_DIALOG,
    ]);
  });

  it('AC-16b: Close Remote closes the remote and stops', async () => {
    const scene = remoteSceneOf('ssh-remote', ['Close Remote']);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.calls,
      ],
      ['stopped', ['closeRemote']],
    );
  });

  it('AC-16b: More Actions... picks among Retry, Open Recent... and Open Documentation; Open Documentation shows the pick again, Open Recent... opens the recent list, Retry checks again, and Escape stops', async () => {
    const scene = remoteSceneOf(
      'ssh-remote',
      [
        'More Actions...',
        'More Actions...',
        'More Actions...',
        'More Actions...',
      ],
      ['Open Documentation', 'Open Recent...', undefined, 'Retry'],
    );
    const results = [];
    for (let round = 0; round < 3; round += 1) {
      results.push(
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
      );
    }
    deepStrictEqual(
      [
        results,
        scene.calls,
        scene.opened,
        scene.picked.length,
        scene.picked[0],
      ],
      [
        ['stopped', 'stopped', 'stopped'],
        ['openRecent'],
        [
          'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#when-the-dev-container-cant-be-set-up',
        ],
        5,
        [
          'Pick an action to help resolve the problem.',
          ['Retry', 'Open Recent...', 'Open Documentation'],
        ],
      ],
    );
  });
});

describe('the dialog of a Docker program that is not there, by where the window is (card #4902)', () => {
  const INSTALL_DIALOG: [string, string, readonly string[]] = [
    'Dev Containers require Docker to run.',
    'Do you want to install Docker in WSL?',
    ['Install'],
  ];

  /** A scene whose `dk` is not there, in a window whose remote is `remoteName`, in an editor on `platform`. */
  function placedSceneOf(
    remoteName: string | undefined,
    platform: string,
    choices: Array<string | undefined>,
  ): Scene {
    const scene = sceneOf(
      {'--version': {kind: 'failed', detail: 'spawn dk ENOENT'}},
      {values: ['dk'], choices},
    );
    scene.dependencies = {
      ...scene.dependencies,
      platform,
      remote: {
        remoteName: () => remoteName,
        showError: () => Promise.resolve(undefined),
        closeRemote: () => Promise.resolve(),
        openRecent: () => Promise.resolve(),
        pick: () => Promise.resolve(undefined),
      },
    };
    return scene;
  }

  it('F-0201 AC-34, 7.E10: a local window on Windows, with Docker Desktop installed or without it, shows the info dialog with Install, and Install runs Install Docker in WSL, opens no page and stops without starting Docker Desktop', async () => {
    const seen: unknown[] = [];
    for (const installed of [false, true]) {
      const scene = placedSceneOf(undefined, 'win32', ['Install']);
      let started = 0;
      if (installed) {
        scene.dependencies.desktop = desktopOf(() => {
          started += 1;
        }, []);
      }
      seen.push([
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.modals,
        scene.opened,
        scene.installs,
        started,
      ]);
    }
    deepStrictEqual(
      seen,
      Array.from({length: 2}, () => [
        'stopped',
        [INSTALL_DIALOG],
        [['info', []]],
        [],
        1,
        0,
      ]),
    );
  });

  it('F-0207 AC-10, AC-12, 7.E9: a program not found on Windows, on this machine or in the distro of executeInWSL, logs the report of this Windows before the same dialog', async () => {
    const seen: unknown[] = [];
    for (const checkHost of [undefined, 'settingsDistro'] as const) {
      const scene = placedSceneOf(undefined, 'win32', [undefined]);
      const order: string[] = [];
      scene.dependencies = {
        ...scene.dependencies,
        ...(checkHost === undefined ? {} : {checkHost}),
        windowsReport: () => {
          order.push(`report after ${String(scene.dialogs.length)} dialogs`);
          return Promise.resolve(['Windows build: 26200', 'WSL status: x']);
        },
      };
      seen.push([
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        order,
        scene.lines.filter(line => line.startsWith('info: W')),
        scene.dialogs,
      ]);
    }
    deepStrictEqual(
      seen,
      Array.from({length: 2}, () => [
        'stopped',
        ['report after 0 dialogs'],
        ['info: Windows build: 26200', 'info: WSL status: x'],
        [INSTALL_DIALOG],
      ]),
    );
  });

  it('F-0201 AC-55 (windows-search): on Windows a relative dockerPath is logged once as not an absolute path, naming the setting, and a name not on the PATH is logged as not found with the PATH, naming no setting', async () => {
    const lines = [];
    for (const value of ['.\\dk.exe', 'other']) {
      const scene = sceneOf({}, {values: [value], choices: [undefined]});
      scene.dependencies = {
        ...scene.dependencies,
        platform: 'win32',
        programSearch: {
          environment: {PATH: 'C:\\D'},
          lookup: {windows: true, isFile: file => file === 'C:\\D\\dk.exe'},
        },
      };
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      lines.push(
        scene.lines.filter(
          line =>
            line.includes('not an absolute path') ||
            line.includes('was not found'),
        ),
      );
    }
    deepStrictEqual(lines, [
      ['warn: dev.containers.dockerPath is not an absolute path: ".\\dk.exe"'],
      ['warn: other was not found; PATH: /usr/bin:/bin'],
    ]);
  });

  it('F-0201 AC-55, F-0411 AC-23 (windows-search-distro): a name that is not on this Windows PATH is looked for there on this machine, and not for a check in the distro of executeInWSL, which runs it', async () => {
    const results = [];
    for (const checkHost of [undefined, 'settingsDistro'] as const) {
      const scene = sceneOf(PASSING, {
        values: ['docker'],
        choices: [undefined],
      });
      scene.dependencies = {
        ...scene.dependencies,
        platform: 'win32',
        ...(checkHost === undefined ? {} : {checkHost}),
        programSearch: {
          environment: {PATH: 'C:\\D'},
          lookup: {windows: true, isFile: () => false},
        },
      };
      results.push([
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.lines.filter(line => line.includes('was not found')).length,
      ]);
    }
    deepStrictEqual(results, [
      ['stopped', 1],
      ['proceed', 0],
    ]);
  });

  it('F-0207 AC-12: no report off Windows, in a WSL window, for an engine that is there but fails, or without a report', async () => {
    let reports = 0;
    function windowsReport(): Promise<readonly string[]> {
      reports += 1;
      return Promise.resolve(['Windows build: 26200']);
    }
    const linux = placedSceneOf(undefined, 'linux', [undefined]);
    const wslWindow = placedSceneOf('wsl', 'win32', [undefined]);
    const failing = sceneOf(
      {'--version': {kind: 'ran', status: 1, stdout: '', stderr: 'boom'}},
      {values: ['dk'], choices: [undefined]},
    );
    failing.dependencies = {
      ...failing.dependencies,
      platform: 'win32',
      programSearch: {
        environment: {PATH: 'C:\\D'},
        lookup: {windows: true, isFile: file => file === 'C:\\D\\dk.exe'},
      },
    };
    for (const scene of [linux, wslWindow, failing]) {
      scene.dependencies = {...scene.dependencies, windowsReport};
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    }
    const bare = placedSceneOf(undefined, 'win32', [undefined]);
    deepStrictEqual(
      [
        reports,
        await firstCheck(bare.dependencies, undefined, NEVER_ABORTED),
        bare.dialogs,
      ],
      [0, 'stopped', [INSTALL_DIALOG]],
    );
  });

  it('F-0207 7.E9: a check in the distro of executeInWSL asks the distro’s program, and its missing program offers Install Docker in WSL; on this machine the dependencies are unchanged', async () => {
    const scene = placedSceneOf(undefined, 'linux', ['Install']);
    const asked: string[] = [];
    const inDistro = hostCheckDependencies(scene.dependencies, {
      kind: 'distro',
      distro: 'Ubuntu-24.04' as RegisteredDistro,
      choice: {
        kind: 'distro',
        distro: 'Ubuntu-24.04',
        folder: 'c:\\work\\app',
        chosenBy: 'settings',
      },
      engineFor: file => {
        asked.push(file);
        return scene.dependencies.engineFor(file);
      },
    });
    deepStrictEqual(
      [
        hostCheckDependencies(scene.dependencies, {kind: 'local'}) ===
          scene.dependencies,
        await firstCheck(inDistro, undefined, NEVER_ABORTED),
        asked.length > 0,
        scene.dialogs,
        scene.installs,
      ],
      [true, 'stopped', true, [INSTALL_DIALOG], 1],
    );
  });

  it("F-0204 AC-20: in a Remote - WSL window Install opens Docker's install page and does not run Install Docker in WSL", async () => {
    const scene = placedSceneOf('wsl', 'win32', ['Install']);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.opened,
        scene.installs,
      ],
      ['stopped', ['https://docs.docker.com/engine/install/'], 0],
    );
  });

  it('F-0201 AC-28, 7.E13: a Remote - WSL window shows the same dialog, and Cancel stops with nothing opened', async () => {
    const scene = placedSceneOf('wsl', 'win32', [undefined]);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.modals,
        scene.opened,
      ],
      ['stopped', [INSTALL_DIALOG], [['info', []]], []],
    );
  });

  it('F-0201 AC-13, 7.E9: an SSH window shows S145 with the value and OK alone, as the close, and OK stops', async () => {
    const scene = placedSceneOf('ssh-remote', 'linux', ['OK']);
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.modals,
        scene.opened,
      ],
      [
        'stopped',
        [
          [
            'Docker version 17.12.0 or later required on remote host.',
            "Command not found: 'dk'.",
            ['OK'],
          ],
        ],
        [['error', ['OK']]],
        [],
      ],
    );
  });

  it("F-0201 BR-11, 7.E9, 7.E13: a container window whose check runs on a held engine shows that host's dialog, S145 with OK on an SSH host and the WSL dialog in a distro, and its remote name stays its own", async () => {
    const seen: unknown[] = [];
    for (const [checkHost, platform, choice] of [
      ['remote', 'linux', 'OK'],
      ['distro', 'win32', undefined],
    ] as const) {
      const scene = placedSceneOf('dev-container', platform, [choice]);
      scene.dependencies = {...scene.dependencies, checkHost};
      seen.push([
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        scene.dialogs,
        scene.modals,
        scene.dependencies.remote?.remoteName(),
      ]);
    }
    deepStrictEqual(seen, [
      [
        'stopped',
        [
          [
            'Docker version 17.12.0 or later required on remote host.',
            "Command not found: 'dk'.",
            ['OK'],
          ],
        ],
        [['error', ['OK']]],
        'dev-container',
      ],
      ['stopped', [INSTALL_DIALOG], [['info', []]], 'dev-container'],
    ]);
  });

  it('F-0201 AC-2: a local window on Linux keeps the 7.E1 dialog, shown as an error with its buttons', async () => {
    const scene = placedSceneOf(undefined, 'linux', [undefined]);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [scene.dialogs, scene.modals],
      [
        [
          notFoundDialog(
            "Command not found: 'dk'. Check the license for details.",
          ),
        ],
        [],
      ],
    );
  });
});

/** What the offers of a provider need of the editor: a global state over `flags`, and a message that records what it showed. */
function offerEditorOf(
  flags: Map<string, unknown>,
  shown: Array<[string, readonly string[]]>,
  offered: Array<string | undefined> | (() => Promise<string | undefined>),
) {
  return {
    global: mementoOf(flags),
    show: (message: string, buttons: readonly string[]) => {
      shown.push([message, buttons]);
      return Array.isArray(offered)
        ? Promise.resolve(offered.shift())
        : offered();
    },
  };
}

/** The ports of a window that has a remote, where no offer is made. */
const REMOTE_WINDOW: NonNullable<PreflightDependencies['remote']> = {
  remoteName: () => 'ssh-remote',
  showError: () => Promise.resolve(undefined),
  closeRemote: () => Promise.resolve(),
  openRecent: () => Promise.resolve(),
  pick: () => Promise.resolve(undefined),
};

/** Runs two first checks at once, waits until a message is shown, answers it with `button`, and gives both ends. */
async function bothChecksAnswered(
  dependencies: PreflightDependencies,
  shown: readonly unknown[],
  answer: {release?: (button: string) => void},
  button: string,
): Promise<FirstCheckResult[]> {
  const both = Promise.all([
    firstCheck(dependencies, undefined, NEVER_ABORTED),
    firstCheck(dependencies, undefined, NEVER_ABORTED),
  ]);
  while (shown.length === 0) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  answer.release?.(button);
  return both;
}

describe('the engine provider in use and the offer of Podman (card #5622, F-0202 6.4)', () => {
  const DOWN = finished(
    1,
    '',
    'failed to connect to the docker API at npipe:////./pipe/docker_engine',
  );
  const MISSING: Record<string, Answer> = {
    '--version': {kind: 'failed', detail: 'spawn docker ENOENT'},
  };
  const OFFER =
    "Docker isn't available, but Podman is installed. Use Podman for dev containers? This sets `dev.containers.dockerPath` to `podman` in your user settings.";
  const BUTTONS = ['Use Podman', 'Not Now', "Don't Ask Again"];

  /** A macOS scene with Docker Desktop installed and the daemon down, whose dockerPath is `dockerPath`. */
  function desktopSceneOf(
    dockerPath: string,
    extra: Record<string, Answer> = {},
  ): {scene: Scene; starts: string[]} {
    const scene = sceneOf(
      {...PASSING, [STRUCTURED.join(' ')]: DOWN, ...extra},
      {values: [dockerPath]},
    );
    const starts: string[] = [];
    scene.dependencies.platform = 'darwin';
    scene.dependencies.desktop = desktopOf(() => {
      starts.push('start');
    }, []);
    return {scene, starts};
  }

  it('F-0202 AC-64 (c5622-podman-in-use): with Podman or Rancher Desktop in use a failed check starts no Docker Desktop, though it is installed, and shows the check’s own dialog', async () => {
    const seen: unknown[] = [];
    for (const [dockerPath, extra] of [
      ['podman', {}],
      ['docker', {'context show': finished(0, 'rancher-desktop\n')}],
    ] as const) {
      const {scene, starts} = desktopSceneOf(dockerPath, extra);
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      seen.push([starts, scene.dialogs]);
    }
    deepStrictEqual(seen, [
      [[], [ERROR_DIALOG]],
      [[], [ERROR_DIALOG]],
    ]);
  });

  it('F-0202 AC-64, BR-14: the provider in use reads DOCKER_HOST and the endpoint of the current context, and Docker Desktop is started when none names another provider', async () => {
    const seen: unknown[] = [];
    for (const [dockerHost, endpoint] of [
      [undefined, 'unix:///Users/u/.rd/docker.sock'],
      ['unix:///Users/u/.rd/docker.sock', undefined],
      [undefined, 'unix:///var/run/docker.sock'],
    ] as const) {
      const {scene, starts} = desktopSceneOf('docker');
      scene.dependencies.dockerHost = () => dockerHost;
      scene.dependencies.endpoint = () => Promise.resolve(endpoint);
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      seen.push(starts);
    }
    deepStrictEqual(seen, [[], [], ['start']]);
  });

  /** A Linux scene whose `docker` is not there and whose `podman` answers `podmanAnswers`; the offer's buttons are answered as `offered` says. */
  function offerSceneOf(
    offered: Array<string | undefined> | (() => Promise<string | undefined>),
    podmanAnswers: Record<string, EngineRunOutcome> = {
      ...PASSING,
      '--version': finished(0, 'podman version 4.9.3'),
    },
  ) {
    const scene = sceneOf(MISSING, {values: ['docker']});
    const shown: Array<[string, readonly string[]]> = [];
    const flags = new Map<string, unknown>();
    const writes: string[] = [];
    let written: unknown;
    const docker = scene.dependencies.engineFor('docker');
    const podman: EngineHost = {
      run: argv =>
        Promise.resolve(
          podmanAnswers[argv.join(' ')] ?? finished(1, '', 'unscripted'),
        ),
      spawn: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
    };
    scene.dependencies.engineFor = file =>
      file === 'podman' ? podman : docker;
    scene.dependencies.dockerPath = () => written;
    scene.dependencies.podmanOffer = {
      ...offerEditorOf(flags, shown, offered),
      setPodman: () => {
        written = 'podman';
        writes.push('podman');
        return Promise.resolve();
      },
    };
    return {scene, shown, flags, writes};
  }

  /** The dialogs of the same scene with no offer at all: what a missing Docker shows today. */
  async function dialogsWithNoOffer(): Promise<unknown[]> {
    const scene = sceneOf(MISSING, {values: ['docker']});
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    return scene.dialogs;
  }

  it('F-0202 AC-68: with no Docker CLI and a Podman that starts, the message of 3.4a shows with its three buttons instead of the missing-Docker dialog, and "Use Podman" sets the setting once, logs it, and the check goes on with Podman', async () => {
    const {scene, shown, writes} = offerSceneOf(['Use Podman']);
    const result = await firstCheck(
      scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    deepStrictEqual(
      [
        result,
        shown,
        writes,
        scene.dialogs,
        scene.lines.filter(line => line.includes('was set to podman')),
      ],
      [
        'proceed',
        [[OFFER, BUTTONS]],
        ['podman'],
        [],
        [
          'info: dev.containers.dockerPath was set to podman in the user settings',
        ],
      ],
    );
  });

  it('F-0202 AC-68: "Not Now" and a dismissed message store nothing and show the missing-Docker dialog as today', async () => {
    const expected = await dialogsWithNoOffer();
    const seen: unknown[] = [];
    for (const answer of ['Not Now', undefined]) {
      const {scene, flags, writes} = offerSceneOf([answer]);
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      seen.push([scene.dialogs, [...flags.keys()], writes]);
    }
    deepStrictEqual(seen, [
      [expected, [], []],
      [expected, [], []],
    ]);
  });

  it('F-0202 AC-68: "Don’t Ask Again" sets the flag and shows the missing-Docker dialog, and with the flag set the message is never shown', async () => {
    const expected = await dialogsWithNoOffer();
    const {scene, shown, flags, writes} = offerSceneOf(["Don't Ask Again"]);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    const first = [scene.dialogs.splice(0), shown.length];
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [first, scene.dialogs, shown.length, [...flags], writes],
      [
        [expected, 1],
        expected,
        1,
        [['remote-containers.providers.dontAsk.offerPodman', true]],
        [],
      ],
    );
  });

  it('F-0202 AC-68: checks that find Docker missing at once share one message, and each goes on with Podman when it is used', async () => {
    const answer: {release?: (button: string) => void} = {};
    const {scene, shown, writes} = offerSceneOf(
      () =>
        new Promise(resolve => {
          answer.release = resolve;
        }),
    );
    const both = await bothChecksAnswered(
      scene.dependencies,
      shown,
      answer,
      'Use Podman',
    );
    deepStrictEqual(
      [both, shown.length, writes],
      [['proceed', 'proceed'], 1, ['podman']],
    );
  });

  it('F-0202 AC-68: a Podman that does not answer in time, and a Windows client whose PATH holds no podman, are no offer', async () => {
    const expected = await dialogsWithNoOffer();
    const hanging = offerSceneOf(['Use Podman']);
    const docker = hanging.scene.dependencies.engineFor('docker');
    hanging.scene.dependencies.engineFor = file =>
      file === 'podman'
        ? {
            run: (argv, input, options) =>
              new Promise(resolve => {
                options.cancellation.addEventListener('abort', () => {
                  resolve(finished(undefined));
                });
              }),
            spawn: () => Promise.resolve({kind: 'failed', detail: 'not used'}),
          }
        : docker;
    const checking = firstCheck(
      hanging.scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    while (!hanging.scene.timers.some(timer => !timer.stopped)) {
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    hanging.scene.timers.find(timer => !timer.stopped)?.callback();
    await checking;
    const windows = offerSceneOf(['Use Podman']);
    windows.scene.dependencies.platform = 'win32';
    windows.scene.dependencies.programSearch = {
      environment: {PATH: 'C:\\Empty'},
      lookup: {windows: true, isFile: () => false},
    };
    await firstCheck(windows.scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [hanging.shown, hanging.scene.dialogs, windows.shown],
      [[], expected, []],
    );
  });

  it('F-0202 AC-68: no message is offered for a Podman that does not start, a remote window, a dockerPath that names a program, or a host with no offer, and the missing-Docker dialog shows as today', async () => {
    const expected = await dialogsWithNoOffer();
    const seen: unknown[] = [];
    const stopped = offerSceneOf(['Use Podman'], {
      '--version': finished(127, '', 'not found'),
    });
    const remote = offerSceneOf(['Use Podman']);
    remote.scene.dependencies.remote = REMOTE_WINDOW;
    const named = offerSceneOf(['Use Podman']);
    named.scene.dependencies.dockerPath = () => 'dk';
    const bare = sceneOf(MISSING, {values: ['docker']});
    for (const each of [stopped, remote, named]) {
      await firstCheck(each.scene.dependencies, undefined, NEVER_ABORTED);
      seen.push([each.shown, each.writes]);
    }
    await firstCheck(bare.dependencies, undefined, NEVER_ABORTED);
    seen.push([[], []]);
    deepStrictEqual(
      [seen, stopped.scene.dialogs, bare.dialogs],
      [
        [
          [[], []],
          [[], []],
          [[], []],
          [[], []],
        ],
        expected,
        expected,
      ],
    );
  });
});

describe('Docker Desktop for Linux, started and offered (card #5623, F-0202 6.4)', () => {
  const DOWN = finished(
    1,
    '',
    'failed to connect to the docker API at unix:///home/user/.docker/desktop/docker.sock',
  );
  const OFFER =
    "Docker isn't running. Docker Desktop is installed. Start it for dev containers? It becomes Docker's current context.";
  const BUTTONS = ['Start Docker Desktop', 'Not Now', "Don't Ask Again"];
  const FLAG = 'remote-containers.providers.dontAsk.offerDockerDesktopLinux';

  /**
   * A Linux scene whose daemon is down until the service starts, whose current context is `context`, and whose service
   * is `installed` and `active` as the options say; the offer's message is answered as `offered` says.
   */
  function linuxSceneOf(
    options: {
      context?: string;
      installed?: boolean;
      active?: boolean;
      offered?: Array<string | undefined> | (() => Promise<string | undefined>);
      contextUse?: Answer;
      stderr?: string;
    } = {},
  ) {
    const answers: Record<string, Answer> = {
      ...PASSING,
      [STRUCTURED.join(' ')]:
        options.stderr === undefined ? DOWN : finished(1, '', options.stderr),
      'context show': finished(0, `${options.context ?? 'default'}\n`),
      'context use desktop-linux':
        options.contextUse ?? finished(0, 'desktop-linux\n'),
    };
    const scene = sceneOf(answers);
    const starts: string[] = [];
    const shown: Array<[string, readonly string[]]> = [];
    const flags = new Map<string, unknown>();
    const offered = options.offered ?? [];
    scene.dependencies.platform = 'linux';
    scene.dependencies.desktop = {
      ...desktopOf(
        () => {
          starts.push('start');
          answers[STRUCTURED.join(' ')] = PASSING[STRUCTURED.join(' ')] ?? DOWN;
        },
        [],
        {running: options.active ?? false},
      ),
      installed: () => Promise.resolve(options.installed ?? true),
    };
    scene.dependencies.desktopLinuxOffer = offerEditorOf(flags, shown, offered);
    return {scene, starts, shown, flags};
  }

  it('F-0202 AC-70 (c5623-linux-service): with desktop-linux the current context and its service not active, a daemon that is down starts the service without a question, and the check passes once the daemon answers', async () => {
    const {scene, starts, shown} = linuxSceneOf({context: 'desktop-linux'});
    const result = await firstCheck(
      scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    deepStrictEqual(
      [result, starts, shown, scene.dialogs],
      ['proceed', ['start'], [], []],
    );
  });

  it('F-0202 AC-70 (c5623-linux-service): a service that is already active is not started again', async () => {
    const {scene, starts} = linuxSceneOf({
      context: 'desktop-linux',
      active: true,
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(starts, []);
  });

  it('F-0202 AC-71 (c5623-offer-linux): with no provider in use and Docker Desktop for Linux installed, a daemon that is down shows the message with its three buttons, and "Start Docker Desktop" makes desktop-linux current, starts it, and the open goes on with no dialog', async () => {
    const {scene, starts, shown} = linuxSceneOf({
      offered: ['Start Docker Desktop'],
    });
    const result = await firstCheck(
      scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    deepStrictEqual(
      [
        result,
        shown,
        scene.argvs.filter(argv => argv[0] === 'context' && argv[1] === 'use'),
        starts,
        scene.dialogs,
      ],
      [
        'proceed',
        [[OFFER, BUTTONS]],
        [['context', 'use', 'desktop-linux']],
        ['start'],
        [],
      ],
    );
  });

  it('F-0202 AC-71 (c5623-offer-linux): a context that cannot be made current is no end of the offer, since the first start of Docker Desktop makes it', async () => {
    const {scene, starts} = linuxSceneOf({
      offered: ['Start Docker Desktop'],
      contextUse: finished(1, '', 'context "desktop-linux": not found'),
    });
    const result = await firstCheck(
      scene.dependencies,
      undefined,
      NEVER_ABORTED,
    );
    deepStrictEqual([result, starts], ['proceed', ['start']]);
  });

  for (const answer of ['Not Now', undefined]) {
    it(`F-0202 AC-71 (c5623-offer-linux): ${answer ?? 'a dismissal'} stores nothing, starts nothing and shows the check’s own dialog`, async () => {
      const {scene, starts, flags} = linuxSceneOf({offered: [answer]});
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      deepStrictEqual(
        [
          starts,
          [...flags],
          scene.dialogs,
          scene.argvs.filter(argv => argv[1] === 'use'),
        ],
        [[], [], [ERROR_DIALOG], []],
      );
    });
  }

  it('F-0202 AC-71 (c5623-offer-linux): "Don’t Ask Again" sets the flag, and with it set the message is never shown again', async () => {
    const {scene, starts, shown, flags} = linuxSceneOf({
      offered: ["Don't Ask Again"],
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [shown.length, [...flags], starts, scene.dialogs],
      [1, [[FLAG, true]], [], [ERROR_DIALOG, ERROR_DIALOG]],
    );
  });

  it('F-0202 AC-69 (c5623-no-privileged): with no provider in use and no Docker Desktop for Linux, a daemon that is down starts nothing, offers nothing and shows the check’s own dialog', async () => {
    const {scene, starts, shown} = linuxSceneOf({installed: false});
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual([starts, shown, scene.dialogs], [[], [], [ERROR_DIALOG]]);
  });

  it('F-0202 AC-71 (c5623-offer-linux): no message is offered with Rancher Desktop’s context current, with another failure of the check, in a remote window, or on a host without the editor’s message', async () => {
    const seen: unknown[] = [];
    const rancher = linuxSceneOf({context: 'rancher-desktop'});
    const refused = linuxSceneOf({stderr: 'permission denied'});
    const remote = linuxSceneOf();
    remote.scene.dependencies.remote = REMOTE_WINDOW;
    const other = linuxSceneOf();
    delete other.scene.dependencies.desktopLinuxOffer;
    for (const each of [rancher, refused, remote, other]) {
      await firstCheck(each.scene.dependencies, undefined, NEVER_ABORTED);
      seen.push([each.shown, each.starts]);
    }
    deepStrictEqual(seen, [
      [[], []],
      [[], []],
      [[], []],
      [[], []],
    ]);
  });

  it('F-0202 AC-71 (c5623-offer-linux): checks that find the daemon down at once share one message, and each goes on when Docker Desktop was started', async () => {
    const answer: {release?: (button: string) => void} = {};
    const {scene, starts, shown} = linuxSceneOf({
      offered: () =>
        new Promise(resolve => {
          answer.release = resolve;
        }),
    });
    const both = await bothChecksAnswered(
      scene.dependencies,
      shown,
      answer,
      'Start Docker Desktop',
    );
    deepStrictEqual(
      [both, shown.length, starts.length > 0],
      [['proceed', 'proceed'], 1, true],
    );
  });
});

describe('the first check with Rancher Desktop (card #5624, F-0202 6.4)', () => {
  const DOWN = finished(
    1,
    '',
    'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
  );
  const MESSAGE_OFFER =
    "Docker isn't running, and Docker Desktop isn't installed. Rancher Desktop is installed. Start it for dev containers?";
  const MESSAGE_CONTAINERD =
    "Rancher Desktop is set to use containerd. Dev Containers needs its dockerd (moby) engine; you can switch it in Rancher Desktop's preferences.";

  /**
   * A macOS scene whose daemon is down until Rancher Desktop is started; `context` is the Docker context in use, `mode`
   * Rancher's engine mode, and the offer's buttons are answered as `answers` says. Docker Desktop is installed when `desktop` is.
   */
  function rancherSceneOf(options: {
    context?: string;
    mode: 'moby' | 'containerd' | undefined;
    answers?: Array<string | undefined>;
    desktop?: boolean;
    dockerPath?: string;
  }) {
    const answers: Record<string, Answer> = {
      ...PASSING,
      [STRUCTURED.join(' ')]: DOWN,
      ...(options.context === undefined
        ? {}
        : {'context show': finished(0, `${options.context}\n`)}),
    };
    const scene = sceneOf(answers, {values: [options.dockerPath ?? 'docker']});
    const record: string[] = [];
    const offered = [...(options.answers ?? [])];
    const {ports, flags, shown} = offerFakesOf(() => offered.shift());
    scene.dependencies.platform = 'darwin';
    scene.dependencies.desktop = {
      ...desktopOf(() => {
        record.push('docker desktop');
      }, []),
      installed: () => Promise.resolve(options.desktop === true),
    };
    scene.dependencies.rancher = {
      schedule: {
        recheckIntervalMilliseconds: 5,
        rechecks: {
          running: {kind: 'count', limit: 1},
          started: {kind: 'count', limit: 2},
        },
      },
      installed: () => Promise.resolve(true),
      mode: () => Promise.resolve(options.mode),
      running: () => Promise.resolve(false),
      start: () => {
        record.push('rancher');
        answers[STRUCTURED.join(' ')] = finished(0, GOOD_REPLY);
        return Promise.resolve();
      },
      wait: () => Promise.resolve(),
      now: () => 0,
    };
    scene.dependencies.rancherOffer = {
      ...ports,
      openDocumentation: () => {
        record.push('documentation');
        return Promise.resolve(true);
      },
    };
    return {scene, record, shown, flags};
  }

  it('F-0202 AC-64, AC-65: with Rancher Desktop in use, in dockerd mode, a failed check starts it without a question, though Docker Desktop is installed, and the open goes on', async () => {
    const {scene, record, shown} = rancherSceneOf({
      context: 'rancher-desktop',
      mode: 'moby',
      desktop: true,
    });
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        record,
        shown,
        scene.dialogs,
      ],
      ['proceed', ['rancher'], [], []],
    );
  });

  it('F-0202 AC-67: with Rancher Desktop in use in containerd mode, the message names the mode, "Learn More" opens its documentation, nothing is started and the check’s own dialog shows', async () => {
    const {scene, record, shown} = rancherSceneOf({
      context: 'rancher-desktop',
      mode: 'containerd',
      answers: ['Learn More'],
    });
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        record,
        shown,
        scene.dialogs,
      ],
      [
        'stopped',
        ['documentation'],
        [[MESSAGE_CONTAINERD, ['Learn More', 'Not Now', "Don't Ask Again"]]],
        [ERROR_DIALOG],
      ],
    );
  });

  it('F-0202 AC-66: with no provider in use and Rancher Desktop in dockerd mode, nothing is started before the message, and "Start Rancher Desktop" starts it and the open goes on', async () => {
    const {scene, record, shown} = rancherSceneOf({
      mode: 'moby',
      answers: ['Start Rancher Desktop'],
    });
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        record,
        shown,
        scene.dialogs,
      ],
      [
        'proceed',
        ['rancher'],
        [
          [
            MESSAGE_OFFER,
            ['Start Rancher Desktop', 'Not Now', "Don't Ask Again"],
          ],
        ],
        [],
      ],
    );
  });

  it('F-0202 AC-66: "Not Now" and a dismissal start nothing, store nothing, show the check’s own dialog, and the next failed check asks again', async () => {
    const {scene, record, shown, flags} = rancherSceneOf({
      mode: 'moby',
      answers: ['Not Now', undefined],
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [record, shown.length, [...flags], scene.dialogs],
      [[], 2, [], [ERROR_DIALOG, ERROR_DIALOG]],
    );
  });

  it('F-0202 AC-66: "Don’t Ask Again" is remembered per message, and the message is not shown again', async () => {
    const {scene, shown, flags} = rancherSceneOf({
      mode: 'moby',
      answers: ["Don't Ask Again"],
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [shown.length, [...flags], scene.dialogs.length],
      [1, [['remote-containers.providers.dontAsk.offerRancher', true]], 2],
    );
  });

  it('F-0202 AC-67: with no provider in use and Rancher Desktop in containerd mode, the message names the mode and Docker Desktop and Rancher Desktop are not started', async () => {
    const {scene, record, shown} = rancherSceneOf({
      mode: 'containerd',
      answers: ['Not Now'],
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [record, shown.map(([message]) => message)],
      [[], [MESSAGE_CONTAINERD]],
    );
  });

  it('F-0202 AC-66, AC-67: a mode that is not known, a Docker program that is a path or a name, and a host with no offer show no message and start nothing', async () => {
    const seen: unknown[] = [];
    const unknown = rancherSceneOf({
      mode: undefined,
      answers: ['Start Rancher Desktop'],
    });
    const named = rancherSceneOf({
      mode: 'moby',
      answers: ['Start Rancher Desktop'],
      dockerPath: 'dk',
    });
    const bare = rancherSceneOf({mode: 'moby'});
    delete bare.scene.dependencies.rancherOffer;
    for (const each of [unknown, named, bare]) {
      await firstCheck(each.scene.dependencies, undefined, NEVER_ABORTED);
      seen.push([each.record, each.shown]);
    }
    deepStrictEqual(seen, [
      [[], []],
      [[], []],
      [[], []],
    ]);
  });
});

describe('the first check with a Podman machine (card #5640, F-0202 6.4 step 2)', () => {
  const STOPPED_REPLY = finished(
    1,
    '',
    'Cannot connect to Podman. Please verify your connection to the Linux system using `podman system connection list`',
  );

  /**
   * A scene of `platform` whose `dockerPath` is `podman` and whose machine is `state`: the check fails until the machine is
   * started. `record` has what was started and the machine's ports asked for; a host with no machine passes none.
   */
  function podmanSceneOf(options: {
    platform: string;
    state: 'stopped' | 'running';
    withMachine?: boolean;
    desktopInstalled?: boolean;
  }) {
    const answers: Record<string, Answer> = {
      ...PASSING,
      [STRUCTURED.join(' ')]: STOPPED_REPLY,
    };
    const scene = sceneOf(answers, {values: ['podman']});
    const record: string[] = [];
    scene.dependencies.platform = options.platform;
    scene.dependencies.desktop = {
      ...desktopOf(() => {
        record.push('docker desktop');
      }, []),
      installed: () => Promise.resolve(options.desktopInstalled === true),
    };
    if (options.withMachine !== false) {
      scene.dependencies.podmanMachine = program => {
        record.push(`machine of ${program}`);
        return {
          schedule: {
            recheckIntervalMilliseconds: 5,
            rechecks: {
              running: {kind: 'count', limit: 1},
              started: {kind: 'count', limit: 2},
            },
          },
          stopped: () => Promise.resolve(options.state === 'stopped'),
          running: () => Promise.resolve(options.state === 'running'),
          start: () => {
            record.push('machine start');
            answers[STRUCTURED.join(' ')] = finished(0, GOOD_REPLY);
            return Promise.resolve();
          },
          wait: () => Promise.resolve(),
          now: () => 0,
        };
      };
    }
    return {scene, record};
  }

  it('F-0202 AC-72: with Podman as the program and its machine stopped, a failed check starts the machine without a question, Docker Desktop is not started though installed, and the open goes on', async () => {
    const {scene, record} = podmanSceneOf({
      platform: 'darwin',
      state: 'stopped',
      desktopInstalled: true,
    });
    deepStrictEqual(
      [
        await firstCheck(scene.dependencies, undefined, NEVER_ABORTED),
        record,
        scene.dialogs,
      ],
      ['proceed', ['machine of podman', 'machine start'], []],
    );
  });

  it('F-0202 AC-72: a machine that already runs is not started, and the check’s own dialog shows', async () => {
    const {scene, record} = podmanSceneOf({
      platform: 'win32',
      state: 'running',
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual(
      [record.includes('machine start'), scene.dialogs.length],
      [false, 1],
    );
  });

  it('F-0202 AC-72: on a host with no Podman machine (Linux), nothing is started and AC-62’s dialog shows', async () => {
    const {scene, record} = podmanSceneOf({
      platform: 'linux',
      state: 'stopped',
      withMachine: false,
    });
    await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
    deepStrictEqual([record, scene.dialogs.length], [[], 1]);
  });

  it('F-0202 AC-72: a check that runs in a distro or on a remote host, by the route or by the window, lists and starts no machine of this client', async () => {
    const seen: unknown[] = [];
    for (const route of [
      {checkHost: 'settingsDistro' as const},
      {checkHost: 'distro' as const},
      {checkHost: 'remote' as const},
    ]) {
      const {scene, record} = podmanSceneOf({
        platform: 'darwin',
        state: 'stopped',
      });
      scene.dependencies.checkHost = route.checkHost;
      await firstCheck(scene.dependencies, undefined, NEVER_ABORTED);
      seen.push(record);
    }
    const inWsl = podmanSceneOf({platform: 'darwin', state: 'stopped'});
    inWsl.scene.dependencies.remote = {
      remoteName: () => 'wsl',
      showError: () => Promise.resolve(undefined),
      closeRemote: () => Promise.resolve(),
      openRecent: () => Promise.resolve(),
      pick: () => Promise.resolve(undefined),
    };
    await firstCheck(inWsl.scene.dependencies, undefined, NEVER_ABORTED);
    seen.push(inWsl.record);
    deepStrictEqual(seen, [[], [], [], []]);
  });
});
