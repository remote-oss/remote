import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {CliFailure, ConfigurationResult} from '../../src/cli/cli-lines.ts';
import type {PickerAnswer} from '../../src/config/choose-configuration.ts';
import type {
  EngineDialogPort,
  FirstCheckResult,
} from '../../src/engine/preflight.ts';
import {
  beforeReload,
  type BeforeReload,
  commandBeforeReload,
  type CommandChecksPorts,
  type PreReloadPorts,
} from '../../src/open/pre-reload.ts';
import {type Pending, pendingOf, settled, unhandledDuring} from './pending.ts';

const FOLDER = '/w/p';
const MAIN = '/w/p/.devcontainer/devcontainer.json';
const DOTFILE = '/w/p/.devcontainer.json';
const CONFIGURATION: ConfigurationResult = {
  kind: 'configuration',
  configuration: {},
  workspaceFolder: '/workspaces/p',
  workspaceMount: undefined,
  mergedConfiguration: undefined,
};
const STARTING =
  '[Starting Docker (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")';
const START =
  '[Reading Dev Container Configuration (show log)](command:remote-containers.revealLogTerminal "Show details in terminal")';

/** The folders of the fake file system: what each holds. */
const ONE_FILE: Record<string, string[]> = {
  [FOLDER]: ['.devcontainer'],
  [`${FOLDER}/.devcontainer`]: ['devcontainer.json'],
};
const TWO_FILES: Record<string, string[]> = {
  [FOLDER]: ['.devcontainer', '.devcontainer.json'],
  [`${FOLDER}/.devcontainer`]: ['devcontainer.json'],
};

/** What a row steers, and what the fakes recorded. */
interface Scene {
  tree: Record<string, string[]>;
  contents: Record<string, string>;
  pick: PickerAnswer;
  read: Promise<ConfigurationResult | CliFailure>;
  /** The read waits for this before it answers; settled unless a row slows the read. */
  readHold: Pending<undefined>;
  /** The check waits for this before it answers. */
  hold: Pending<undefined>;
  /** What the check does once the hold is released. */
  check(dialogs: EngineDialogPort): Promise<FirstCheckResult>;
  /** The order of what happened, as far as the rows look at it. */
  order: string[];
  timers: Array<() => void>;
  /** The Cancel callbacks of the progresses shown. */
  cancels: Array<() => void>;
  /** The signals the engine check and the CLI read were given. */
  signals: AbortSignal[];
  /** The clock: each reading adds five milliseconds. */
  now: number;
  sink: MemorySink;
}

/** A hold that has been released. */
function settledHold(): Pending<undefined> {
  const hold = pendingOf<undefined>();
  hold.resolve(undefined);
  return hold;
}

function sceneOf(): Scene {
  return {
    tree: ONE_FILE,
    contents: {},
    pick: {kind: 'picked', index: 0},
    read: Promise.resolve(CONFIGURATION),
    readHold: settledHold(),
    hold: pendingOf<undefined>(),
    check: () => Promise.resolve('proceed'),
    order: [],
    timers: [],
    cancels: [],
    signals: [],
    now: 1000,
    sink: new MemorySink(),
  };
}

/** Records `text` after the microtasks that the closing of a progress started. */
function later(scene: Scene, text: string): void {
  queueMicrotask(() => {
    scene.order.push(text);
  });
}

