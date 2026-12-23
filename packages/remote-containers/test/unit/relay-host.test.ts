import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  ECHO_VARIABLE,
  harnessRelayKindsOf,
} from '../../src/relays/echo-relay.ts';
import {
  encodeFrame,
  FrameReader,
  type Frame,
} from '../../src/relays/relay-frames.ts';
import {
  type RelayHostStart,
  type RelayKind,
  startRelayHost,
} from '../../src/relays/relay-host.ts';
import {RELAY_HOST_SCRIPT} from '../../src/relays/relay-host-script.ts';
import {fakeEngine, type FakeProcess, type SpawnPlan} from './fake-engine.ts';

const TEXT = new TextEncoder();

/** The folder the relay host names once its sockets listen. */
const FOLDER = '/tmp/remote-oss-AbC123';

/** The harness's environment that turns the echo relay on. */
const ECHO_ON = {
  REMOTE_OSS_ACCEPTANCE: '1',
  REMOTE_OSS_ACCEPTANCE_RELAY_ECHO: '1',
};

/** The bytes of one frame from the container. */
function frameOf(
  type: Frame['type'],
  stream: number,
  payload = '',
): Uint8Array {
  return encodeFrame({type, stream, payload: TEXT.encode(payload)});
}

/** Lets the start's promise callbacks run. */
function settle(): Promise<void> {
  return new Promise(resolve => {
    setImmediate(resolve);
  });
}

/** A start over a fake engine: what it gave, what it logged, its process, and its timers. */
async function started(
  options: {
    kinds?: readonly RelayKind[];
    plan?: SpawnPlan;
    cancellation?: AbortSignal;
  } = {},
): Promise<{
  start: RelayHostStart;
  lines: string[];
  process: FakeProcess | undefined;
  engine: ReturnType<typeof fakeEngine>;
  timers: number[];
}> {
  const sink = new MemorySink();
  const timers: number[] = [];
  const engine = fakeEngine(
    options.plan ??
      (process => {
        process.print(frameOf('ready', 0, FOLDER));
      }),
  );
  const start = await startRelayHost(
    {
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      setTimer: milliseconds => {
        timers.push(milliseconds);
        return () => undefined;
      },
    },
    {
      engine,
      containerId: 'c1',
      remoteUser: 'node',
      nodePath: '/srv/node',
      kinds: options.kinds ?? harnessRelayKindsOf(ECHO_ON),
      cancellation: options.cancellation ?? new AbortController().signal,
    },
  );
  await settle();
  return {
    start,
    lines: sink.lines.map(line => line.message),
    process: engine.processes[0],
    engine,
    timers,
  };
}

/** The frames written to the relay host's standard input. */
function framesSent(process: FakeProcess | undefined): string[] {
  return new FrameReader()
    .push(new Uint8Array(process?.stdin() ?? []))
    .frames.map(frame =>
      `${frame.type} ${String(frame.stream)} ${new TextDecoder().decode(frame.payload)}`.trim(),
    );
}

