import {deepStrictEqual} from 'node:assert';
import {mock} from 'node:test';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {CliTarget} from '../../src/cli/cli-arguments.ts';
import {cliBridgeOf} from '../../src/cli/cli-bridge.ts';
import type {
  CliHost,
  CliLine,
  CliRun,
  StdinOf,
} from '../../src/cli/cli-host.ts';
import type {CliEvent} from '../../src/cli/cli-lines.ts';
import type {OverrideStore} from '../../src/cli/override-files.ts';

const TARGET: CliTarget = {
  workspaceFolder: '/work/ws1',
  configFile: '/work/ws1/.devcontainer/devcontainer.json',
  dockerPath: 'docker',
  idLabels: ['a=b'],
  mountWorkspaceGitRoot: true,
  mountGitWorktreeCommonDir: false,
  features: {defaultFeatures: {}, lockfile: true},
  mounts: [],
  logLevel: 'info',
};

const UP_OPTIONS = {
  removeExistingContainer: false,
  buildNoCache: false,
  workspaceMountConsistency: 'cached',
  gpuAvailability: 'detect',
};

const UP_LINE =
  '{"outcome":"success","containerId":"c1","remoteUser":"root","remoteWorkspaceFolder":"/workspaces/ws1"}';

type Script = (
  cliArguments: readonly string[],
  onLine: (line: CliLine) => void,
  cancellation: AbortSignal,
  onStdin?: StdinOf,
) => Promise<CliRun>;

/** A bridge over a scripted host, a config file with `configText`, and a recording override store. */
function setup(
  script: Script,
  options: {
    configText?: string;
    environment?: Record<string, string | undefined>;
    removeFails?: boolean;
    rewrite?: (configText: string) => string | undefined;
    envText?: string;
    composeDelimiter?: string;
  } = {},
) {
  const calls: string[][] = [];
  const stdinOf: Array<StdinOf | undefined> = [];
  const environments: Array<Readonly<Record<string, string>> | undefined> = [];
  const written: string[] = [];
  const removed: string[] = [];
  const reads: string[] = [];
  const sink = new MemorySink();
  const host: CliHost = {
    onClient: true,
    run: (cliArguments, onLine, cancellation, onStdin, environment) => {
      stdinOf.push(onStdin);
      environments.push(environment);
      calls.push([...cliArguments]);
      return script(cliArguments, onLine, cancellation, onStdin);
    },
  };
  const overrides: OverrideStore = {
    write: text => {
      written.push(text);
      return Promise.resolve('/store/o.json');
    },
    remove: file => {
      removed.push(file);
      return options.removeFails === true
        ? Promise.reject(new Error('busy'))
        : Promise.resolve();
    },
  };
  const bridge = cliBridgeOf(
    host,
    {
      readText: file => {
        reads.push(file);
        const text = /[\\/]\.env$/u.test(file)
          ? options.envText
          : options.configText;
        return text === undefined
          ? Promise.reject(new Error('no file'))
          : Promise.resolve(text);
      },
    },
    overrides,
    options.environment ?? {},
    createLogger(sink, {minimumLevel: () => 'info'}),
    options.rewrite,
    options.composeDelimiter,
  );
  return {bridge, calls, stdinOf, environments, written, removed, sink, reads};
}

/** A script that ends with `result` and `status`. */
function ending(result: string | undefined, status: number | null = 0): Script {
  return () => Promise.resolve({kind: 'ran', result, status});
}

/** A script that prints `line` on stderr, then ends with `result`. */
function onStderr(line: string, result: string | undefined): Script {
  return (cliArguments, onLine) => {
    onLine({stream: 'stderr', line});
    return Promise.resolve({kind: 'ran', result, status: 0});
  };
}

const NEVER = new AbortController().signal;

import {movedCwdLine} from '../../src/cli/spawn-cwd.ts';

