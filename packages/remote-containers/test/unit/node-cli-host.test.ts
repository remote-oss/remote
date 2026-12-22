import {deepStrictEqual} from 'node:assert';
import {mock} from 'node:test';
import type {
  CliLine,
  CliRun,
  StdinPresentation,
  TerminalSize,
} from '../../src/cli/cli-host.ts';
import {nodeCliHost} from '../../src/cli/node-cli-host.ts';
import {type Fake, fakeSystem, markerLine} from './cli-system.fixture.ts';

const PATHS = {
  node: '/usr/bin/node',
  entry: '/ext/dist/devcontainers-cli/devcontainer.js',
  preload: '/ext/dist/cli-preload.js',
  editorModules: ['/app/node_modules.asar'],
};

function warningLine(text: string): CliLine {
  return {
    stream: 'stderr',
    line: JSON.stringify({type: 'text', level: 4, text}),
  };
}

describe('the CLI host over a spawned node (card containers-04)', () => {
  it('C3: the program is node with the preload, the entry and the arguments, without a shell, as a group leader', async () => {
    const fake = fakeSystem();
    const running = nodeCliHost(PATHS, {HOME: '/home/u'}, fake.ports).run(
      ['up', '--workspace-folder', '/work/a b/"q"'],
      () => undefined,
      new AbortController().signal,
    );
    fake.exit(0);
    await running;
    deepStrictEqual(fake.spawns, [
      {
        program: '/usr/bin/node',
        programArguments: [
          '--require',
          '/ext/dist/cli-preload.js',
          '/ext/dist/devcontainers-cli/devcontainer.js',
          'up',
          '--workspace-folder',
          '/work/a b/"q"',
        ],
        options: {
          shell: false,
          detached: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            BUILDKIT_PROGRESS: 'plain',
            HOME: '/home/u',
            ELECTRON_RUN_AS_NODE: '1',
            REMOTE_OSS_EDITOR_MODULES: '["/app/node_modules.asar"]',
          },
        },
      },
    ]);
  });

  it('C3: every line of both streams is told in order, and the first line of stdout is the result', async () => {
    const fake = fakeSystem();
    const lines: CliLine[] = [];
    const running = nodeCliHost(PATHS, {}, fake.ports).run(
      [],
      line => lines.push(line),
      new AbortController().signal,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.stderr.write('warn\n');
    await new Promise(resolve => setImmediate(resolve));
    fake.stdout.write('{"outcome":"success"}\nsecond\npart');
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    deepStrictEqual(
      [await running, lines],
      [
        {kind: 'ran', result: '{"outcome":"success"}', status: 0},
        [
          {stream: 'stderr', line: 'warn'},
          {stream: 'stdout', line: '{"outcome":"success"}'},
          {stream: 'stdout', line: 'second'},
          {stream: 'stdout', line: 'part'},
        ],
      ],
    );
  });

  it('ADR-0010: stdout lines after the result that look like a result are not the result', async () => {
    const fake = fakeSystem();
    const running = nodeCliHost(PATHS, {}, fake.ports).run(
      [],
      () => undefined,
      new AbortController().signal,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.stdout.write(
      '{"outcome":"success"}\nnpm WARN {"outcome":"error"}\n  {"outcome":"error"}\n',
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    deepStrictEqual(await running, {
      kind: 'ran',
      result: '{"outcome":"success"}',
      status: 0,
    });
  });

  it('C3: a run with no stdout has no result, and the status is the process’s', async () => {
    const fake = fakeSystem();
    const running = bareRun(fake);
    fake.exit(1);
    deepStrictEqual(await running, {kind: 'ran', result: undefined, status: 1});
  });

  /** A run aborted while it runs; the CLI ends before the 5 s, or only after them. */
  async function aborted(endsFirst: boolean) {
    mock.timers.enable({apis: ['setTimeout']});
    try {
      const fake = fakeSystem();
      const controller = new AbortController();
      const running = nodeCliHost(PATHS, {}, fake.ports).run(
        [],
        () => undefined,
        controller.signal,
      );
      await Promise.resolve();
      await Promise.resolve();
      controller.abort();
      const afterAbort = [...fake.signals];
      if (endsFirst) {
        fake.exit(143);
        await running;
        await Promise.resolve();
      }
      mock.timers.tick(5000);
      if (!endsFirst) {
        fake.exit(143);
      }
      return {afterAbort, signals: fake.signals, outcome: await running};
    } finally {
      mock.timers.reset();
    }
  }

  it('C3: an abort sends SIGTERM to the group, then SIGKILL after 5 s, and the run ends with status null', async () => {
    const {afterAbort, signals, outcome} = await aborted(false);
    deepStrictEqual(
      [afterAbort, signals, outcome],
      [
        [[4242, 'SIGTERM']],
        [
          [4242, 'SIGTERM'],
          [4242, 'SIGKILL'],
        ],
        {kind: 'ran', result: undefined, status: null},
      ],
    );
  });

  it('C3: a CLI that ends before the 5 s is not killed', async () => {
    deepStrictEqual((await aborted(true)).signals, [[4242, 'SIGTERM']]);
  });

  it('C3: an abort before the run signals at once, and a group that is gone is ignored', async () => {
    const fake = fakeSystem({gone: true});
    const controller = new AbortController();
    controller.abort();
    const running = nodeCliHost(PATHS, {}, fake.ports).run(
      [],
      () => undefined,
      controller.signal,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(null);
    deepStrictEqual(
      [await running, fake.signals[0]],
      [{kind: 'ran', result: undefined, status: null}, [4242, 'SIGTERM']],
    );
  });

  it('C3: a program that cannot start is spawnFailed with the system’s message', async () => {
    const fake = fakeSystem({failure: 'spawn ENOENT'});
    deepStrictEqual(
      await nodeCliHost(PATHS, {}, fake.ports).run(
        [],
        () => undefined,
        new AbortController().signal,
      ),
      {kind: 'spawnFailed', message: 'spawn ENOENT'},
    );
  });

  /** A run over `fake` without an onStdin. */
  function bareRun(fake: Fake): Promise<CliRun> {
    return nodeCliHost(PATHS, {}, fake.ports).run(
      [],
      () => undefined,
      new AbortController().signal,
    );
  }

  /**
   * A run over `fake` that captures the stdin writer the host offers and the presentation it hands with it, and the
   * CLI lines it tells; `stderr` is written first, which the preload's marker line usually begins.
   */
  function capturingRun(
    fake: Fake,
    stderr: string,
  ): {
    running: Promise<CliRun>;
    writer: () => ((data: string) => void) | undefined;
    presentations: StdinPresentation[];
    lines: CliLine[];
    resizers: Array<((size: TerminalSize) => void) | undefined>;
  } {
    let writer: ((data: string) => void) | undefined;
    const presentations: StdinPresentation[] = [];
    const lines: CliLine[] = [];
    const resizers: Array<((size: TerminalSize) => void) | undefined> = [];
    const running = nodeCliHost(PATHS, {}, fake.ports).run(
      [],
      line => lines.push(line),
      new AbortController().signal,
      (write, presentation, resize) => {
        writer = write;
        presentations.push(presentation);
        resizers.push(resize);
      },
    );
    fake.stderr.write(stderr);
    return {running, writer: () => writer, presentations, lines, resizers};
  }

  it('F-0415 7.E6: onStdin gets a writer that delivers to the stdin of the CLI, an Enter as LF', async () => {
    const fake = fakeSystem();
    const {running, writer} = capturingRun(fake, markerLine(false));
    await new Promise(resolve => setImmediate(resolve));
    writer()?.('yes\r\n');
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    deepStrictEqual(
      [await running, fake.stdinWrote],
      [{kind: 'ran', result: undefined, status: 0}, ['yes\n\n']],
    );
  });

  it('F-0415 7.E6: a run without onStdin never touches the stdin of the CLI', async () => {
    const fake = fakeSystem();
    const running = bareRun(fake);
    fake.exit(0);
    deepStrictEqual(
      [await running, fake.stdinWrote],
      [{kind: 'ran', result: undefined, status: 0}, []],
    );
  });

  it('F-0415 7.E6: a write after the CLI has ended is dropped, without an error', async () => {
    const fake = fakeSystem();
    const {running, writer} = capturingRun(fake, markerLine(false));
    await new Promise(resolve => setImmediate(resolve));
    fake.stdin.destroy();
    fake.exit(0);
    writer()?.('late\r\n');
    deepStrictEqual(await running, {kind: 'ran', result: undefined, status: 0});
  });

  it('coverage-117: a stdin that throws on write is no longer delivered, and the run goes on', async () => {
    const fake = fakeSystem();
    const {running, writer} = capturingRun(fake, markerLine(false));
    await new Promise(resolve => setImmediate(resolve));
    fake.stdin.write = () => {
      throw new Error('the pipe closed');
    };
    writer()?.('yes\r\n');
    fake.exit(0);
    deepStrictEqual(
      [await running, fake.stdinWrote],
      [{kind: 'ran', result: undefined, status: 0}, []],
    );
  });

  it('ADR-0011: the marker line sets echoed, and is not told as a CLI line', async () => {
    const fake = fakeSystem();
    const {running, presentations, lines} = capturingRun(
      fake,
      markerLine(true),
    );
    fake.stderr.write('{"type":"text","level":2,"text":"hi"}\n');
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(
      [presentations, lines],
      [
        ['echoed'],
        [{stream: 'stderr', line: '{"type":"text","level":2,"text":"hi"}'}],
      ],
    );
  });

  it('ADR-0011: a marker that says not loaded gives plain', async () => {
    const fake = fakeSystem();
    const {running, presentations} = capturingRun(fake, markerLine(false));
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(presentations, ['plain']);
  });

  it('F-0415 AC-31 (c31): a ptyHangup marker line is told as one warning line for the Dev Containers log, and not as the marker itself', async () => {
    const fake = fakeSystem();
    const {running, presentations, lines} = capturingRun(
      fake,
      `${JSON.stringify({marker: 'remote-oss-cli-preload', ptyHangup: {command: 'touch x'}})}\n`,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(
      [presentations, lines],
      [
        ['plain'],
        [
          warningLine(
            'the terminal reported a hangup (SIGHUP) for touch x after it ran; it is read as success',
          ),
        ],
      ],
    );
  });

  it('ADR-0011 amendment 5: a nodePty marker with failures is told as one warning line for the Dev Containers log, and the run is plain', async () => {
    const fake = fakeSystem();
    const {running, presentations, lines} = capturingRun(
      fake,
      `${JSON.stringify({marker: 'remote-oss-cli-preload', nodePty: {loaded: false, from: 'none', failures: ['/a/node-pty: missing', '/b/node-pty: wrong ABI']}})}\n`,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(
      [presentations, lines],
      [
        ['plain'],
        [
          warningLine(
            'node-pty could not be loaded, so lifecycle commands read a pipe and not a terminal: /a/node-pty: missing; /b/node-pty: wrong ABI',
          ),
        ],
      ],
    );
  });

  it('ADR-0011 amendment 5: a nodePty marker with no failures, or failures that are not a list, tells no warning', async () => {
    const fake = fakeSystem();
    const {running, lines} = capturingRun(
      fake,
      `${[
        {loaded: false, from: 'none', failures: []},
        {loaded: false, from: 'none', failures: 'none'},
      ]
        .map(nodePty =>
          JSON.stringify({marker: 'remote-oss-cli-preload', nodePty}),
        )
        .join('\n')}\n`,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(lines, []);
  });

  it('ADR-0011 amendment 4: an echoed run with a size channel gets its environment and a resize that reaches the CLI process, and the channel closes when the run ends', async () => {
    const fake = fakeSystem({sizeChannel: true});
    const {running, resizers} = capturingRun(fake, markerLine(true));
    await new Promise(resolve => setImmediate(resolve));
    resizers[0]?.({rows: 30, columns: 100});
    const closedWhileRunning = fake.sizeChannelsClosed;
    fake.exit(0);
    await running;
    deepStrictEqual(
      [
        (fake.spawns[0]?.options as {env: Record<string, string>}).env
          .REMOTE_OSS_TERMINAL_SIZE,
        fake.resizes,
        closedWhileRunning,
        fake.sizeChannelsClosed,
      ],
      ['/tmp/size.json', [[4242, {rows: 30, columns: 100}]], 0, 1],
    );
  });

  it('ADR-0011 amendment 4: a plain run, a run without a size channel, and a run with no process id get no resize', async () => {
    const offered = [];
    for (const [options, loaded] of [
      [{sizeChannel: true}, false],
      [{}, true],
      [{sizeChannel: true, processId: undefined}, true],
    ] as const) {
      const fake = fakeSystem(options);
      const {running, resizers} = capturingRun(fake, markerLine(loaded));
      await new Promise(resolve => setImmediate(resolve));
      fake.exit(0);
      await running;
      offered.push(resizers);
    }
    deepStrictEqual(offered, [[undefined], [undefined], [undefined]]);
  });

  it('ADR-0011 amendment 4: a run that fails to start closes its size channel', async () => {
    const fake = fakeSystem({sizeChannel: true, failure: 'ENOENT'});
    await bareRun(fake);
    deepStrictEqual(fake.sizeChannelsClosed, 1);
  });

  it('F-0415 AC-31 (c31): a ptyHangup marker does not set the presentation: the nodePty marker after it still does', async () => {
    const fake = fakeSystem();
    const {running, presentations} = capturingRun(
      fake,
      `${JSON.stringify({marker: 'remote-oss-cli-preload', ptyHangup: {command: 'touch x'}})}\n${markerLine(true)}`,
    );
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(presentations, ['echoed']);
  });

  it('F-0415 AC-31 (c31): a marker with neither nodePty nor a ptyHangup that has a command is a CLI line, and sets no presentation', async () => {
    const lines = [
      '{"marker":"remote-oss-cli-preload"}',
      '{"marker":"remote-oss-cli-preload","ptyHangup":null}',
      '{"marker":"remote-oss-cli-preload","ptyHangup":{}}',
      '{"marker":"remote-oss-cli-preload","ptyHangup":{"command":3}}',
    ];
    const {presentations, lines: told} = await markerlessRun(
      fakeSystem(),
      `${lines.join('\n')}\n`,
    );
    deepStrictEqual(
      [presentations, told.map(entry => entry.line)],
      [['plain'], lines],
    );
  });

  /** A run over `fake` whose stderr is `text` and no marker; the host offers no writer until the run has ended. */
  async function markerlessRun(
    fake: Fake,
    text: string,
  ): Promise<{presentations: StdinPresentation[]; lines: CliLine[]}> {
    const {running, presentations, lines} = capturingRun(fake, text);
    await new Promise(resolve => setImmediate(resolve));
    const before = [...presentations];
    fake.exit(0);
    await running;
    deepStrictEqual(before, []);
    return {presentations, lines};
  }

  it('ADR-0011: no marker gives plain at the end of the run, once', async () => {
    const {presentations} = await markerlessRun(fakeSystem(), '');
    deepStrictEqual(presentations, ['plain']);
  });

  it('ADR-0011: a line that mentions the marker inside other text is a CLI line, not the marker', async () => {
    const mentions = '{"type":"text","text":"remote-oss-cli-preload"}';
    const prefixed = `prefix ${markerLine(true).trim()}`;
    const {presentations, lines} = await markerlessRun(
      fakeSystem(),
      `${mentions}\n${prefixed}\n`,
    );
    deepStrictEqual(
      [presentations, lines.map(line => line.line)],
      [['plain'], [mentions, prefixed]],
    );
  });

  it('ADR-0011: a JSON line that is not an object, or names another marker, is a CLI line', async () => {
    const other = '{"marker":"another","nodePty":{"loaded":true}}';
    const {presentations, lines} = await markerlessRun(
      fakeSystem(),
      `42\nnull\n${other}\n`,
    );
    deepStrictEqual(
      [presentations, lines.map(line => line.line)],
      [['plain'], ['42', 'null', other]],
    );
  });

  it('ADR-0011: a marker whose nodePty is not an object, or holds no loaded, gives plain', async () => {
    const results = [];
    for (const text of [
      '{"marker":"remote-oss-cli-preload","nodePty":null}',
      '{"marker":"remote-oss-cli-preload","nodePty":{}}',
    ]) {
      const fake = fakeSystem();
      const presentations: StdinPresentation[] = [];
      const running = nodeCliHost(PATHS, {}, fake.ports).run(
        [],
        () => undefined,
        new AbortController().signal,
        (write, presentation) => {
          presentations.push(presentation);
        },
      );
      fake.stderr.write(`${text}\n`);
      await new Promise(resolve => setImmediate(resolve));
      results.push([...presentations]);
      fake.exit(0);
      await running;
    }
    deepStrictEqual(results, [['plain'], ['plain']]);
  });

  it("ADR-0011: an echoed run's CR reaches the CLI's stdin as typed", async () => {
    const fake = fakeSystem();
    const {running, writer} = capturingRun(fake, markerLine(true));
    await new Promise(resolve => setImmediate(resolve));
    writer()?.('yes\r');
    await new Promise(resolve => setImmediate(resolve));
    fake.exit(0);
    await running;
    deepStrictEqual(fake.stdinWrote, ['yes\r']);
  });

  it("ADR-0011: the spawn's environment carries REMOTE_OSS_EDITOR_MODULES from the paths, as a JSON list", async () => {
    const fake = fakeSystem();
    const running = bareRun(fake);
    fake.exit(0);
    await running;
    deepStrictEqual(
      (fake.spawns[0]?.options as {env: Record<string, string>}).env
        .REMOTE_OSS_EDITOR_MODULES,
      JSON.stringify(PATHS.editorModules),
    );
  });

  it("card #4814: the spawn's environment carries REMOTE_OSS_COMPILE_CACHE when the paths name a cache folder, and no other variable of the cache", async () => {
    const fake = fakeSystem();
    const running = nodeCliHost(
      {...PATHS, compileCache: '/storage/cli-compile-cache'},
      {},
      fake.ports,
    ).run([], () => undefined, new AbortController().signal);
    fake.exit(0);
    await running;
    const env = (fake.spawns[0]?.options as {env: Record<string, string>}).env;
    deepStrictEqual(
      [
        env.REMOTE_OSS_COMPILE_CACHE,
        Object.keys(env).filter(name => name.startsWith('NODE_')),
      ],
      ['/storage/cli-compile-cache', []],
    );
  });

  it("card #4814: without a cache folder the spawn's environment has no cache variable", async () => {
    const fake = fakeSystem();
    const running = bareRun(fake);
    fake.exit(0);
    await running;
    deepStrictEqual(
      'REMOTE_OSS_COMPILE_CACHE' in
        (fake.spawns[0]?.options as {env: Record<string, string>}).env,
      false,
    );
  });

  /** The BUILDKIT_PROGRESS of the environment a run spawns the CLI with, given the editor's own environment. */
  async function spawnedProgress(
    editorEnvironment: Record<string, string>,
  ): Promise<string | undefined> {
    const fake = fakeSystem();
    const running = nodeCliHost(PATHS, editorEnvironment, fake.ports).run(
      [],
      () => undefined,
      new AbortController().signal,
    );
    fake.exit(0);
    await running;
    return (fake.spawns[0]?.options as {env: Record<string, string>}).env
      .BUILDKIT_PROGRESS;
  }

  it('F-0413 BR-4: a run’s own environment is added to the editor’s for its process, and wins over it', async () => {
    const fake = fakeSystem();
    const running = nodeCliHost(
      PATHS,
      {COMPOSE_PROJECT_NAME: 'editor', KEPT: 'yes'},
      fake.ports,
    ).run([], () => undefined, new AbortController().signal, undefined, {
      COMPOSE_PROJECT_NAME: 'proj',
    });
    fake.exit(0);
    await running;
    const {env} = fake.spawns[0]?.options as {env: Record<string, string>};
    deepStrictEqual([env.COMPOSE_PROJECT_NAME, env.KEPT], ['proj', 'yes']);
  });

  it('F-0412 AC-11: the spawn asks BuildKit for plain progress, so the log holds one line per step', async () => {
    deepStrictEqual(await spawnedProgress({}), 'plain');
  });

  it('F-0412 AC-11: a BUILDKIT_PROGRESS of the editor’s own environment wins over the plain one', async () => {
    deepStrictEqual(await spawnedProgress({BUILDKIT_PROGRESS: 'tty'}), 'tty');
  });
});
