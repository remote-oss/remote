import {deepStrictEqual} from 'node:assert';
import type {PortChoice} from '../../src/pipeline/port-choice.ts';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import type {TunnelSettings} from 'lib-forwarding';
import {
  type DialAnswer,
  FakeDialer,
  FakeLocalPort,
} from 'lib-forwarding/testing/fake-network';
import {createLogger, type Level} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {FORWARDING_PROHIBITED_HINT} from 'lib-ssh';
import {RecordingTerminals} from 'lib-ssh/testing/recording-terminal';
import {
  LISTEN_ANYWHERE_SCRIPT,
  openTunnelStep,
} from '../../src/pipeline/tunnel-step.ts';
import type {ConnectionLease} from '../../src/pipeline/steps.ts';
import {
  DIRECT_TARGET,
  emptyRecording,
  INPUT,
  leaseOf,
  STARTED,
} from './pipeline.fixture.ts';

const SOCKS_SETTINGS: TunnelSettings = {
  listenOnSocket: false,
  useLocalServer: true,
  enableDynamicForwarding: true,
};

const LIMITS = {
  readyMilliseconds: 50,
  retryMilliseconds: 10,
  heldBytesMaximum: 8,
};

const ENVIRONMENT = {
  extensionHostEnv: {SSH_AUTH_SOCK: '/tmp/agent'},
  environmentTunnels: [],
};

/** What only the terminal paths use; the SOCKS path must not touch any of it. */
const TERMINAL_NOT_USED = {
  terminals: new RecordingTerminals(),
  tunnelTarget: () => DIRECT_TARGET,
  tunnelInvocation: (): never => {
    throw new Error('the SOCKS path starts no ssh');
  },
  attachQuestions: (): never => {
    throw new Error('the SOCKS path asks no question');
  },
  tunnelInput: (): undefined => undefined,
  revealLoginTerminals: (): boolean => false,
  connectWait: (): never => {
    throw new Error('the SOCKS path has no connect wait');
  },
};

/** A tunnel step over fakes; `dialScript` answers the probes through the relay, `port` is the local port offered. */
function stepWith(
  options: {
    settings?: TunnelSettings;
    dialScript?: readonly DialAnswer[];
    port?: number | undefined;
    busyRange?: {first: number; last: number};
    onWaiting?: () => void;
    cancellation?: AbortSignal;
    limits?: typeof LIMITS;
    /** What the host's check says of the server's port: listening, not, or no answer. */
    listening?: 'yes' | 'no' | 'none' | 'status' | 'silent';
    onSettingUp?: () => void;
    /** Whether ssh warned, in this connect, that it disabled forwarding itself after a changed host key. */
    warned?: boolean;
    /** Whether ssh reported, in this connect, that the host's sshd prohibited a forward. */
    prohibited?: boolean;
    /** How listening on the window's port ends: it works, or fails as a port in use does. */
    listen?: 'work' | 'fail';
    /** The ports another process takes before this connect's listen, with the code their listen fails with. */
    taken?: {ports: readonly number[]; code: string};
    /** The ports of the range, in order, that the search offers, skipping what the step asks it to skip. */
    range?: {first: number; last: number};
  } = {},
): {
  open: () => ReturnType<ReturnType<typeof openTunnelStep>['openTunnel']>;
  local: FakeLocalPort;
  dialer: FakeDialer;
  socksPorts: number[];
  sink: MemorySink;
  clock: FakeClock;
  /** Tells the step that the connection's ssh ended. */
  loseConnection: () => void;
  /** The ports the step asked the search to skip, one list per search. */
  searches: number[][];
  /** The scripts the step asked the host to run. */
  scripts: string[];
} {
  const clock = new FakeClock();
  const local =
    options.taken === undefined
      ? new FakeLocalPort(options.listen ?? 'work')
      : new TakenLocalPort(options.taken.ports, options.taken.code);
  const searches: number[][] = [];
  const dialer = new FakeDialer(options.dialScript ?? ['work']);
  const socksPorts: number[] = [];
  const sink = new MemorySink();
  const port = 'port' in options ? options.port : 50000;
  const choice: PortChoice =
    options.busyRange !== undefined
      ? {busyRange: options.busyRange}
      : port === undefined
        ? {noPort: true}
        : {port};
  const step = openTunnelStep({
    recordHint: () => undefined,
    settings: () => options.settings ?? SOCKS_SETTINGS,
    local,
    scheduler: clock.scheduler(),
    limits: options.limits ?? LIMITS,
    dialerFor: socksPort => {
      socksPorts.push(socksPort);
      return dialer;
    },
    chooseLocalPort: skipped => {
      searches.push([...(skipped ?? [])]);
      const {range} = options;
      if (range === undefined) {
        return Promise.resolve(choice);
      }
      for (let free = range.first; free <= range.last; free++) {
        if (!(skipped?.has(free) ?? false)) {
          return Promise.resolve({port: free});
        }
      }
      return Promise.resolve({busyRange: range});
    },
    environment: () => ENVIRONMENT,
    warnedForwardingDisabled: () => options.warned ?? false,
    prohibitedForwarding: () => options.prohibited ?? false,
    ...TERMINAL_NOT_USED,
    logger: createLogger(sink, {minimumLevel: (): Level => 'info'}),
  });
  const recording = emptyRecording();
  const scripts: string[] = [];
  const lease = {
    ...leaseOf(recording),
    channel: {
      runScript: (
        request: {script: string},
        onLine: (line: string) => void,
      ) => {
        scripts.push(request.script);
        if (options.listening === 'none') {
          return Promise.resolve({
            kind: 'failed' as const,
            failure: {kind: 'spawnFailed' as const, detail: 'no shell'},
          });
        }
        if (options.listening !== 'silent') {
          onLine(`remote-oss-listening=${options.listening ?? 'yes'}`);
        }
        return Promise.resolve({
          kind: 'exited' as const,
          status: options.listening === 'status' ? 3 : 0,
        });
      },
    } as unknown as ConnectionLease['channel'],
  };
  return {
    open: () =>
      step.openTunnel(
        INPUT,
        lease,
        STARTED.server,
        options.onWaiting ?? (() => undefined),
        options.cancellation ?? new AbortController().signal,
        options.onSettingUp,
      ),
    local,
    dialer,
    socksPorts,
    scripts,
    sink,
    clock,
    loseConnection: () => {
      recording.notice?.({type: 'transportLost'});
    },
    searches,
  };
}