describe('the CLI bridge (card containers-04)', () => {
  it('C3: a run whose pre-pass changes nothing writes no override file and passes none', async () => {
    const {bridge, calls, written} = setup(ending(UP_LINE), {
      configText: '{"image": "alpine"}',
    });
    await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(
      [written, calls[0]?.includes('--override-config')],
      [[], false],
    );
  });

  it('a bridge given its own rewrite writes the override that rewrite gives, and none when it gives none (card containers-151)', async () => {
    const rewritten = setup(ending(UP_LINE), {
      configText: '{"image": "alpine"}',
      rewrite: text => `${text.slice(0, -1)}, "workspaceFolder": "/w"}`,
    });
    const untouched = setup(ending(UP_LINE), {
      configText: '{"image": "alpine"}',
      rewrite: () => undefined,
    });
    await rewritten.bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    await untouched.bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(
      [rewritten.written, untouched.written],
      [['{"image": "alpine", "workspaceFolder": "/w"}'], []],
    );
  });

  it('F-0415 7.E6: up, run-user-commands and read-configuration hand their onStdin to the host', async () => {
    const {bridge, stdinOf} = setup(
      ending('{"outcome":"success","result":"done"}'),
    );
    function onStdin(): void {
      void 0;
    }
    await Promise.all([
      bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER, onStdin),
      bridge.runUserCommands(TARGET, 'c1', () => undefined, NEVER, onStdin),
    ]);
    await bridge.readConfiguration(
      TARGET,
      'c1',
      () => undefined,
      NEVER,
      onStdin,
    );
    deepStrictEqual(
      [stdinOf.length, stdinOf.every(each => each === onStdin)],
      [3, true],
    );
  });

  it('F-0413 BR-4: the environment of the target reaches the host, and a target with none gives it none', async () => {
    const {bridge, environments} = setup(ending(UP_LINE));
    await bridge.up(
      {...TARGET, environment: {COMPOSE_PROJECT_NAME: 'proj'}},
      UP_OPTIONS,
      () => undefined,
      NEVER,
    );
    await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(environments, [{COMPOSE_PROJECT_NAME: 'proj'}, undefined]);
  });

  it('C3: a run whose pre-pass changes something writes the override file, passes it, and removes it after success', async () => {
    const {bridge, calls, written, removed} = setup(ending(UP_LINE), {
      configText: '{"name": "${localEnv:V:dflt}"}',
      environment: {V: ''},
    });
    const result = await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    const flag = calls[0]?.indexOf('--override-config') ?? -1;
    deepStrictEqual(
      [result.kind, written, calls[0]?.[flag + 1], removed],
      ['up', ['{"name": "dflt"}'], '/store/o.json', ['/store/o.json']],
    );
  });

  it('F-0412 Q-1: a configuration whose image is dropped writes the override without it and logs why', async () => {
    const {bridge, written, sink} = setup(ending(UP_LINE), {
      configText: '{"image": "alpine:3.22", "dockerFile": "Dockerfile"}',
    });
    await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(
      [
        written.map(text => JSON.parse(text) as unknown),
        sink.lines.map(line => line.message),
      ],
      [
        [{dockerFile: 'Dockerfile'}],
        [
          "the configuration's image is ignored, because it also builds from a Dockerfile (F-0412 Q-1)",
        ],
      ],
    );
  });

  it('#4617: the preload line that says a spawn was moved is one warning naming the folder and the temporary folder, and no event', async () => {
    const events: unknown[] = [];
    const {bridge, sink} = setup(
      onStderr(movedCwdLine('C:\\w\\f412end.', 'C:\\Temp'), UP_LINE),
    );
    await bridge.up(TARGET, UP_OPTIONS, event => events.push(event), NEVER);
    deepStrictEqual(
      [events, sink.lines.map(line => [line.level, line.message])],
      [
        [],
        [
          [
            'warn',
            "the folder C:\\w\\f412end. can't be a working directory on Windows; the dev container CLI's commands run from C:\\Temp, and a relative path in initializeCommand resolves there",
          ],
        ],
      ],
    );
  });

  it('C3: the override file is removed after a lifecycle failure and after a cancel', async () => {
    const config = {
      configText: '{"name": "${localEnv:V:dflt}"}',
      environment: {V: ''},
    };
    const failing = setup(
      ending(
        '{"outcome":"error","message":"m","description":"onCreateCommand from devcontainer.json failed."}',
        1,
      ),
      config,
    );
    const failure = await failing.bridge.up(
      TARGET,
      UP_OPTIONS,
      () => undefined,
      NEVER,
    );
    const controller = new AbortController();
    const cancelling = setup(
      (cliArguments, onLine, cancellation) =>
        new Promise(resolve => {
          function ended(): void {
            resolve({kind: 'ran', result: undefined, status: null});
          }
          if (cancellation.aborted) {
            ended();
          }
          cancellation.addEventListener('abort', ended);
        }),
      config,
    );
    const running = cancelling.bridge.up(
      TARGET,
      UP_OPTIONS,
      () => undefined,
      controller.signal,
    );
    controller.abort();
    deepStrictEqual(
      [failure.kind, await running, failing.removed, cancelling.removed],
      [
        'lifecycleFailed',
        {kind: 'cancelled'},
        ['/store/o.json'],
        ['/store/o.json'],
      ],
    );
  });

  it('C3: a cancel before the run still cancels', async () => {
    const controller = new AbortController();
    controller.abort();
    const {bridge} = setup((cliArguments, onLine, cancellation) =>
      Promise.resolve({
        kind: 'ran',
        result: undefined,
        status: cancellation.aborted ? null : 0,
      }),
    );
    deepStrictEqual(
      await bridge.runUserCommands(
        TARGET,
        'c1',
        () => undefined,
        controller.signal,
      ),
      {kind: 'cancelled'},
    );
  });

  it('C3: a failed removal logs one warn line naming the file and does not change the result', async () => {
    const {bridge, sink} = setup(ending(UP_LINE), {
      configText: '{"name": "${localEnv:V:dflt}"}',
      environment: {V: ''},
      removeFails: true,
    });
    const result = await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(
      [result.kind, sink.lines.map(line => [line.level, line.message])],
      [
        'up',
        [['warn', 'could not remove the override file /store/o.json: busy']],
      ],
    );
  });

  it('C3: a failed removal that throws something else is logged as text', async () => {
    const sink = new MemorySink();
    const bridge = cliBridgeOf(
      {onClient: true, run: ending(UP_LINE)},
      {readText: () => Promise.resolve('{"name": "${localEnv:V:d}"}')},
      {
        write: () => Promise.resolve('/store/o.json'),
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejection that is not an Error
        remove: () => Promise.reject('plain text'),
      },
      {V: ''},
      createLogger(sink, {minimumLevel: () => 'info'}),
    );
    await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual(
      sink.lines.map(line => line.message),
      ['could not remove the override file /store/o.json: plain text'],
    );
  });

  /** The events of a run whose stderr is `lines`, with the token variable referenced. */
  async function eventsOfStderr(lines: readonly string[]): Promise<string[]> {
    const events: CliEvent[] = [];
    const {bridge} = setup(
      (cliArguments, onLine) => {
        for (const line of lines) {
          onLine({stream: 'stderr', line});
        }
        return Promise.resolve({kind: 'ran', result: UP_LINE, status: 0});
      },
      {
        configText: '{"containerEnv": {"T": "${localEnv:GITHUB_TOKEN}"}}',
        environment: {GITHUB_TOKEN: 's3cr3t-token'},
      },
    );
    await bridge.up(TARGET, UP_OPTIONS, event => events.push(event), NEVER);
    return events.map(event =>
      event.kind === 'log'
        ? `${event.channel ?? '-'}: ${event.text}`
        : `progress: ${event.status}`,
    );
  }

  function rawLine(text: string, channel = 'postCreate'): string {
    return JSON.stringify({type: 'raw', level: 3, text, channel});
  }

  function buildLine(text: string): string {
    return JSON.stringify({type: 'raw', level: 3, text});
  }

  it('R-26, ADR-0011 amendment 3: raw events of a lifecycle command that split a value show what goes before it at once, and the value only as its reference', async () => {
    deepStrictEqual(
      await eventsOfStderr([rawLine('echo s3cr3t-'), rawLine('token\n')]),
      ['postCreate: echo ', 'postCreate: ${localEnv:GITHUB_TOKEN}\n'],
    );
  });

  it('R-26: raw events of the build that split a value reach the caller as one raw event with the reference', async () => {
    deepStrictEqual(
      await eventsOfStderr([buildLine('echo s3cr3t-'), buildLine('token\n')]),
      ['-: echo ${localEnv:GITHUB_TOKEN}\n'],
    );
  });

  it('R-26, F-0412 AC-11: the build’s own raw output, which has no channel, reaches the log with a secret in it as its reference', async () => {
    const build = JSON.stringify({
      type: 'raw',
      level: 2,
      text: '#4 [2/3] RUN echo s3cr3t-token\n',
    });
    deepStrictEqual(await eventsOfStderr([build]), [
      '-: #4 [2/3] RUN echo ${localEnv:GITHUB_TOKEN}\n',
    ]);
  });

  it('R-26: a held tail is flushed, scrubbed, when the progress of its channel succeeds', async () => {
    const succeeded = JSON.stringify({
      type: 'progress',
      name: 'Running',
      status: 'succeeded',
      channel: 'postCreate',
    });
    deepStrictEqual(
      await eventsOfStderr([rawLine('abc s3cr3t-token'), succeeded]),
      ['postCreate: abc ${localEnv:GITHUB_TOKEN}', 'progress: succeeded'],
    );
  });

  it('R-26: the progress of another channel leaves a held tail where it is, and the end of the process flushes it', async () => {
    const other = JSON.stringify({
      type: 'progress',
      name: 'Running',
      status: 'succeeded',
      channel: 'postStart',
    });
    deepStrictEqual(await eventsOfStderr([rawLine('abc s3cr3t'), other]), [
      'postCreate: abc ',
      'progress: succeeded',
      'postCreate: s3cr3t',
    ]);
  });

  /** A run that prints `first` to stderr, waits for the test to tick, then prints `rest` and ends. */
  async function idleRun(
    first: readonly string[],
    milliseconds: number,
    rest: readonly string[],
  ): Promise<{whileWaiting: string[]; atEnd: string[]}> {
    mock.timers.enable({apis: ['setTimeout']});
    try {
      const events: CliEvent[] = [];
      const scripted: {
        print: (line: string) => void;
        finish: () => void;
      } = {print: () => undefined, finish: () => undefined};
      const {bridge} = setup(
        (cliArguments, onLine) => {
          scripted.print = line => {
            onLine({stream: 'stderr', line});
          };
          first.forEach(scripted.print);
          return new Promise(resolve => {
            scripted.finish = () => {
              resolve({kind: 'ran', result: UP_LINE, status: 0});
            };
          });
        },
        {
          configText: '{"containerEnv": {"T": "${localEnv:GITHUB_TOKEN}"}}',
          environment: {GITHUB_TOKEN: 's3cr3t-token'},
        },
      );
      function texts(): string[] {
        return events.map(event =>
          event.kind === 'log' ? event.text : event.name,
        );
      }
      const running = bridge.up(
        TARGET,
        UP_OPTIONS,
        event => events.push(event),
        NEVER,
      );
      await Promise.resolve();
      await Promise.resolve();
      mock.timers.tick(milliseconds);
      const whileWaiting = texts();
      rest.forEach(scripted.print);
      scripted.finish();
      await running;
      return {whileWaiting, atEnd: texts()};
    } finally {
      mock.timers.reset();
    }
  }

  it('remote-oss/remote-containers#126: a prompt with no newline reaches the caller once its command prints nothing more, before the run reads its answer', async () => {
    deepStrictEqual(
      await idleRun([rawLine('Open the URL? [Y/n] > ')], 50, [
        rawLine('got=y\n'),
      ]),
      {
        whileWaiting: ['Open the URL? [Y/n] > '],
        atEnd: ['Open the URL? [Y/n] > ', 'got=y\n'],
      },
    );
  });

  it('ADR-0011 amendment 3: what a lifecycle command prints reaches the caller at once, an unfinished line included', async () => {
    deepStrictEqual(
      await idleRun([rawLine('Open the URL? ')], 0, [rawLine('[Y/n] > ')]),
      {
        whileWaiting: ['Open the URL? '],
        atEnd: ['Open the URL? ', '[Y/n] > '],
      },
    );
  });

  it("remote-oss/remote-containers#126: an unfinished line of the build's own output still waits while it is printing", async () => {
    deepStrictEqual(
      await idleRun([buildLine('#4 [2/3] ')], 49, [buildLine('RUN ls\n')]),
      {whileWaiting: [], atEnd: ['#4 [2/3] RUN ls\n']},
    );
  });

  it('R-26: a value split across two chunks of one burst is joined and scrubbed at once', async () => {
    deepStrictEqual(
      await idleRun([rawLine('echo s3cr3t-'), rawLine('token')], 0, []),
      {
        whileWaiting: ['echo ', '${localEnv:GITHUB_TOKEN}'],
        atEnd: ['echo ', '${localEnv:GITHUB_TOKEN}'],
      },
    );
  });

  it('R-26: the start of a value that ends a lifecycle chunk waits for the idle release', async () => {
    deepStrictEqual(await idleRun([rawLine('say s3cr')], 49, []), {
      whileWaiting: ['say '],
      atEnd: ['say ', 's3cr'],
    });
  });

  it('ADR-0010: stderr noise that looks like a result is a log event and never the result', async () => {
    const noise = 'npm WARN {"outcome":"success","containerId":"x"}';
    const events: CliEvent[] = [];
    const {bridge} = setup(onStderr(noise, undefined));
    const outcome = await bridge.up(
      TARGET,
      UP_OPTIONS,
      event => events.push(event),
      NEVER,
    );
    deepStrictEqual(
      [events, outcome],
      [
        [
          {
            kind: 'log',
            level: 3,
            text: noise,
            channel: undefined,
            type: 'text',
            timestamp: undefined,
            startTimestamp: undefined,
          },
        ],
        {kind: 'noResult', status: 0},
      ],
    );
  });

  it('C3: a process that ends without a result line is noResult for up', async () => {
    const {bridge} = setup(ending(undefined, 137));
    deepStrictEqual(
      await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER),
      {kind: 'noResult', status: 137},
    );
  });

  it('C3: read-configuration that ends without a line is a configuration failure with the last error line, scrubbed', async () => {
    const {bridge} = setup(
      (cliArguments, onLine) => {
        onLine({
          stream: 'stderr',
          line: '{"type":"text","level":2,"text":"Error: no s3cr3t-token here\\n    at x"}',
        });
        return Promise.resolve({kind: 'ran', result: undefined, status: 1});
      },
      {
        configText: '{"a": "${localEnv:GITHUB_TOKEN}"}',
        environment: {GITHUB_TOKEN: 's3cr3t-token'},
      },
    );
    deepStrictEqual(
      await bridge.readConfiguration(TARGET, undefined, () => undefined, NEVER),
      {
        kind: 'configurationFailed',
        message: 'Error: no ${localEnv:GITHUB_TOKEN} here',
      },
    );
  });

  it('C3: read-configuration with a container id passes it, and reads the configuration', async () => {
    const {bridge, calls} = setup(
      ending(
        '{"configuration":{"name":"n"},"workspace":{"workspaceFolder":"/w"}}',
      ),
    );
    const result = await bridge.readConfiguration(
      TARGET,
      'abc',
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      [result.kind, calls[0]?.slice(-3)],
      [
        'configuration',
        ['--container-id', 'abc', '--include-merged-configuration'],
      ],
    );
  });

  it('C3: run-user-commands passes the container id and gives done', async () => {
    const {bridge, calls} = setup(
      ending('{"outcome":"success","result":"done"}'),
    );
    const result = await bridge.runUserCommands(
      TARGET,
      'abc',
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      [result, calls[0]?.slice(-2)],
      [{kind: 'done'}, ['--container-id', 'abc']],
    );
  });

  it('F-0601 BR-13: set-up runs with its arguments and the engine in the environment, reads the attach file for secrets only, and makes no override file', async () => {
    const {bridge, calls, environments, written} = setup(
      ending('{"outcome":"success","mergedConfiguration":{}}'),
    );
    const result = await bridge.setUp(
      {
        containerId: 'abc',
        dockerPath: 'docker',
        logLevel: 'info',
        environment: {DOCKER_HOST: 'tcp://far'},
      },
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      [result, calls[0]?.slice(0, 3), environments[0], written],
      [
        {kind: 'setUp', mergedConfiguration: {}},
        ['set-up', '--container-id', 'abc'],
        {DOCKER_HOST: 'tcp://far'},
        [],
      ],
    );
  });

  it('C3: a host that cannot start the CLI is spawnFailed', async () => {
    const {bridge} = setup(() =>
      Promise.resolve({kind: 'spawnFailed', message: 'ENOENT'}),
    );
    deepStrictEqual(
      await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER),
      {kind: 'spawnFailed', message: 'ENOENT'},
    );
  });

  it('C3: a config file that cannot be read is left for the CLI', async () => {
    const {bridge, written} = setup(ending(UP_LINE));
    const result = await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    deepStrictEqual([result.kind, written], ['up', []]);
  });

  it('R-26: an event with the value of a referenced variable reaches the caller with the reference, and the result message likewise', async () => {
    const events: CliEvent[] = [];
    const {bridge} = setup(
      (cliArguments, onLine) => {
        onLine({
          stream: 'stderr',
          line: '{"type":"start","level":2,"text":"Run: docker run -e T=s3cr3t-token alpine"}',
        });
        onLine({
          stream: 'stderr',
          line: '{"type":"progress","name":"Running s3cr3t-token","status":"running","stepDetail":"echo s3cr3t-token"}',
        });
        onLine({
          stream: 'stderr',
          line: '{"type":"progress","name":"Done","status":"succeeded"}',
        });
        return Promise.resolve({
          kind: 'ran',
          result:
            '{"outcome":"error","message":"Command failed: docker run -e T=s3cr3t-token alpine","description":"An error occurred setting up the container."}',
          status: 1,
        });
      },
      {
        configText: '{"containerEnv": {"T": "${localEnv:GITHUB_TOKEN}"}}',
        environment: {
          GITHUB_TOKEN: 's3cr3t-token',
          OTHER_TOKEN: 'another-long-value',
        },
      },
    );
    const result = await bridge.up(
      TARGET,
      UP_OPTIONS,
      event => events.push(event),
      NEVER,
    );
    deepStrictEqual(
      [
        events.map(event =>
          event.kind === 'log'
            ? event.text
            : `${event.name} | ${String(event.detail)}`,
        ),
        result.kind === 'setupFailed' ? result.message : result,
      ],
      [
        [
          'Run: docker run -e T=${localEnv:GITHUB_TOKEN} alpine',
          'Running ${localEnv:GITHUB_TOKEN} | echo ${localEnv:GITHUB_TOKEN}',
          'Done | undefined',
        ],
        'Command failed: docker run -e T=${localEnv:GITHUB_TOKEN} alpine',
      ],
    );
  });

  it('C3: a process that runs 30 s after its result line is ended, logged, and the result read is returned', async () => {
    mock.timers.enable({apis: ['setTimeout']});
    try {
      const {bridge, sink} = setup((cliArguments, onLine, cancellation) => {
        onLine({stream: 'stdout', line: UP_LINE});
        return new Promise(resolve => {
          cancellation.addEventListener('abort', () => {
            resolve({kind: 'ran', result: UP_LINE, status: null});
          });
        });
      });
      const running = bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
      await Promise.resolve();
      await Promise.resolve();
      mock.timers.tick(30_000);
      const result = await running;
      deepStrictEqual(
        [result.kind, sink.lines.map(line => [line.level, line.message])],
        [
          'up',
          [
            [
              'warn',
              'the dev container CLI kept running after its result; ended',
            ],
          ],
        ],
      );
    } finally {
      mock.timers.reset();
    }
  });
});