describe('a connection’s relay host (card containers-179, part 2)', () => {
  it('with no kind set up nothing is run, and there are no variables', async () => {
    const scene = await started({kinds: []});
    if (scene.start.kind === 'started') {
      scene.start.host.dispose();
    }
    deepStrictEqual(
      [
        scene.start.kind === 'started' && scene.start.host.variables,
        scene.engine.processes.length,
      ],
      [{}, 0],
    );
  });

  it('a docker exec that can’t be spawned fails the start with the system’s message', async () => {
    const scene = await started({plan: {failure: 'no docker'}});
    deepStrictEqual(scene.start, {kind: 'failed', detail: 'no docker'});
  });

  it('it runs as the remote user on the server’s node, and once it is ready its variables name the sockets in the folder it made', async () => {
    const scene = await started();
    const socket = `${FOLDER}/echo.sock`;
    deepStrictEqual(
      [
        scene.process?.argv,
        scene.start.kind === 'started' && scene.start.host.variables,
        scene.lines,
        scene.timers,
      ],
      [
        [
          'exec',
          '-i',
          '--user',
          'node',
          'c1',
          '/srv/node',
          '-e',
          RELAY_HOST_SCRIPT,
          'relay-host',
          'echo',
        ],
        {[ECHO_VARIABLE]: socket},
        [`the relay host listens for echo at ${socket}`],
        [10_000],
      ],
    );
  });

  it('its lease ends with the connection: the end of its input, and the process killed', async () => {
    const scene = await started();
    if (scene.start.kind === 'started') {
      scene.start.host.dispose();
    }
    await scene.process?.stdinEnded;
    deepStrictEqual(scene.process?.killed, true);
  });

  it('a stream of the echo kind comes back through the frames, the input paused until its host end connected', async () => {
    let handle: FakeProcess | undefined;
    const scene = await started({
      plan: process => {
        handle = process;
        process.print(frameOf('ready', 0, FOLDER));
      },
    });
    const both = new Uint8Array([
      ...frameOf('open', 1, 'echo'),
      ...frameOf('data', 1, 'ping'),
    ]);
    handle?.print(both);
    await settle();
    await settle();
    deepStrictEqual(
      [scene.start.kind, framesSent(scene.process)],
      ['started', ['data 1 ping']],
    );
  });

  it('broken framing after it is ready ends its process', async () => {
    let handle: FakeProcess | undefined;
    await started({
      plan: process => {
        handle = process;
        process.print(frameOf('ready', 0, FOLDER));
      },
    });
    handle?.print(new Uint8Array([9, 0, 0, 0, 1, 0, 0, 0, 0]));
    await settle();
    deepStrictEqual(handle?.killed, true);
  });

  it('a relay host that ends before it is ready fails the start, and its end is logged with its status or signal', async () => {
    const exited = await started({
      plan: process => {
        process.exit(1);
      },
    });
    const signalled = await started({
      plan: process => {
        process.exit(undefined);
      },
    });
    deepStrictEqual(
      [exited.start.kind, exited.lines, signalled.lines],
      [
        'failed',
        ["the relay host's process ended (1)"],
        ["the relay host's process ended (signal)"],
      ],
    );
  });

  it('a ready frame that names a folder other than the one the relay host makes fails the start and ends the process', async () => {
    const results = [];
    for (const folder of ['/tmp/../etc', '/tmp/remote-oss-a/b', '/etc']) {
      const attempt = await started({
        plan: process => {
          process.print(frameOf('ready', 0, folder));
        },
      });
      results.push([attempt.start.kind, attempt.process?.killed]);
    }
    deepStrictEqual(results, [
      ['failed', true],
      ['failed', true],
      ['failed', true],
    ]);
  });

  it('no ready within the bound fails the start and ends the process', async () => {
    const sink = new MemorySink();
    const engine = fakeEngine(() => undefined);
    const callbacks: Array<() => void> = [];
    const starting = startRelayHost(
      {
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
        setTimer: (milliseconds, callback) => {
          callbacks.push(callback);
          return () => undefined;
        },
      },
      {
        engine,
        containerId: 'c1',
        remoteUser: 'node',
        nodePath: '/srv/node',
        kinds: harnessRelayKindsOf(ECHO_ON),
        cancellation: new AbortController().signal,
      },
    );
    await settle();
    await settle();
    for (const callback of callbacks) {
      callback();
    }
    deepStrictEqual(
      [await starting, engine.processes[0]?.killed],
      [
        {
          kind: 'failed',
          detail: 'its sockets were not listening within the bound',
        },
        true,
      ],
    );
  });

  it('a connect cancelled before or while it waits for ready fails the start and ends the process', async () => {
    const early = new AbortController();
    const before = await started({
      plan: () => {
        early.abort();
      },
      cancellation: early.signal,
    });
    const late = new AbortController();
    const engine = fakeEngine(() => undefined);
    const starting = startRelayHost(
      {
        logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
        setTimer: () => () => undefined,
      },
      {
        engine,
        containerId: 'c1',
        remoteUser: 'node',
        nodePath: '/srv/node',
        kinds: harnessRelayKindsOf(ECHO_ON),
        cancellation: late.signal,
      },
    );
    await settle();
    await settle();
    late.abort();
    const during = await starting;
    deepStrictEqual(
      [
        before.start.kind,
        before.process?.killed,
        during.kind,
        engine.processes[0]?.killed,
      ],
      ['failed', true, 'failed', true],
    );
  });
});

