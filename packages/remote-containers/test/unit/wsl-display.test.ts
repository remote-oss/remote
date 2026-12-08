import {deepStrictEqual, rejects} from 'node:assert';
import {createWslRunner} from 'lib-wsl';
import {
  type FakeRun,
  fakeWsl,
  utf16Output,
  utf8Output,
} from 'lib-wsl/testing/fake-wsl';
import {clientDisplayOf} from '../../src/relays/client-display.ts';
import {
  bridgeCommandOf,
  connectThroughWsl,
  type WslDisplay,
  wslDisplayOf,
} from '../../src/relays/wsl-display.ts';

const NEVER = new AbortController().signal;
const LIST = [
  '  NAME            STATE           VERSION',
  '* Ubuntu-24.04    Running         2',
].join('\r\n');
const LISTS: FakeRun = {kind: 'exits', stdout: utf16Output(LIST), status: 0};
const UNIX = {kind: 'unix', path: '/tmp/.X11-unix/X0'} as const;
const REMOTE_TCP = {kind: 'tcp', host: 'build', port: 6001} as const;

/** What the probe prints in a distro whose display is `display` and which has the programs `programs`. */
function probed(display: string, programs: string[]): FakeRun {
  return {
    kind: 'exits',
    stdout: utf8Output(
      `${[`DISPLAY=${display}`, ...programs.map(each => `HAS=${each}`)].join('\n')}\n`,
    ),
    status: 0,
  };
}

/** A `wsl.exe` that lists one default distro and answers the probe with `probe`. */
function wslWith(probe: FakeRun, bridge: FakeRun = {kind: 'exits', status: 1}) {
  return fakeWsl(specification => {
    const line = specification.programArguments.join(' ');
    if (line.includes('--list')) {
      return LISTS;
    }
    return line.includes('DISPLAY=') ? probe : bridge;
  });
}

const FOUND: WslDisplay = {
  distro: 'Ubuntu-24.04' as WslDisplay['distro'],
  display: ':0',
  bridge: 'socat',
};

describe('the display of the default WSL distro (F-1008 AC-17, card #4211)', () => {
  it('F-1008 AC-17 (c184a-distro-display): the default distro’s DISPLAY and the first bridge it has are found with one list and one probe', async () => {
    const fake = wslWith(probed(':0', ['python3', 'nc', 'socat']));
    deepStrictEqual(
      [await wslDisplayOf(createWslRunner(fake), NEVER), fake.started.length],
      [{distro: 'Ubuntu-24.04', display: ':0', bridge: 'socat'}, 2],
    );
  });

  it('F-1008 AC-17 (c184a-bridge-order): without socat the bridge is nc, and without nc it is python3', async () => {
    async function found(programs: string[]): Promise<string | undefined> {
      const display = await wslDisplayOf(
        createWslRunner(wslWith(probed(':0', programs))),
        NEVER,
      );
      return display?.bridge;
    }
    deepStrictEqual(
      [await found(['nc', 'python3']), await found(['python3'])],
      ['nc', 'python3'],
    );
  });

  it('F-1008 AC-17 (c184a-nothing): a distro with no DISPLAY, one with no bridge program and a machine with no distro give nothing', async () => {
    const noDistro = fakeWsl(() => ({
      kind: 'exits',
      stdout: utf16Output('  NAME            STATE           VERSION'),
      status: 0,
    }));
    deepStrictEqual(
      [
        await wslDisplayOf(
          createWslRunner(wslWith(probed('', ['socat']))),
          NEVER,
        ),
        await wslDisplayOf(createWslRunner(wslWith(probed(':0', []))), NEVER),
        await wslDisplayOf(createWslRunner(noDistro), NEVER),
      ],
      [undefined, undefined, undefined],
    );
  });

  it('F-1008 AC-17 (c184a-probe-failed): a probe that cannot run gives nothing', async () => {
    deepStrictEqual(
      await wslDisplayOf(
        createWslRunner(
          wslWith({kind: 'failsToStart', error: {message: 'no wsl'}}),
        ),
        NEVER,
      ),
      undefined,
    );
  });
});