function portsOf(scene: Scene): PreReloadPorts {
  return {
    firstCheck: async (base, dialogs, cancellation) => {
      scene.order.push(`firstCheck ${String(base)}`);
      scene.signals.push(cancellation);
      await scene.hold.promise;
      return scene.check(dialogs);
    },
    dialogs: {
      installInWSL: () => Promise.resolve(),
      showError: message => {
        later(scene, `check dialog ${message}`);
        return Promise.resolve(undefined);
      },
      showModal: (icon, message) => {
        later(scene, `check ${icon} dialog ${message}`);
        return Promise.resolve(undefined);
      },
      openExternal: () => Promise.resolve(undefined),
      revealLog: () => undefined,
    },
    config: {
      files: {
        list: async folder => {
          await scene.readHold.promise;
          return (scene.tree[folder] ?? []).map(name => ({
            name,
            kind: name.endsWith('.json') ? 'file' : 'folder',
          }));
        },
        read: file =>
          Promise.resolve(Buffer.from(scene.contents[file] ?? '{"image":"i"}')),
        exists: () => Promise.resolve(true),
      },
      surfaces: {
        pick: () => {
          later(scene, 'pick');
          return Promise.resolve(scene.pick);
        },
        dialogs: {
          showError: message => {
            later(scene, `error ${message}`);
            return Promise.resolve(undefined);
          },
          revealLog: () => undefined,
        },
        showWarning: () => {
          later(scene, 'warning');
          return Promise.resolve(undefined);
        },
        openPreview: () => {
          later(scene, 'preview');
          return Promise.resolve();
        },
      },
      // eslint-disable-next-line id-length -- the choice's dependency is named cli
      cli: {
        readConfiguration: async (input, stdin, onEvent, cancellation) => {
          scene.order.push('readConfiguration');
          scene.signals.push(cancellation);
          await scene.readHold.promise;
          return scene.read;
        },
      },
      useTemplate: () => Promise.resolve(),
      compare: (left, right) => left.localeCompare(right, 'en'),
      translate: template => template,
      logger: createLogger(scene.sink, {minimumLevel: () => 'info'}),
    },
    clock: () => {
      scene.now += 5;
      return scene.now;
    },
    progress: {
      showProgress: (title, until, cancel) => {
        scene.cancels.push(cancel);
        scene.order.push(`progress shown ${title}`);
        void until.then(() => {
          scene.order.push('progress closed');
        });
      },
      setTimer: (milliseconds, callback) => {
        scene.timers.push(callback);
        return () => undefined;
      },
      translate: template => template,
    },
  };
}

const REQUEST = {
  folder: FOLDER,
  dockerPath: '/usr/bin/docker',
  mountGitWorktreeCommonDir: false,
  features: {defaultFeatures: {}, lockfile: true},
};

/** Starts the checks with the read slow, passes the check, and fires the S283 timer while the read waits. */
async function slowStarted(scene: Scene) {
  scene.readHold = pendingOf<undefined>();
  const running = beforeReload(portsOf(scene), REQUEST);
  await settled();
  scene.hold.resolve(undefined);
  await settled();
  scene.timers[1]?.();
  return {running};
}

/** Runs the checks with S283 shown while the read waits, and the progress closed by the end. */
async function slowRun(scene: Scene) {
  const {running} = await slowStarted(scene);
  scene.readHold.resolve(undefined);
  const outcome = await running;
  outcome.progress.close();
  await settled();
  return outcome.choice;
}

/** Runs the checks, shows S283, presses its Cancel while the read waits, and gives how they ended. */
async function cancelledRun(scene: Scene) {
  const {running} = await slowStarted(scene);
  scene.cancels[0]?.();
  scene.readHold.resolve(undefined);
  return running;
}

/** Runs the checks with the check released at once. */
async function fastRun(scene: Scene) {
  scene.hold.resolve(undefined);
  const outcome = await beforeReload(portsOf(scene), REQUEST);
  outcome.progress.close();
  await settled();
  return outcome;
}

function lines(scene: Scene): string[] {
  return scene.sink.lines.map(line => `${line.level}: ${line.message}`);
}