/** The failure of a connect whose preferred range 41060-41061 has no free port, with the reason of its text. */
const BUSY_RANGE_FAILURE = {
  kind: 'failed',
  failure: {
    kind: 'unknown',
    reason: {
      id: 'S067',
      values: [
        {id: 'S073', values: [{id: 'S095', values: ['41060', '41061']}]},
      ],
    },
  },
};

/** A loopback on which `ports` are already taken by another process: their listen fails with `code`. */
class TakenLocalPort extends FakeLocalPort {
  private readonly taken: ReadonlySet<number>;
  private readonly code: string;

  constructor(ports: readonly number[], code: string) {
    super('work');
    this.taken = new Set(ports);
    this.code = code;
  }

  override listen(
    ...given: Parameters<FakeLocalPort['listen']>
  ): ReturnType<FakeLocalPort['listen']> {
    const [port] = given;
    if (this.taken.has(port)) {
      const failure: NodeJS.ErrnoException = new Error(
        `port ${String(port)} is in use`,
      );
      failure.code = this.code;
      return Promise.reject(failure);
    }
    return super.listen(...given);
  }
}

/** Lets the clock run past the wait of the relay, a turn of the event loop at a time. */
async function pastTheBound(clock: FakeClock): Promise<void> {
  for (let round = 0; round < 400; round++) {
    await Promise.resolve();
    clock.advance(50);
  }
}