/** A script that prints each stderr event, then ends with `result`. */
function printing(
  events: Array<{type: string; text: string; channel?: string}>,
  result: string,
): Script {
  return (cliArguments, onLine) => {
    for (const event of events) {
      onLine({stream: 'stderr', line: JSON.stringify(event)});
    }
    return Promise.resolve({kind: 'ran', result, status: 1});
  };
}

describe('the daemon refusal in the bridge (card containers-11)', () => {
  const SETUP_FAILED =
    '{"outcome":"error","message":"Command failed: docker run x","description":"An error occurred setting up the container.","containerId":"c1"}';
  const MOUNT =
    'docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /nope\n\nRun \'docker run --help\' for more information\n';
  const PORT =
    'docker: Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint e (da74): Bind for 0.0.0.0:47321 failed: port is already allocated\n';

  /** What `up` gave under `events`. */
  async function upGave(
    events: Array<{type: string; text: string; channel?: string}>,
    result = SETUP_FAILED,
  ) {
    const {bridge} = setup(printing(events, result));
    return bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
  }

  it('F-0410 AC-11: a run whose raw stderr refuses the mount fails setupFailed with refusal invalidMount', async () => {
    const result = await upGave([{type: 'raw', text: MOUNT}]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? result.refusal : result,
      'invalidMount',
    );
  });

  it('F-0410 7.E1: the restart path coloured text event gives invalidMount', async () => {
    const coloured =
      '\u001b[1m\u001b[31mError response from daemon: invalid mount config for type "bind": bind source path does not exist: /tmp/x\u001b[39m\u001b[22m\r\n';
    const result = await upGave([{type: 'text', text: coloured}]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? result.refusal : result,
      'invalidMount',
    );
  });

  it('F-0410 7.E2: a port refusal that ends with a CR and an LF is read without the CR', async () => {
    const result = await upGave([
      {type: 'text', text: PORT.replace('\n', '\r\n')},
    ]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? result.refusal : result,
      'portAllocated',
    );
  });

  it('F-0410: two refusals in one event, the later line wins', async () => {
    const result = await upGave([{type: 'raw', text: MOUNT + PORT}]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? result.refusal : result,
      'portAllocated',
    );
  });

  it('F-0410 AC-12: a port refusal gives portAllocated, and the containerId stays', async () => {
    const result = await upGave([{type: 'raw', text: PORT}]);
    deepStrictEqual(
      result.kind === 'setupFailed'
        ? [result.refusal, result.containerId]
        : result,
      ['portAllocated', 'c1'],
    );
  });

  it("ADR-0010: a hook's raw output with the refusal line on its own channel gives no refusal", async () => {
    const result = await upGave([
      {type: 'raw', text: MOUNT, channel: 'postCreate'},
    ]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? 'refusal' in result : result,
      false,
    );
  });

  it('F-0410: two refusals, the last one wins', async () => {
    const result = await upGave([
      {type: 'raw', text: MOUNT},
      {type: 'raw', text: PORT},
    ]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? result.refusal : result,
      'portAllocated',
    );
  });

  it('F-0410: a refusal on a run that fails some other way leaves that result unchanged', async () => {
    const result = await upGave(
      [{type: 'raw', text: MOUNT}],
      '{"outcome":"error","message":"Command failed: docker buildx build x","description":"d"}',
    );
    deepStrictEqual(result.kind, 'buildFailed');
  });

  it('F-0410: a setupFailed with no refusal line has no refusal key', async () => {
    const result = await upGave([{type: 'raw', text: 'plain output\n'}]);
    deepStrictEqual(
      result.kind === 'setupFailed' ? 'refusal' in result : result,
      false,
    );
  });
});