describe('the harness’s echo relay (card containers-179, part 2)', () => {
  it('is set up only while the acceptance switch and its own variable are both exactly 1', () => {
    deepStrictEqual(
      [
        harnessRelayKindsOf(ECHO_ON).map(relay => relay.kind),
        harnessRelayKindsOf({REMOTE_OSS_ACCEPTANCE_RELAY_ECHO: '1'}),
        harnessRelayKindsOf({REMOTE_OSS_ACCEPTANCE: '1'}),
        harnessRelayKindsOf({...ECHO_ON, REMOTE_OSS_ACCEPTANCE: 'true'}),
      ],
      [['echo'], [], [], []],
    );
  });

  it('its host end writes back what it reads, and nothing once it has ended', async () => {
    const [echo] = harnessRelayKindsOf(ECHO_ON);
    const end = await echo?.connect(new AbortController().signal);
    const heard: string[] = [];
    end?.onData(bytes => heard.push(new TextDecoder().decode(bytes)));
    end?.onDrain(() => undefined);
    end?.onClose(() => undefined);
    const accepted = end?.write(TEXT.encode('one'));
    end?.end();
    end?.write(TEXT.encode('two'));
    deepStrictEqual([heard, accepted], [['one'], true]);
  });
});

describe('the sockets of a kind’s own and the sockets a session lists (F-1008, card containers-184)', () => {
  /** A kind that connects nothing, with a socket of its own at `<prefix><N>`; `listed` puts it in the session's list. */
  function owning(kind: string, prefix: string, listed = false): RelayKind {
    return {
      kind,
      listed,
      ownPath: prefix,
      variables: path => ({[`${kind.toUpperCase()}_SOCK`]: path}),
      connect: () => Promise.reject(new Error('unused')),
    };
  }

  /** A kind with no socket of its own: the session reaches its socket in the folder. */
  function folded(kind: string): RelayKind {
    return {
      kind,
      variables: path => ({[`${kind.toUpperCase()}_SOCK`]: path}),
      connect: () => Promise.reject(new Error('unused')),
    };
  }

  /** The start of `kinds` whose relay host says ready with `payload`: its arguments, variables and log. */
  async function readied(kinds: readonly RelayKind[], payload: string) {
    const scene = await started({
      kinds,
      plan: process => {
        process.print(frameOf('ready', 0, payload));
      },
    });
    return {
      arguments: scene.process?.argv.slice(-kinds.length),
      variables: scene.start.kind === 'started' && scene.start.host.variables,
      bound: scene.start.kind === 'started' && scene.start.host.kinds,
      listening: scene.lines.filter(line =>
        line.includes('relay host listens'),
      ),
      unbound: scene.lines.filter(line => line.includes('could not be bound')),
    };
  }

  it('F-1008 AC-1, AC-27: a kind of its own is asked for at its prefix, reached at the socket the relay host names, and a listed one is in REMOTE_CONTAINERS_SOCKETS', async () => {
    deepStrictEqual(
      await readied(
        [owning('x11', '/tmp/.X11-unix/X', true), folded('plain')],
        `${FOLDER}\nx11=/tmp/.X11-unix/X3`,
      ),
      {
        arguments: ['x11@/tmp/.X11-unix/X', 'plain'],
        variables: {
          PLAIN_SOCK: `${FOLDER}/plain.sock`,
          X11_SOCK: '/tmp/.X11-unix/X3',
          REMOTE_CONTAINERS_SOCKETS: '["/tmp/.X11-unix/X3"]',
        },
        bound: ['x11', 'plain'],
        listening: [
          `the relay host listens for x11 at /tmp/.X11-unix/X3, plain at ${FOLDER}/plain.sock`,
        ],
        unbound: [],
      },
    );
  });

  it('F-1008 AC-4, AC-9, AC-21: a kind the relay host could not bind is left out, logged, and does not take the others with it', async () => {
    deepStrictEqual(
      await readied(
        [owning('x11', '/tmp/.X11-unix/X', true), folded('plain')],
        FOLDER,
      ),
      {
        arguments: ['x11@/tmp/.X11-unix/X', 'plain'],
        variables: {PLAIN_SOCK: `${FOLDER}/plain.sock`},
        bound: ['plain'],
        listening: [`the relay host listens for plain at ${FOLDER}/plain.sock`],
        unbound: ['the x11 socket could not be bound at /tmp/.X11-unix/X'],
      },
    );
  });

  /** A kind that connects nothing, with its socket at exactly `path`. */
  function exacting(kind: string, path: string): RelayKind {
    return {
      kind,
      exactPath: path,
      variables: () => ({}),
      connect: () => Promise.reject(new Error('unused')),
    };
  }

  it('F-1004 BR-12: a kind at an exact path is asked for as <kind>=<path>, is reached at that path when the relay host names it, and sets no variable', async () => {
    deepStrictEqual(
      await readied(
        [exacting('gpg', '/home/node/.gnupg/S.gpg-agent'), folded('plain')],
        `${FOLDER}\ngpg=/home/node/.gnupg/S.gpg-agent`,
      ),
      {
        arguments: ['gpg=/home/node/.gnupg/S.gpg-agent', 'plain'],
        variables: {PLAIN_SOCK: `${FOLDER}/plain.sock`},
        bound: ['gpg', 'plain'],
        listening: [
          `the relay host listens for gpg at /home/node/.gnupg/S.gpg-agent, plain at ${FOLDER}/plain.sock`,
        ],
        unbound: [],
      },
    );
  });

  it('F-1004 AC-25: a kind at an exact path that the relay host did not bind, or names at another path, is left out and logged with its path', async () => {
    const results = [];
    for (const payload of [FOLDER, `${FOLDER}\ngpg=/home/node/.gnupg/other`]) {
      const seen = await readied(
        [exacting('gpg', '/home/node/.gnupg/S.gpg-agent'), folded('plain')],
        payload,
      );
      results.push([seen.bound, seen.unbound]);
    }
    deepStrictEqual(
      results,
      [0, 1].map(() => [
        ['plain'],
        ['the gpg socket could not be bound at /home/node/.gnupg/S.gpg-agent'],
      ]),
    );
  });

  it('F-1008 AC-4, AC-21: a socket the relay host names outside the kind’s prefix, or with no plain number after it, is not reached', async () => {
    const answers = [
      'x11=/tmp/X3',
      'x11=/tmp/.X11-uniy/X3',
      'x11=/tmp/.X11-unix/X',
      'x11=/tmp/.X11-unix/X1a',
      'x11=/tmp/.X11-unix/X12345',
      'x11=/tmp/.X11-unix/X1/../../etc',
      'x11',
      'other=/tmp/.X11-unix/X1',
    ];
    const results = [];
    for (const answer of answers) {
      results.push(
        (
          await readied(
            [owning('x11', '/tmp/.X11-unix/X', true)],
            `${FOLDER}\n${answer}`,
          )
        ).variables,
      );
    }
    deepStrictEqual(
      results,
      answers.map(() => ({})),
    );
  });
});