describe('the step that opens the window tunnel', () => {
  it('F-2604 AC-24 (ruling-1985-forwarding-fails): a relay that closes every probe before its reply fails the connect as a refused forward, with the reason and the hint, before the bound', async () => {
    const {open, clock} = stepWith({
      dialScript: ['closedBeforeReply'],
      prohibited: true,
      limits: {...LIMITS, readyMilliseconds: 10_000, retryMilliseconds: 100},
    });
    const pending = open();
    await pastTheBound(clock);
    deepStrictEqual(await pending, {
      kind: 'failed',
      failure: {
        kind: 'forwardingDisabled',
        reason: {id: 'forwardingRefused'},
        hints: [FORWARDING_PROHIBITED_HINT],
      },
    });
  });

  it('F-2604 AC-19 (ruling-1985-forwarding-fails): a refused relay fails with S107 and its own hint when ssh warned of a changed host key, with the server’s reason and hint when ssh reported the forward administratively prohibited, and with the connection closed otherwise', async () => {
    const results = [];
    for (const [warned, prohibited] of [
      [true, false],
      [false, true],
      [false, false],
    ] as const) {
      const {open, clock} = stepWith({
        dialScript: ['closedBeforeReply'],
        warned,
        prohibited,
        limits: {...LIMITS, readyMilliseconds: 10_000, retryMilliseconds: 100},
      });
      const pending = open();
      await pastTheBound(clock);
      const result = await pending;
      results.push(
        result.kind === 'failed'
          ? [result.failure.reason, result.failure.hints?.[0]?.status]
          : result.kind,
      );
    }
    deepStrictEqual(results, [
      [{id: 'S107'}, 'MitmPortForwardingDisabled'],
      [{id: 'forwardingRefused'}, 'AllowTcpForwardingDisabled'],
      [{text: 'Connection closed.'}, undefined],
    ]);
  });

  /** The failure kinds of a refused forward, of every cause. */
  const REFUSAL_KINDS: readonly string[] = [
    'forwardingDisabled',
    'channelClosed',
  ];

  /** The kind of the step's result, and 1 when it failed as a refused forward, for a run that `dialScript` and `listening` steer. */
  async function refusalRun(
    options: Parameters<typeof stepWith>[0],
    beforeBound?: (context: ReturnType<typeof stepWith>) => Promise<void>,
  ) {
    const controller = new AbortController();
    const context = stepWith({
      cancellation: controller.signal,
      limits: {...LIMITS, readyMilliseconds: 10_000, retryMilliseconds: 100},
      ...options,
    });
    let result: Awaited<ReturnType<typeof context.open>> | undefined;
    const pending = context.open().then(value => {
      result = value;
    });
    await Promise.resolve();
    await beforeBound?.(context);
    await pastTheBound(context.clock);
    const state = {
      ended: result?.kind,
      refused:
        result?.kind === 'failed' && REFUSAL_KINDS.includes(result.failure.kind)
          ? 1
          : 0,
      lines: context.sink.lines.map(line => line.message),
      scripts: [...context.scripts],
    };
    controller.abort();
    await pending;
    return state;
  }

  it('connect-106: closed probes with the server listening on the host are a refused forward, and the log names the fact', async () => {
    const outcome = await refusalRun({dialScript: ['closedBeforeReply']});
    deepStrictEqual(
      [
        outcome.ended,
        outcome.refused,
        outcome.lines.some(line =>
          line.includes('listens on the host: the forward is refused'),
        ),
      ],
      ['failed', 1, true],
    );
  });

  it('connect-131: the step passes the relay’s lines to the log, a failing probe with the server port it asked for', async () => {
    const outcome = await refusalRun({dialScript: ['closedBeforeReply']});
    deepStrictEqual(
      outcome.lines.filter(line => line.startsWith('a probe to the host')),
      [
        "a probe to the host's port 4321 failed: the relay closed the connection before its reply",
      ],
    );
  });

  it('connect-106: closed probes with the server gone from the host are today’s outcome: not ready, with no notice', async () => {
    const outcome = await refusalRun({
      dialScript: ['closedBeforeReply'],
      listening: 'no',
    });
    deepStrictEqual(
      [
        outcome.ended,
        outcome.refused,
        outcome.lines.some(line => line.includes('the server is gone')),
      ],
      ['failed', 0, true],
    );
  });

  it('F-2104 AC-48 (ruling-1985-forwarding-fails): the relay asks the host whether the server listens on any address, so a server on the bind host alone is told from a gone one', async () => {
    const outcome = await refusalRun({
      dialScript: ['closedBeforeReply'],
      listening: 'yes',
    });
    deepStrictEqual(outcome.scripts, [LISTEN_ANYWHERE_SCRIPT]);
  });

  it('connect-106: closed probes whose check says the server does not listen go on probing, and a server that starts later opens', async () => {
    const script: DialAnswer[] = [
      ...Array.from({length: 25}, (): DialAnswer => 'closedBeforeReply'),
      'work',
    ];
    const outcome = await refusalRun({dialScript: script, listening: 'no'});
    deepStrictEqual([outcome.ended, outcome.refused], ['done', 0]);
  });

  it('connect-106: closed probes and a host check that gave no answer are today’s outcome too', async () => {
    const outcome = await refusalRun({
      dialScript: ['closedBeforeReply'],
      listening: 'none',
    });
    deepStrictEqual([outcome.ended, outcome.refused], ['failed', 0]);
  });

  it('connect-106: a host check that exits with a failing status or prints no answer is no answer, and the probing goes on to the bound', async () => {
    const seen: string[] = [];
    for (const listening of ['status', 'silent'] as const) {
      const outcome = await refusalRun({
        dialScript: ['closedBeforeReply'],
        listening,
      });
      seen.push(`${String(outcome.ended)} ${String(outcome.refused)}`);
    }
    deepStrictEqual(seen, ['failed 0', 'failed 0']);
  });

  it('connect-106: an unreachable relay with the connection’s ssh alive is a refused forward', async () => {
    const outcome = await refusalRun({dialScript: ['unreachable']});
    deepStrictEqual(
      [
        outcome.ended,
        outcome.refused,
        outcome.lines.some(line => line.includes('ssh is still alive')),
      ],
      ['failed', 1, true],
    );
  });

  it('connect-106: an unreachable relay after the connection’s ssh ended is not a refused forward', async () => {
    const outcome = await refusalRun({dialScript: ['unreachable']}, context => {
      context.loseConnection();
      return Promise.resolve();
    });
    deepStrictEqual([outcome.ended, outcome.refused], ['failed', 0]);
  });

  it('connect-106: probes that fail in another way are the failure of an unready tunnel, not a refused forward', async () => {
    const {open, clock} = stepWith({dialScript: ['fail']});
    const pending = open();
    await pastTheBound(clock);
    deepStrictEqual(await pending, {
      kind: 'failed',
      failure: {
        kind: 'unknown',
        logDetail:
          'the window tunnel did not open: no probe of its port worked before the bound',
      },
    });
  });

  it('connect-107: the step tells its caller that the tunnel stage began once the window’s port is chosen, and not when no port is free', async () => {
    let began = 0;
    function onSettingUp(): void {
      began += 1;
    }
    await stepWith({onSettingUp}).open();
    const afterPort = began;
    await stepWith({
      busyRange: {first: 41060, last: 41061},
      onSettingUp,
    }).open();
    deepStrictEqual([afterPort, began], [1, 1]);
  });

  it('F-2104 BR-1: the socks path gives the window the local address', async () => {
    const result = await stepWith().open();
    deepStrictEqual(
      result.kind === 'done' ? result.value.opened.address : result,
      {host: '127.0.0.1', port: 50000},
    );
  });

  it("F-2104 BR-1: it dials the server port through the connection's SOCKS relay", async () => {
    const {open, dialer, socksPorts} = stepWith();
    await open();
    deepStrictEqual(
      [socksPorts, dialer.dialed[0]],
      [[1080], {kind: 'port', port: 4321}],
    );
  });

  it('F-2507 6.3, BR-9: the window gets the environment, and neither a tunnel factory nor tunnel features', async () => {
    const result = await stepWith().open();
    deepStrictEqual(
      result.kind === 'done'
        ? [
            result.value.opened.extensionHostEnv,
            'tunnelFactory' in result.value.opened,
            'tunnelFeatures' in result.value.opened,
          ]
        : result,
      [{SSH_AUTH_SOCK: '/tmp/agent'}, false, false],
    );
  });

  it('F-2104: closing the tunnel stops listening on the window port', async () => {
    const {open, local} = stepWith();
    const result = await open();
    if (result.kind === 'done') {
      result.value.close();
    }
    deepStrictEqual(local.closedPorts, [50000]);
  });

  it('F-2304 S158: the step tells its caller when the relay goes on waiting', async () => {
    let waits = 0;
    const {open, clock} = stepWith({
      dialScript: ['fail', 'work'],
      onWaiting: () => {
        waits += 1;
      },
    });
    const pending = open();
    for (let round = 0; round < 10; round++) {
      await Promise.resolve();
      clock.advance(10);
    }
    deepStrictEqual([(await pending).kind, waits], ['done', 1]);
  });

  it('F-2104: closing the tunnel twice closes the window port once', async () => {
    const {open, local} = stepWith();
    const result = await open();
    if (result.kind === 'done') {
      result.value.close();
      result.value.close();
    }
    deepStrictEqual(local.closedPorts, [50000]);
  });

  it('F-2104 7.E1: no free local port fails without a reason', async () => {
    const result = await stepWith({port: undefined}).open();
    deepStrictEqual(result, {kind: 'failed', failure: {kind: 'unknown'}});
  });

  it('F-2104.AC-14: a busy preferred range fails with the reason of its text, over the relay', async () => {
    const result = await stepWith({
      busyRange: {first: 41060, last: 41061},
    }).open();
    deepStrictEqual(result, BUSY_RANGE_FAILURE);
  });

  it('F-2104 BR-10: a tunnel that never becomes ready fails without a reason', async () => {
    const {open, clock} = stepWith({dialScript: ['fail']});
    const pending = open();
    for (let round = 0; round < 10; round++) {
      await Promise.resolve();
      clock.advance(10);
    }
    deepStrictEqual(await pending, {
      kind: 'failed',
      failure: {
        kind: 'unknown',
        logDetail:
          'the window tunnel did not open: no probe of its port worked before the bound',
      },
    });
  });

  it('#2510: a window port that cannot be listened on fails with no reason for the dialog and the listen error for the log', async () => {
    const {open} = stepWith({listen: 'fail'});
    deepStrictEqual(await open(), {
      kind: 'failed',
      failure: {
        kind: 'unknown',
        logDetail:
          'the window tunnel did not open: its local port could not be listened on: port 50000 is in use',
      },
    });
  });

  it('F-2501 AC-8, AC-25 (ruling-2731-listen-retry): a window port another window took before this listen is chosen again with that port skipped, and the tunnel opens on the next free one', async () => {
    const {open, local, searches, sink} = stepWith({
      taken: {ports: [20002], code: 'EADDRINUSE'},
      range: {first: 20002, last: 20999},
    });
    const result = await open();
    if (result.kind === 'done') {
      result.value.close();
    }
    deepStrictEqual(
      [
        result.kind,
        local.listened,
        searches,
        sink.lines
          .map(line => line.message)
          .filter(text => text.includes('taken before its listen')),
      ],
      [
        'done',
        [20003],
        [[], [20002]],
        [
          'the window port 20002 was taken before its listen (EADDRINUSE): choosing another',
        ],
      ],
    );
  });

  it('F-2104.AC-14 (ruling-2731-listen-retry): when every port of the range was taken before its listen, the connect fails with the busy range', async () => {
    const result = await stepWith({
      taken: {ports: [41060, 41061], code: 'EADDRINUSE'},
      range: {first: 41060, last: 41061},
    }).open();
    deepStrictEqual(result, BUSY_RANGE_FAILURE);
  });

  it('F-2104 7.E3 (ruling-2731-listen-retry): a listen that fails for another reason than a port in use is not chosen again', async () => {
    const {open, searches} = stepWith({
      taken: {ports: [20002], code: 'EACCES'},
      range: {first: 20002, last: 20999},
    });
    deepStrictEqual(
      [await open(), searches],
      [
        {
          kind: 'failed',
          failure: {
            kind: 'unknown',
            logDetail:
              'the window tunnel did not open: its local port could not be listened on: port 20002 is in use (EACCES)',
          },
        },
        [[]],
      ],
    );
  });

  it('ruling-2731-listen-retry: a port is chosen again at most twenty times, then the last listen failure ends the connect', async () => {
    const takenPorts = Array.from(
      {length: 30},
      (unused, index) => 20000 + index,
    );
    const {open, searches} = stepWith({
      taken: {ports: takenPorts, code: 'EADDRINUSE'},
      range: {first: 20000, last: 20999},
    });
    const result = await open();
    deepStrictEqual(
      [result.kind, searches.length, searches.at(-1)?.length],
      ['failed', 21, 20],
    );
  });

  it('#2585: the error code of a failed listen is in the log line, after the listen error', async () => {
    const {open, local} = stepWith({listen: 'fail'});
    local.listenFailureCode = 'EADDRINUSE';
    deepStrictEqual(await open(), {
      kind: 'failed',
      failure: {
        kind: 'unknown',
        logDetail:
          'the window tunnel did not open: its local port could not be listened on: port 50000 is in use (EADDRINUSE)',
      },
    });
  });

  /** An open tunnel with the onClosed listener it heard, for the rows of the end's contract. */
  async function openedWithHeard() {
    const {open, local} = stepWith();
    const result = await open();
    if (result.kind !== 'done') {
      throw new Error('the tunnel did not open');
    }
    const heard: string[] = [];
    result.value.onClosed(detail => {
      heard.push(detail);
    });
    return {tunnel: result.value, heard, local};
  }

  it('contracts §W2: a failed relay listener ends the tunnel, and its onClosed listener hears the reason once', async () => {
    const {heard, local} = await openedWithHeard();
    local.fail(50000, 'the relay listener failed');
    local.fail(50000, 'the relay listener failed');
    deepStrictEqual(heard, ['the relay listener failed']);
  });

  it('contracts §W2: a close the caller asked for never calls its onClosed listener', async () => {
    const {tunnel, heard, local} = await openedWithHeard();
    tunnel.close();
    local.fail(50000, 'the relay listener failed');
    deepStrictEqual(heard, []);
  });
});