describe('the CLI bridge: outdated (card containers-150)', () => {
  const OUTDATED =
    '{"features":{"ghcr.io/devcontainers/features/git:1":{"current":"1.3.2","wanted":"1.3.2","wantedMajor":"1","latest":"1.3.8","latestMajor":"1"},"./local":"x"}}';

  it('F-0807 5.0 step 8: outdated runs the CLI on the configuration with a JSON output and no container engine', async () => {
    const {bridge, calls} = setup(ending(OUTDATED));
    await bridge.outdated(TARGET, NEVER);
    deepStrictEqual(calls, [
      [
        'outdated',
        '--workspace-folder',
        '/work/ws1',
        '--config',
        '/work/ws1/.devcontainer/devcontainer.json',
        '--output-format',
        'json',
        '--log-level',
        'info',
        '--log-format',
        'json',
      ],
    ]);
  });

  it('F-0807 5.0 step 8: the versions of each Feature come from the one JSON line, and an entry that is no object has none', async () => {
    const {bridge} = setup(ending(OUTDATED));
    deepStrictEqual(await bridge.outdated(TARGET, NEVER), {
      kind: 'outdated',
      features: {
        'ghcr.io/devcontainers/features/git:1': {
          current: '1.3.2',
          wanted: '1.3.2',
          latest: '1.3.8',
        },
        './local': {
          current: undefined,
          wanted: undefined,
          latest: undefined,
        },
      },
    });
  });

  it('F-0807 5.0 step 8: a failing exit, a line that is no object and a result with no features are each a failure', async () => {
    deepStrictEqual(
      [
        await setup(ending(undefined, 1)).bridge.outdated(TARGET, NEVER),
        await setup(ending('[]')).bridge.outdated(TARGET, NEVER),
        await setup(ending('{}')).bridge.outdated(TARGET, NEVER),
      ],
      [
        {kind: 'noResult', status: 1},
        {kind: 'malformedResult', field: 'result'},
        {kind: 'malformedResult', field: 'features'},
      ],
    );
  });
});