describe('the checks before a reload (card containers-24, ruling (c))', () => {
  it('F-0202 AC-17, F-0206 BR-19: the checks run in order: the configuration is read only after the engine check passed', async () => {
    const scene = sceneOf();
    const running = beforeReload(portsOf(scene), REQUEST);
    await settled();
    const during = [...scene.order];
    scene.hold.resolve(undefined);
    await running;
    deepStrictEqual(
      [during, scene.order],
      [[`firstCheck ${FOLDER}`], [`firstCheck ${FOLDER}`, 'readConfiguration']],
    );
  });

  it('ruling (c): a chosen configuration waits for the check', async () => {
    const scene = sceneOf();
    let outcome: Awaited<ReturnType<typeof beforeReload>> | undefined;
    const running = beforeReload(portsOf(scene), REQUEST).then(done => {
      outcome = done;
    });
    await settled();
    const during = outcome;
    scene.hold.resolve(undefined);
    await running;
    deepStrictEqual(
      [during, outcome?.choice],
      [
        undefined,
        {
          kind: 'chosen',
          configFile: MAIN,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
      ],
    );
  });

  it('F-0202 AC-17: when the check fails, only its dialog shows, the answer is stopped, and the configuration is not read', async () => {
    const scene = sceneOf();
    scene.check = async dialogs => {
      await dialogs.showError('Docker is missing', '', []);
      return 'stopped';
    };
    const {choice} = await fastRun(scene);
    deepStrictEqual(
      [
        choice,
        scene.order.filter(entry =>
          /dialog|error|readConfiguration/.test(entry),
        ),
        lines(scene),
      ],
      [{kind: 'stopped'}, ['check dialog Docker is missing'], []],
    );
  });

  it('ruling (c): a check that stops before the picker shows no picker', async () => {
    const scene = sceneOf();
    scene.tree = TWO_FILES;
    scene.check = () => Promise.resolve('stopped');
    const choice = await slowRun(scene);
    deepStrictEqual(
      [
        choice,
        scene.order.includes('pick'),
        scene.order.includes('readConfiguration'),
      ],
      [{kind: 'stopped'}, false, false],
    );
  });

  it('ruling (c): the picker waits for a passing check', async () => {
    const scene = sceneOf();
    scene.tree = TWO_FILES;
    const running = beforeReload(portsOf(scene), REQUEST);
    await settled();
    const during = scene.order.includes('pick');
    scene.hold.resolve(undefined);
    const outcome = await running;
    outcome.progress.close();
    await settled();
    deepStrictEqual(
      [during, scene.order.includes('pick'), outcome.choice],
      [
        false,
        true,
        {
          kind: 'chosen',
          configFile: DOTFILE,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
      ],
    );
  });

  it('ruling (c): a surface closes the progress before it shows, on every surface', async () => {
    const picker = sceneOf();
    picker.tree = TWO_FILES;
    const warned = sceneOf();
    warned.contents[MAIN] = '{"name":"x"}';
    const preview = sceneOf();
    preview.contents[MAIN] = '';
    const refused = sceneOf();
    refused.read = Promise.resolve({
      ...CONFIGURATION,
      workspaceFolder: 'src',
    });
    const seen: unknown[] = [];
    for (const scene of [picker, warned, preview, refused]) {
      await slowRun(scene);
      const surfaces = scene.order.filter(
        entry => entry !== 'readConfiguration',
      );
      const from = surfaces.findIndex(entry =>
        entry.startsWith('progress shown'),
      );
      seen.push(surfaces.slice(from, from + 3));
    }
    deepStrictEqual(seen, [
      [`progress shown ${START}`, 'progress closed', 'pick'],
      [`progress shown ${START}`, 'progress closed', 'warning'],
      [`progress shown ${START}`, 'progress closed', 'preview'],
      [
        `progress shown ${START}`,
        'progress closed',
        'error Workspace folder in devcontainer.json must be an absolute path.',
      ],
    ]);
  });

  for (const [kind, shown, seen] of [
    [
      'error',
      async (dialogs: EngineDialogPort) => {
        await dialogs.showError('Docker is missing', '', []);
      },
      'check dialog Docker is missing',
    ],
    [
      'info',
      async (dialogs: EngineDialogPort) => {
        await dialogs.showModal('info', 'Docker is missing', '', []);
      },
      'check info dialog Docker is missing',
    ],
  ] as const) {
    it(`F-0202 AC-31, AC-33, F-0201 AC-34: a check that takes two seconds shows S332, and a check dialog (${kind}) closes it before it shows; S283 never shows`, async () => {
      const scene = sceneOf();
      scene.check = async dialogs => {
        await shown(dialogs);
        return 'stopped';
      };
      const running = beforeReload(portsOf(scene), REQUEST);
      await settled();
      scene.timers[0]?.();
      scene.hold.resolve(undefined);
      const outcome = await running;
      await settled();
      deepStrictEqual(
        [outcome.choice, scene.order, scene.timers.length],
        [
          {kind: 'stopped'},
          [
            `firstCheck ${FOLDER}`,
            `progress shown ${STARTING}`,
            'progress closed',
            seen,
          ],
          1,
        ],
      );
    });
  }

  it('F-0202 AC-32: Cancel on S332 ends the command cancelled, aborts the check, and reads nothing, though the check had not failed', async () => {
    const scene = sceneOf();
    const running = beforeReload(portsOf(scene), REQUEST);
    await settled();
    scene.timers[0]?.();
    scene.cancels[0]?.();
    const outcome = await running;
    outcome.progress.close();
    await settled();
    deepStrictEqual(
      [
        outcome.choice,
        scene.signals.map(signal => signal.aborted),
        outcome.cancellation.aborted,
        scene.order.includes('readConfiguration'),
        lines(scene),
      ],
      [
        {kind: 'cancelled'},
        [true],
        true,
        false,
        ['info: the command was cancelled while the engine was checked'],
      ],
    );
  });

  it('ruling (c): a fast run never shows a progress', async () => {
    const scene = sceneOf();
    const {choice} = await fastRun(scene);
    for (const timer of scene.timers) {
      timer();
    }
    await settled();
    deepStrictEqual(
      [choice.kind, scene.order.filter(entry => entry.startsWith('progress'))],
      ['chosen', []],
    );
  });

  it('ruling (c): a check that rejects answers stopped, logs it, shows nothing and leaves no unhandled rejection', async () => {
    const scene = sceneOf();
    scene.check = () => Promise.reject(new Error('boom'));
    let choice: unknown;
    const unhandled = await unhandledDuring(async () => {
      choice = (await fastRun(scene)).choice;
    });
    deepStrictEqual(
      [
        choice,
        unhandled,
        lines(scene),
        scene.order.filter(entry =>
          /^(pick|error|warning|preview|information|check dialog|progress)/.test(
            entry,
          ),
        ),
      ],
      [{kind: 'stopped'}, [], ['error: the engine check failed: boom'], []],
    );
  });

  it('ruling (c): a check that rejects with something that is not an error is logged by its text', async () => {
    const scene = sceneOf();
    const failing = pendingOf<FirstCheckResult>();
    scene.check = () => {
      failing.reject('plain');
      return failing.promise;
    };
    await fastRun(scene);
    deepStrictEqual(
      lines(scene).filter(line => line.startsWith('error')),
      ['error: the engine check failed: plain'],
    );
  });

  it('F-0408 AC-8, BR-15: the log says Reading configuration before the read and the time it took after it, in the format of the Resolving Remote phase', async () => {
    const scene = sceneOf();
    scene.hold.resolve(undefined);
    await beforeReload(portsOf(scene), REQUEST);
    deepStrictEqual(
      [lines(scene), scene.order],
      [
        ['info: Reading configuration', 'info: Reading configuration: 5 ms'],
        [`firstCheck ${FOLDER}`, 'readConfiguration'],
      ],
    );
  });

  it('F-0408 AC-8: the checks’ time is logged when the progress closes, from the start of the progress to its close', async () => {
    const scene = sceneOf();
    scene.hold.resolve(undefined);
    const before = await beforeReload(portsOf(scene), REQUEST);
    const open = lines(scene);
    before.progress.close();
    before.progress.close();
    deepStrictEqual(
      [open, lines(scene)],
      [
        ['info: Reading configuration', 'info: Reading configuration: 5 ms'],
        [
          'info: Reading configuration',
          'info: Reading configuration: 5 ms',
          'info: the checks before the reload took 15 ms',
        ],
      ],
    );
  });

  it('F-0408 AC-8: a read that throws still logs the time it took, and the failure is the command’s', async () => {
    const scene = sceneOf();
    scene.read = Promise.reject(new Error('no disk'));
    scene.hold.resolve(undefined);
    const failure = await beforeReload(portsOf(scene), REQUEST).then(
      () => 'no failure',
      (caught: unknown) => (caught instanceof Error ? caught.message : ''),
    );
    deepStrictEqual(
      [failure, lines(scene)],
      [
        'no disk',
        [
          'info: Reading configuration',
          'info: the checks before the reload took 10 ms',
          'info: Reading configuration: 10 ms',
        ],
      ],
    );
  });

  it('ruling (c): a choice that throws closes the progress and the command ends with the failure', async () => {
    const scene = sceneOf();
    scene.read = Promise.reject(new Error('no disk'));
    scene.hold.resolve(undefined);
    let failure: unknown;
    await beforeReload(portsOf(scene), REQUEST).catch((caught: unknown) => {
      failure = caught;
    });
    for (const timer of scene.timers) {
      timer();
    }
    await settled();
    deepStrictEqual(
      [
        failure instanceof Error ? failure.message : failure,
        scene.order.some(entry => entry.startsWith('progress shown')),
      ],
      ['no disk', false],
    );
  });

  it('F-0408 AC-7: Cancel on S283 aborts the read’s signal, and the choice is cancelled with nothing shown', async () => {
    const scene = sceneOf();
    scene.read = Promise.resolve({kind: 'cancelled'});
    const outcome = await cancelledRun(scene);
    await settled();
    deepStrictEqual(
      [
        outcome.choice.kind,
        scene.signals.map(signal => signal.aborted),
        outcome.cancellation.aborted,
        scene.order.filter(entry => !entry.startsWith('progress')),
        lines(scene).filter(line => line.includes('was cancelled')),
      ],
      [
        'cancelled',
        [false, true],
        true,
        [`firstCheck ${FOLDER}`, 'readConfiguration'],
        ['info: the command was cancelled while reading the configuration'],
      ],
    );
  });

  it('F-0408 AC-7: a read that fails after Cancel is a cancelled choice, not a failure', async () => {
    const scene = sceneOf();
    scene.read = Promise.reject(new Error('killed'));
    scene.read.catch(() => undefined);
    const outcome = await cancelledRun(scene);
    deepStrictEqual(outcome.choice.kind, 'cancelled');
  });
});

describe('the checks an open command runs before its reload (card coverage-117)', () => {
  const FEATURE = 'ghcr.io/owner/features/bad';
  const MANIFEST = JSON.stringify({
    disallowedFeatures: [{featureIdPrefix: FEATURE}],
  });

  /** A port value the scene does not check: it resolves to nothing. */
  function noOperation(): Promise<undefined> {
    return Promise.resolve(undefined);
  }

  /** A translate port the scene does not check: the template itself. */
  function identity(template: string): string {
    return template;
  }

  /** What the command's reads give: a configuration that asks for `FEATURE`. */
  const FEATURE_CONFIGURATION: ConfigurationResult = {
    kind: 'configuration',
    configuration: {image: 'i', features: {[FEATURE]: {}}},
    workspaceFolder: '/workspaces/p',
    workspaceMount: undefined,
    mergedConfiguration: undefined,
  };

  /** The command's scene: its pending refusal warning, its timers, and the checks' cancel. */
  interface CommandScene {
    warn: Pending<'learnMore' | 'cancel'>;
    timers: Array<() => void>;
    cancels: Array<() => void>;
    lines: () => string[];
    /** The bridge each configuration read went through, by name, with the folder it was asked for. */
    reads: string[];
  }

  /** The command over its scene, whose chosen configuration asks for `FEATURE`. */
  function commandOf(
    handedOver?: string[],
    readBridge?: NonNullable<CommandChecksPorts['readBridge']>,
  ): {
    scene: CommandScene;
    start: () => Promise<BeforeReload>;
  } {
    const sink = new MemorySink();
    const warn = pendingOf<'learnMore' | 'cancel'>();
    const timers: Array<() => void> = [];
    const cancels: Array<() => void> = [];
    const scene: CommandScene = {
      warn,
      timers,
      cancels,
      lines: () => sink.lines.map(line => `${line.level}: ${line.message}`),
      reads: [],
    };
    function start() {
      return commandBeforeReload(
        {
          settings: {
            mountGitWorktreeCommonDir: () => false,
            defaultFeatures: () => undefined,
            lockfile: () => undefined,
          },
          dialogs: {
            installInWSL: () => Promise.resolve(),
            showError: noOperation,
            showModal: noOperation,
            openExternal: noOperation,
            revealLog: () => undefined,
          },
          config: {
            files: {
              list: folder =>
                Promise.resolve(
                  (folder === FOLDER
                    ? ['.devcontainer']
                    : folder === `${FOLDER}/.devcontainer`
                      ? ['devcontainer.json']
                      : []
                  ).map(name => ({
                    name,
                    kind: name.endsWith('.json') ? 'file' : 'folder',
                  })),
                ),
              read: () => Promise.resolve(Buffer.from('{"image":"i"}')),
              exists: () => Promise.resolve(true),
            },
            surfaces: {
              pick: () => Promise.resolve({kind: 'picked', index: 0}),
              dialogs: {
                showError: noOperation,
                revealLog: () => undefined,
              },
              showWarning: noOperation,
              openPreview: () => Promise.resolve(),
            },
            useTemplate: noOperation,
            compare: (left, right) => left.localeCompare(right, 'en'),
            translate: identity,
          },
          bridge: {
            readConfiguration: () => {
              scene.reads.push('local');
              return Promise.resolve(FEATURE_CONFIGURATION);
            },
          },
          ...(readBridge === undefined ? {} : {readBridge}),
          progress: {
            showProgress: (title, until, cancel) => {
              cancels.push(cancel);
              void until;
            },
            setTimer: (milliseconds, callback) => {
              timers.push(callback);
              return () => undefined;
            },
            translate: identity,
          },
          clock: () => 0,
          ...(handedOver === undefined
            ? {}
            : {
                handOverChosen: (folder: string, configFile: string) => {
                  handedOver.push(`${folder} ${configFile}`);
                  return Promise.resolve();
                },
              }),
          problematic: {
            manifest: {
              environment: {},
              download: () => Promise.resolve(MANIFEST),
              kept: () => undefined,
              keep: () => undefined,
              now: () => 0,
              setTimer: () => () => undefined,
              translate: identity,
              logger: createLogger(sink, {minimumLevel: () => 'info'}),
            },
            warn: () => warn.promise,
            openExternal: noOperation,
          },
          logger: createLogger(sink, {minimumLevel: () => 'info'}),
        },
        () => Promise.resolve('proceed'),
        FOLDER,
        '/usr/bin/docker',
      );
    }
    return {scene, start};
  }

  it('F-0417 BR-5 (#3440): the chosen configuration is handed over as soon as it is chosen, while the Feature check after the choice still waits on its warning', async () => {
    const handedOver: string[] = [];
    const {scene, start} = commandOf(handedOver);
    const running = start();
    await settled();
    scene.timers[1]?.();
    await settled();
    const whileWarning = [...handedOver];
    scene.warn.resolve('cancel');
    const outcome = await running;
    deepStrictEqual(
      [whileWarning, outcome.choice.kind],
      [[`${FOLDER} ${FOLDER}/.devcontainer/devcontainer.json`], 'rejected'],
    );
  });

  it('F-0207 AC-20 (c5343-read-bridge): the configuration read goes through the bridge the run’s read port gives for the folder, and the chosen file stays the path the choice named', async () => {
    const handedOver: string[] = [];
    const asked: string[] = [];
    const {scene, start} = commandOf(handedOver, folder => {
      asked.push(folder);
      return Promise.resolve({
        readConfiguration: () => {
          scene.reads.push('distro');
          return Promise.resolve(FEATURE_CONFIGURATION);
        },
      });
    });
    const running = start();
    await settled();
    scene.timers[1]?.();
    await settled();
    scene.warn.resolve('cancel');
    await running;
    deepStrictEqual(
      [scene.reads, asked, handedOver],
      [
        ['distro'],
        [FOLDER],
        [`${FOLDER} ${FOLDER}/.devcontainer/devcontainer.json`],
      ],
    );
  });

  it('F-0207 AC-20 (c5343-local-read): without a read port the configuration read goes through the local bridge', async () => {
    const {scene, start} = commandOf();
    const running = start();
    await settled();
    scene.timers[1]?.();
    await settled();
    scene.warn.resolve('cancel');
    await running;
    deepStrictEqual(scene.reads, ['local']);
  });

  it('coverage-117: a refusal warning that fails while the checks are not cancelled rethrows', async () => {
    const {scene, start} = commandOf();
    scene.warn.reject(new Error('the dialog died'));
    scene.warn.promise.catch(() => undefined);
    const running = start();
    const caught: unknown[] = [];
    running.catch((reason: unknown) => caught.push(reason));
    await settled();
    deepStrictEqual(
      caught.length === 1 && caught[0] instanceof Error && caught[0].message,
      'the dialog died',
    );
  });

  it('coverage-117: a cancel while the refusal is asked gives a cancelled choice', async () => {
    const {scene, start} = commandOf();
    const running = start();
    await settled();
    scene.timers[1]?.();
    scene.cancels[0]?.();
    scene.warn.reject(new Error('the dialog died'));
    scene.warn.promise.catch(() => undefined);
    const outcome = await running;
    deepStrictEqual(
      [
        [outcome.choice, outcome.cancellation.aborted],
        scene.lines().filter(line => line.includes('cancelled')),
      ],
      [
        [{kind: 'cancelled'}, true],
        ['info: the command was cancelled while reading the configuration'],
      ],
    );
  });
});