describe('the bridge to the display’s socket (F-1008 BR-14, card #4211)', () => {
  it('F-1008 AC-17 (c184a-bridge-commands): each bridge carries a socket path and a TCP port as its own program does', () => {
    deepStrictEqual(
      (['socat', 'nc'] as const).flatMap(bridge =>
        [UNIX, REMOTE_TCP].map(target => bridgeCommandOf(bridge, target)),
      ),
      [
        {
          program: 'socat',
          programArguments: ['-', 'UNIX-CONNECT:/tmp/.X11-unix/X0'],
        },
        {program: 'socat', programArguments: ['-', 'TCP:build:6001']},
        {program: 'nc', programArguments: ['-U', '/tmp/.X11-unix/X0']},
        {program: 'nc', programArguments: ['build', '6001']},
      ],
    );
  });

  it('F-1008 AC-17 (c184a-python-bridge): the python bridge is a command line with no quote and no line break, and its arguments name the kind and the target', () => {
    const unix = bridgeCommandOf('python3', UNIX);
    const forwarded = bridgeCommandOf('python3', REMOTE_TCP);
    deepStrictEqual(
      [
        unix.programArguments.slice(0, 2),
        unix.programArguments.slice(3),
        forwarded.programArguments.slice(3),
        unix.programArguments.slice(0, 3).every(each => !/["'\n]/.test(each)),
      ],
      [
        ['-c', 'import sys,base64;exec(base64.b64decode(sys.argv[1]))'],
        ['unix', '/tmp/.X11-unix/X0'],
        ['tcp', 'build', '6001'],
        true,
      ],
    );
  });

  it('F-1008 AC-17 (c184a-connect-runs): a connection is one process in the default distro, which gives the stream while it runs', async () => {
    const fake = wslWith(probed(':0', ['socat']), {
      kind: 'printsUntilKilled',
      lines: ['hello'],
    });
    const connect = connectThroughWsl(FOUND, {
      runner: createWslRunner(fake),
      setTimer: (...[, callback]) => {
        setImmediate(callback);
        return () => undefined;
      },
    });
    const end = await connect(UNIX, NEVER);
    const received: string[] = [];
    end.onData(bytes => received.push(Buffer.from(bytes).toString()));
    await new Promise(resolve => setImmediate(resolve));
    end.end();
    deepStrictEqual(
      [received.join(''), fake.started.at(-1)?.programArguments.slice(-3)],
      ['hello\n', ['socat', '-', 'UNIX-CONNECT:/tmp/.X11-unix/X0']],
    );
  });

  it('F-1008 AC-17 (c184a-connect-ended): a bridge that ends before the settle time rejects with its status', async () => {
    const ended = connectThroughWsl(FOUND, {
      runner: createWslRunner(
        wslWith(probed(':0', []), {kind: 'exits', status: 1}),
      ),
      setTimer: () => () => undefined,
    });
    await rejects(ended(UNIX, NEVER), /the bridge ended with status 1/);
  });

  it('F-1008 AC-17 (c184a-connect-unstartable): a bridge process that cannot start rejects with the kind of failure', async () => {
    const refused = connectThroughWsl(FOUND, {
      runner: createWslRunner(
        wslWith(probed(':0', []), {
          kind: 'failsToStart',
          error: {message: 'no wsl'},
        }),
      ),
      setTimer: () => () => undefined,
    });
    await rejects(refused(UNIX, NEVER), /spawnFailed/);
  });
});

describe('the client’s display (F-1008 AC-17, BR-14, card #4211)', () => {
  const PORTS = {
    setTimer: () => () => undefined,
    log: () => undefined,
    connectLocal: () => Promise.reject(new Error('local')),
  };

  it('F-1008 AC-1 (c184a-linux-display): on Linux and macOS the machine’s own DISPLAY is the display, reached directly, and S097 names the local host', async () => {
    const fake = wslWith(probed(':9', ['socat']));
    const client = await clientDisplayOf(
      {
        ...PORTS,
        platform: 'linux',
        environment: {DISPLAY: ':1'},
        runner: createWslRunner(fake),
      },
      NEVER,
    );
    deepStrictEqual(
      [
        client.display,
        client.hostKind,
        client.connect === PORTS.connectLocal,
        fake.started.length,
      ],
      [':1', 'local', true, 0],
    );
  });

  it('F-1008 AC-17 (c184a-windows-own-display): on Windows the distro’s DISPLAY is the display and Windows’ own DISPLAY=:0 is not used, and S097 names WSL', async () => {
    const client = await clientDisplayOf(
      {
        ...PORTS,
        platform: 'win32',
        environment: {DISPLAY: ':0'},
        runner: createWslRunner(wslWith(probed(':7', ['nc']))),
      },
      NEVER,
    );
    deepStrictEqual([client.display, client.hostKind], [':7', 'WSL']);
  });

  it('F-1008 AC-17 (c184a-windows-none): on Windows a distro with no display gives none, whatever Windows’ own DISPLAY is', async () => {
    const client = await clientDisplayOf(
      {
        ...PORTS,
        platform: 'win32',
        environment: {DISPLAY: ':0'},
        runner: createWslRunner(wslWith(probed('', ['nc']))),
      },
      NEVER,
    );
    deepStrictEqual(client.display, undefined);
  });
});

describe('the bound on WSL’s answer (F-1008 AC-17, card #4211)', () => {
  it('F-1008 AC-17 (c184a-bound): a WSL that never answers gives no display after the bound, with one line in the log, and the bound’s timer is the ten seconds', async () => {
    const lines: string[] = [];
    const waits: number[] = [];
    const never = fakeWsl(() => ({kind: 'exits', status: 0}));
    const client = await clientDisplayOf(
      {
        platform: 'win32',
        environment: {DISPLAY: ':0'},
        runner: {
          ...createWslRunner(never),
          manage: () => new Promise(() => undefined),
        },
        setTimer: (milliseconds, callback) => {
          waits.push(milliseconds);
          setImmediate(callback);
          return () => undefined;
        },
        log: message => lines.push(message),
        connectLocal: () => Promise.reject(new Error('local')),
      },
      NEVER,
    );
    deepStrictEqual(
      [client.display, lines, waits],
      [
        undefined,
        ['X11 forwarding: WSL did not answer within 10 s; no X11 relay'],
        [10_000],
      ],
    );
  });

  it('F-1008 AC-17 (c184a-bound-quiet): an answer within the bound stops its timer and logs nothing', async () => {
    const lines: string[] = [];
    let stopped = 0;
    const client = await clientDisplayOf(
      {
        platform: 'win32',
        environment: {},
        runner: createWslRunner(wslWith(probed(':0', ['socat']))),
        setTimer: () => () => {
          stopped += 1;
        },
        log: message => lines.push(message),
        connectLocal: () => Promise.reject(new Error('local')),
      },
      NEVER,
    );
    deepStrictEqual([client.display, lines, stopped], [':0', [], 1]);
  });
});