describe('the CLI bridge: templates (card containers-76)', () => {
  const REQUEST = {
    workspaceFolder: '/scratch/t1',
    templateId: 'ghcr.io/devcontainers/templates/alpine',
    templateArgs: {imageVariant: '3.22', flag: true},
    features: [{id: 'ghcr.io/devcontainers/features/git:1', options: {}}],
    omitPaths: ['.github/dependabot.yml'],
  };
  const APPLIED = '{"files":["./.devcontainer/devcontainer.json","./a.txt"]}';

  it('F-0802 BR-1: apply runs templates apply with the folder, the id and the options, Features and omitted paths as JSON', async () => {
    const {bridge, calls} = setup(ending(APPLIED));
    await bridge.applyTemplate(REQUEST, () => undefined, NEVER);
    deepStrictEqual(calls, [
      [
        'templates',
        'apply',
        '-w',
        '/scratch/t1',
        '-t',
        'ghcr.io/devcontainers/templates/alpine',
        '-a',
        '{"imageVariant":"3.22","flag":"true"}',
        '-f',
        '[{"id":"ghcr.io/devcontainers/features/git:1","options":{}}]',
        '--omit-paths',
        '[".github/dependabot.yml"]',
        '--log-level',
        'info',
      ],
    ]);
  });

  it('F-0802 BR-1: a false option goes to the CLI as the text false, which it does not read as empty', async () => {
    const {bridge, calls} = setup(ending(APPLIED));
    await bridge.applyTemplate(
      {...REQUEST, templateArgs: {enabled: false}},
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      calls[0]?.[calls[0].indexOf('-a') + 1],
      '{"enabled":"false"}',
    );
  });

  it('F-0802 BR-7: metadata runs templates metadata with the id', async () => {
    const {bridge, calls} = setup(ending('{"id":"alpine"}'));
    await bridge.templateMetadata('ghcr.io/x/templates/t', NEVER);
    deepStrictEqual(calls, [
      ['templates', 'metadata', 'ghcr.io/x/templates/t', '--log-level', 'info'],
    ]);
  });

  it('F-0802 BR-1: an apply that exits 0 with its JSON line gives the files', async () => {
    const {bridge} = setup(ending(APPLIED));
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {
        kind: 'applied',
        files: ['./.devcontainer/devcontainer.json', './a.txt'],
      },
    );
  });

  it('F-0802 7.E1: an apply that exits 1 with an empty stdout is a failure with its status', async () => {
    const {bridge} = setup(ending(undefined, 1));
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {kind: 'noResult', status: 1},
    );
  });

  it('F-0802 7.E1: a non-zero exit is a failure even when stdout holds a line', async () => {
    const {bridge} = setup(ending(APPLIED, 2));
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {kind: 'noResult', status: 2},
    );
  });

  it('F-0802 7.E1: an apply whose stdout is no JSON is a malformed result', async () => {
    const {bridge} = setup(ending('done!'));
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {kind: 'malformedResult', field: 'result'},
    );
  });

  it('F-0802 7.E1: an apply whose files are not a list of text is a malformed result', async () => {
    const {bridge} = setup(ending('{"files":["a",2]}'));
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {kind: 'malformedResult', field: 'files'},
    );
  });

  it('F-0802 BR-7: metadata exits 0 with an object and gives it', async () => {
    const {bridge} = setup(ending('{"id":"alpine","options":{}}'));
    deepStrictEqual(await bridge.templateMetadata('x', NEVER), {
      kind: 'metadata',
      metadata: {id: 'alpine', options: {}},
    });
  });

  it('F-0802 BR-7: metadata that is no object is a malformed result, and a failing exit a failure', async () => {
    const list = setup(ending('[1]'));
    const failing = setup(ending(undefined, 1));
    deepStrictEqual(
      [
        await list.bridge.templateMetadata('x', NEVER),
        await failing.bridge.templateMetadata('x', NEVER),
      ],
      [
        {kind: 'malformedResult', field: 'result'},
        {kind: 'noResult', status: 1},
      ],
    );
  });

  it('F-0802 7.E1: the stderr lines of an apply reach onLine as they are, without their colour codes, and mean nothing', async () => {
    const lines: string[] = [];
    const {bridge} = setup(onStderr('\u001b[31mError: bad\u001b[39m', APPLIED));
    const result = await bridge.applyTemplate(
      REQUEST,
      line => lines.push(line),
      NEVER,
    );
    deepStrictEqual([lines, result.kind], [['Error: bad'], 'applied']);
  });

  it('F-0802 7.E1: a spawn that fails is a failure', async () => {
    const {bridge} = setup(() =>
      Promise.resolve({kind: 'spawnFailed', message: 'no node'}),
    );
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, NEVER),
      {kind: 'spawnFailed', message: 'no node'},
    );
  });

  it('F-0802 7.E1: an abort ends the run, which then gives cancelled', async () => {
    const controller = new AbortController();
    const {bridge} = setup((cliArguments, onLine, cancellation) => {
      controller.abort();
      return Promise.resolve({
        kind: 'ran',
        result: undefined,
        status: cancellation.aborted ? null : 0,
      });
    });
    deepStrictEqual(
      await bridge.applyTemplate(REQUEST, () => undefined, controller.signal),
      {kind: 'cancelled'},
    );
  });

  it('F-0802 7.E1: a request already aborted reaches the host aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let seen: boolean | undefined;
    const {bridge} = setup((cliArguments, onLine, cancellation) => {
      seen = cancellation.aborted;
      return Promise.resolve({kind: 'ran', result: undefined, status: null});
    });
    await bridge.templateMetadata('x', controller.signal);
    deepStrictEqual(seen, true);
  });

  it('F-0601 AC-17 (c163-bridge-set-up): set-up runs for the container with its attach file read for secrets, the editor’s environment and the target’s own, and gives the merged configuration; without a file it reads nothing', async () => {
    const withFile = setup(
      ending(
        '{"outcome":"success","mergedConfiguration":{"remoteUser":"node"}}',
      ),
      {configText: '{"a": 1}'},
    );
    const without = setup(
      ending('{"outcome":"success","mergedConfiguration":{}}'),
    );
    const target = {
      containerId: 'c1',
      configFile: '/s/names/web.json',
      dockerPath: 'docker',
      logLevel: 'info' as const,
      environment: {DOCKER_CONTEXT: 'remote'},
    };
    const results = [
      await withFile.bridge.setUp(target, () => undefined, NEVER),
      await without.bridge.setUp(
        {
          containerId: target.containerId,
          dockerPath: target.dockerPath,
          logLevel: target.logLevel,
          environment: target.environment,
        },
        () => undefined,
        NEVER,
      ),
    ];
    deepStrictEqual(
      [
        results,
        withFile.calls[0]?.slice(0, 3),
        withFile.environments[0],
        without.calls[0]?.includes('--config'),
      ],
      [
        [
          {kind: 'setUp', mergedConfiguration: {remoteUser: 'node'}},
          {kind: 'setUp', mergedConfiguration: {}},
        ],
        ['set-up', '--container-id', 'c1'],
        {DOCKER_CONTEXT: 'remote'},
        false,
      ],
    );
  });

  it('F-0602 AC-11 (c163-bridge-attached-run): the attached run-user-commands runs with the stages asked, reads its result, and makes no override file', async () => {
    const {bridge, calls, written} = setup(
      ending('{"outcome":"success","result":"done"}'),
    );
    const result = await bridge.runAttachedUserCommands(
      {containerId: 'c1', dockerPath: 'docker', logLevel: 'info'},
      {skipNonBlocking: true},
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      [result, calls[0]?.slice(0, 3), calls[0]?.at(-1), written],
      [
        {kind: 'done'},
        ['run-user-commands', '--container-id', 'c1'],
        '--skip-non-blocking-commands',
        [],
      ],
    );
  });
});

describe('the obsolete Debian 8 build in the bridge (card #5768)', () => {
  const BUILD_FAILED =
    '{"outcome":"error","message":"Command failed: docker buildx build -f x","description":"An error occurred setting up the container."}';
  const FETCH =
    'W: Failed to fetch http://deb.debian.org/debian/dists/jessie-updates/InRelease';

  /** The failure `up` gave under `events`, as its kind and mark. */
  async function marked(
    events: Array<{type: string; text: string; channel?: string}>,
    result = BUILD_FAILED,
  ) {
    const {bridge} = setup(printing(events, result));
    const gave = await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    return [gave.kind, 'obsoleteDebian' in gave ? gave.obsoleteDebian : 'none'];
  }

  it('F-0412 AC-12, AC-24: a failed build whose events carry both texts, on one line, or in two events in either order, is marked', async () => {
    deepStrictEqual(
      [
        await marked([{type: 'text', text: `${FETCH}\n`}]),
        await marked([
          {type: 'text', text: 'Failed to fetch\n'},
          {
            type: 'text',
            text: 'http://deb.debian.org/debian/dists/jessie-updates/InRelease\n',
          },
        ]),
        await marked([
          {
            type: 'text',
            text: 'http://deb.debian.org/debian/dists/jessie-updates/InRelease\n',
          },
          {type: 'text', text: 'Failed to fetch\n'},
        ]),
      ],
      [
        ['buildFailed', true],
        ['buildFailed', true],
        ['buildFailed', true],
      ],
    );
  });

  it('F-0412 AC-25, 7.E5: the same text in a lifecycle command’s channel, and a failed build with no such text, mark nothing', async () => {
    deepStrictEqual(
      [
        await marked([{type: 'text', text: FETCH, channel: 'postCreate'}]),
        await marked([{type: 'text', text: 'Step 1/3 : FROM debian:8'}]),
      ],
      [
        ['buildFailed', 'none'],
        ['buildFailed', 'none'],
      ],
    );
  });
});

describe('the Compose file list of a configuration that names none (F-0413 6.4a, card #5999)', () => {
  /** The events of a run these rows do not read. */
  function ignore(): void {
    return undefined;
  }

  const COMPOSE_CONFIG = '{"dockerComposeFile": [], "service": "app"}';
  const ENV_TEXT = 'COMPOSE_FILE=a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n';

  /** The `COMPOSE_FILE` each CLI command of the bridge is run with, in the order up, read-configuration, merged read-configuration, run-user-commands. */
  async function listsOfEachCommand(
    options: Parameters<typeof setup>[1],
  ): Promise<Array<string | undefined>> {
    const {bridge, environments} = setup(ending(UP_LINE), options);
    await bridge.up(TARGET, UP_OPTIONS, ignore, NEVER);
    await bridge.readConfiguration(TARGET, undefined, ignore, NEVER);
    await bridge.readConfiguration(
      TARGET,
      undefined,
      ignore,
      NEVER,
      undefined,
      true,
    );
    await bridge.runUserCommands(TARGET, 'c1', ignore, NEVER);
    return environments.map(environment => environment?.COMPOSE_FILE);
  }

  it('F-0413 6.4a (c5999-bridge): up, read-configuration with and without the merged form, and run-user-commands each run with the re-joined list', async () => {
    deepStrictEqual(
      await listsOfEachCommand({
        configText: COMPOSE_CONFIG,
        envText: ENV_TEXT,
        composeDelimiter: ';',
      }),
      ['a.yml;b.yml', 'a.yml;b.yml', 'a.yml;b.yml', 'a.yml;b.yml'],
    );
  });

  it('F-0413 6.4a (c5999-bridge-none): a configuration that names a Compose file or none, one that is not Compose, one that cannot be read, a missing .env, and a bridge with no delimiter run with no list', async () => {
    const none = [undefined, undefined, undefined, undefined];
    deepStrictEqual(
      [
        await listsOfEachCommand({
          configText: '{"dockerComposeFile": "c.yml", "service": "app"}',
          envText: ENV_TEXT,
          composeDelimiter: ':',
        }),
        await listsOfEachCommand({
          configText: '{"image": "alpine"}',
          envText: ENV_TEXT,
          composeDelimiter: ':',
        }),
        await listsOfEachCommand({
          configText:
            '{"dockerComposeFile": [], "service": "app", "image": "alpine"}',
          envText: ENV_TEXT,
          composeDelimiter: ':',
        }),
        await listsOfEachCommand({
          configText: '[]',
          envText: ENV_TEXT,
          composeDelimiter: ':',
        }),
        await listsOfEachCommand({
          configText: COMPOSE_CONFIG,
          composeDelimiter: ':',
        }),
        await listsOfEachCommand({
          configText: COMPOSE_CONFIG,
          envText: ENV_TEXT,
        }),
      ],
      [none, none, none, none, none, none],
    );
  });

  it('F-0413 6.4a (c5999-bridge-order): the list is above the editor’s environment and below the run’s own variables', async () => {
    const {bridge, environments} = setup(ending(UP_LINE), {
      configText: COMPOSE_CONFIG,
      envText: ENV_TEXT,
      composeDelimiter: ':',
      environment: {COMPOSE_FILE: 'e1.yml,e2.yml'},
    });
    await bridge.up(TARGET, UP_OPTIONS, () => undefined, NEVER);
    await bridge.up(
      {...TARGET, environment: {COMPOSE_FILE: 'own.yml', OTHER: '1'}},
      UP_OPTIONS,
      () => undefined,
      NEVER,
    );
    deepStrictEqual(environments, [
      {COMPOSE_FILE: 'e1.yml:e2.yml'},
      {COMPOSE_FILE: 'own.yml', OTHER: '1'},
    ]);
  });

  it('F-0413 6.4a (c5999-bridge-path): the .env is read at the path the CLI platform’s delimiter names, with backslashes for `;` and slashes for `:`, whatever machine the extension runs on', async () => {
    const reads: string[][] = [];
    for (const [delimiter, workspaceFolder] of [
      [';', 'C:\\proj'],
      [':', '/home/dev/proj'],
    ] as const) {
      const {bridge, reads: read} = setup(ending(UP_LINE), {
        configText: COMPOSE_CONFIG,
        envText: ENV_TEXT,
        composeDelimiter: delimiter,
      });
      await bridge.up({...TARGET, workspaceFolder}, UP_OPTIONS, ignore, NEVER);
      reads.push(read);
    }
    deepStrictEqual(reads, [
      [TARGET.configFile, 'C:\\proj\\.env'],
      [TARGET.configFile, '/home/dev/proj/.env'],
    ]);
  });
});
