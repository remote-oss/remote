import {deepStrictEqual} from 'node:assert';
import {scriptedProbe, type ProbeScript} from './scripted-probe.ts';
import {
  type ClientEnvironment,
  type HelperLease,
  type HelperParameters,
  type PlainData,
} from 'lib-helper';
import {clientEnvironment} from 'lib-helper/testing/client-environment';
import {drive as driveClock} from 'lib-helper/testing/drive';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {FakeEndpointPort} from 'lib-helper/testing/fake-endpoint';
import {MemoryFilePort} from 'lib-helper/testing/memory-file-port';
import {
  acquireConnection,
  type AcquireConnectionOutcome,
  type ConnectionAcquireRequest,
  type ConnectionNotice,
  type ConnectOutcome,
  killConnection,
  runConnectionHelper,
  type RunFacts,
  SharedConnection,
} from '../../src/index.ts';
import {
  AUTHENTICATED,
  authenticate,
  RUN_FACTS,
  SSH_REQUEST,
} from './connection-fixture.ts';
import {ScriptedSpawner, startError} from './fake-client-process.ts';

const PARAMETERS = 'REMOTE_OSS_HELPER_PARAMETERS';
const SOCKS_PORT = 41000;
const RECORD = {
  remotePort: 41001,
  operatingSystem: 'linux',
  architecture: 'x64',
  temporaryFolder: '/tmp',
  connectionToken: 'token-value',
};

async function settled(rounds = 40): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    await Promise.resolve();
  }
}

describe('the window side of the shared connection (S9)', () => {
  let clock: FakeClock;
  let files: MemoryFilePort;
  let endpoints: FakeEndpointPort;
  let sshRuns: ScriptedSpawner;
  let probeScript: ProbeScript;
  let helperEnds: Array<Promise<unknown>>;
  let spawnFails: boolean;
  let environment: {
    helper: ClientEnvironment;
    freePort: () => Promise<number>;
  };

  /** A request whose preparation finds `runFacts`. */
  function request(
    changes: Partial<ConnectionAcquireRequest> = {},
    runFacts: RunFacts = RUN_FACTS,
  ): ConnectionAcquireRequest {
    return {
      folder: '/registry',
      hostString: 'harness',
      script: '/ext/dist/helpers/connection-server.js',
      prepare: () =>
        Promise.resolve({
          kind: 'ready' as const,
          runFacts,
          options: {
            request: JSON.stringify(SSH_REQUEST),
            unboundedWaitSeconds: 120,
            runtimeFolder: '/run/user',
            runtime: '/editor/code',
            askpassProgram: '/ext/dist/helpers/askpass.js',
            displayHost: 'harness',
            externalAskpass: false,
            askpassFirstMessageMilliseconds: 5000,
            hostPlatform: 'linux',
            serverDataFolderName: '.remote-oss-server',
          },
        }),
      policy: {kind: 'graceAfterLastLease', milliseconds: 3000},
      cancellation: new AbortController().signal,
      ...changes,
    };
  }

  const LIMITS = {requestMilliseconds: 5000, loginMilliseconds: 60000};

  async function acquiredWith(
    limits: {requestMilliseconds: number; loginMilliseconds: number},
    changes: Partial<ConnectionAcquireRequest> = {},
  ): Promise<SharedConnection> {
    const outcome: AcquireConnectionOutcome = await driven(
      acquireConnection(environment, request(changes), () => limits),
    );
    if (outcome.kind !== 'acquired') {
      throw new Error(`no connection: ${outcome.failure}`);
    }
    return outcome.connection;
  }

  function acquired(
    changes: Partial<ConnectionAcquireRequest> = {},
  ): Promise<SharedConnection> {
    return acquiredWith(LIMITS, changes);
  }

  function driven<T>(promise: Promise<T>): Promise<T> {
    return driveClock(promise, clock);
  }

  /** Lets the work the fake clock and the fake endpoints queue run to its end. */
  async function drive(steps = 30): Promise<void> {
    for (let step = 0; step < steps; step++) {
      await settled();
      clock.advance(10);
    }
  }

  function notices(connection: SharedConnection): ConnectionNotice[] {
    const heard: ConnectionNotice[] = [];
    connection.onNotice(notice => heard.push(notice));
    return heard;
  }

  beforeEach(() => {
    clock = new FakeClock();
    files = new MemoryFilePort();
    endpoints = new FakeEndpointPort();
    sshRuns = new ScriptedSpawner(() => undefined);
    probeScript = {answers: true};
    helperEnds = [];
    spawnFails = false;
    environment = {
      freePort: () => Promise.resolve(SOCKS_PORT),
      helper: clientEnvironment(
        {
          files,
          endpoints,
          spawn: specification => {
            if (spawnFails) {
              return Promise.reject(new Error('no such file'));
            }
            const parameters = JSON.parse(
              specification.environment[PARAMETERS] ?? '',
            ) as HelperParameters;
            helperEnds.push(
              runConnectionHelper({
                parameters,
                port: endpoints,
                clock: () => clock.now(),
                scheduler: clock.scheduler(),
                socksProbe: scriptedProbe(clock.scheduler(), probeScript),
                files,
                launcherFiles: {writeExecutable: () => Promise.resolve()},
                newNonce: () => 'askpass-nonce',
                spawner: sshRuns.spawn,
                platform: 'linux',
                editorEnvironment: {},
                helloLimitMilliseconds: 500,
                logLine: () => undefined,
              }),
            );
            return Promise.resolve();
          },
        },
        clock,
      ),
    };
  });

  /** The first window connects: the login is done when `ssh` reports the authentication. */
  async function connectFirst(
    changes: Partial<ConnectionAcquireRequest> = {},
  ): Promise<{
    connection: SharedConnection;
    outcome: Promise<ConnectOutcome>;
  }> {
    const connection = await acquired(changes);
    const outcome = connection.connect(new AbortController().signal);
    await drive();
    return {connection, outcome};
  }

  it('starts the helper, asks it to connect, and reports the SOCKS port once ssh has authenticated', async () => {
    const {outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'connected',
      runFacts: RUN_FACTS,
      socksPort: SOCKS_PORT,
      sharedRecord: null,
      detectedPlatform: null,
    });
  });

  it('F-2102 §9: the starter connect carries the ssh pid from the event, and the connection names the helper', async () => {
    const {connection, outcome} = await connectFirst();
    const client = sshRuns.started[0];
    if (client === undefined) {
      throw new Error('no ssh was started');
    }
    client.processId = 7331;
    authenticate(client);
    deepStrictEqual(
      [await outcome, connection.helperProcessId],
      [
        {
          kind: 'connected',
          runFacts: RUN_FACTS,
          socksPort: SOCKS_PORT,
          sharedRecord: null,
          detectedPlatform: null,
          sshProcessId: 7331,
        },
        process.pid,
      ],
    );
  });

  it('F-2102 §9: a join refused as already connected carries the ssh pid from the record answer', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    const client = sshRuns.started[0];
    if (client === undefined) {
      throw new Error('no ssh was started');
    }
    client.processId = 7331;
    await outcome;
    await connection.storeSharedRecord(RECORD);
    const second = await acquired();
    deepStrictEqual(
      [
        await second.connect(new AbortController().signal),
        second.helperProcessId,
      ],
      [
        {
          kind: 'connected',
          runFacts: RUN_FACTS,
          socksPort: SOCKS_PORT,
          sharedRecord: RECORD,
          detectedPlatform: null,
          sshProcessId: 7331,
        },
        process.pid,
      ],
    );
  });
  it('F-2102 §9: the starter starts the connection for itself, and the window that joins does not', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    await connection.storeSharedRecord(RECORD);
    const second = await acquired();
    await second.connect(new AbortController().signal);
    deepStrictEqual(
      [connection.startedByMe, second.startedByMe],
      [true, false],
    );
  });

  it('starts ssh once, for the first window only', async () => {
    const {outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    const second = await acquired();
    await second.connect(new AbortController().signal);
    deepStrictEqual(sshRuns.started.length, 1);
  });

  it('gives a second window the connection that is set up, with the record the first left', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    await connection.storeSharedRecord(RECORD);
    const second = await acquired();
    deepStrictEqual(await second.connect(new AbortController().signal), {
      kind: 'connected',
      runFacts: RUN_FACTS,
      socksPort: SOCKS_PORT,
      sharedRecord: RECORD,
      detectedPlatform: null,
    });
  });

  it('refuses to store a record before the connection is set up', async () => {
    const {connection} = await connectFirst();
    deepStrictEqual(await connection.storeSharedRecord(RECORD), false);
  });

  it('makes a second window wait while the first logs in, and tells it so', async () => {
    await connectFirst();
    const second = await acquired();
    const heard = notices(second);
    void second.connect(new AbortController().signal);
    await drive();
    deepStrictEqual(heard, [{type: 'waitingForOtherWindow'}]);
  });

  it('connects the waiting window when the first one has authenticated', async () => {
    await connectFirst();
    const second = await acquired();
    const waiting = second.connect(new AbortController().signal);
    await drive();
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(await waiting, {
      kind: 'connected',
      runFacts: RUN_FACTS,
      socksPort: SOCKS_PORT,
      sharedRecord: null,
      detectedPlatform: null,
    });
  });

  it('#253 Q12: a window that waited and then takes over the login is told, once', async () => {
    await connectFirst();
    const second = await acquired();
    const heard = notices(second);
    void second.connect(new AbortController().signal);
    await drive();
    sshRuns.started[0]?.exit(255);
    await drive();
    deepStrictEqual(
      heard.filter(notice =>
        ['waitingForOtherWindow', 'loginOwned'].includes(notice.type),
      ),
      [{type: 'waitingForOtherWindow'}, {type: 'loginOwned'}],
    );
  });

  /** The notices of a window that asked to connect first and was accepted, of the `type` given. */
  async function noticesOfFirstRequest(type: string): Promise<unknown[]> {
    const connection = await acquired();
    const heard = notices(connection);
    void connection.connect(new AbortController().signal);
    await drive();
    return heard.filter(notice => notice.type === type);
  }

  it('#253 Q12: a window that owns the login from its first request is never told it took over', async () => {
    deepStrictEqual(await noticesOfFirstRequest('loginOwned'), []);
  });

  it('F-2304 BR-11: a window whose first request is accepted is told the login started, once', async () => {
    deepStrictEqual(await noticesOfFirstRequest('loginStarted'), [
      {type: 'loginStarted'},
    ]);
  });

  it('reports a failed login to the window that asked for it, with the kind and the reason', async () => {
    const {outcome} = await connectFirst();
    sshRuns.started[0]?.error('dev@harness: Permission denied (publickey).\n');
    sshRuns.started[0]?.exit(255);
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {
        kind: 'loginFailed',
        failure: 'authentication',
        exitStatus: 255,
        reason: {text: 'Permission denied (publickey).'},
        hints: [
          {
            status: 'PermissionDenied',
            message: 'Error: PermissionDenied',
            details: {text: 'Permission denied (publickey).'},
            mitigations: [],
            resources: [],
          },
        ],
      },
    });
  });

  it("F-2704 AC-25: a login shell that ended early fails the login with the helper's detail for the window's log", async () => {
    const {outcome} = await connectFirst();
    sshRuns.started[0]?.output('LAYER1-EXITED 1\n');
    sshRuns.started[0]?.exit(1);
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {
        kind: 'loginFailed',
        failure: 'unknown',
        hints: [],
        exitStatus: 1,
        detail:
          "the SSH session ended before the host reported its platform: the login shell's startup exited with status 1",
      },
    });
  });

  it('lets the waiting window take over a failed login and try again with a new ssh', async () => {
    await connectFirst();
    const second = await acquired();
    const waiting = second.connect(new AbortController().signal);
    await drive();
    sshRuns.started[0]?.exit(255);
    await drive();
    authenticate(sshRuns.started[1]);
    await drive();
    deepStrictEqual(
      [sshRuns.started.length, (await waiting).kind],
      [2, 'connected'],
    );
  });

  it('tells a window that holds the connection when ssh is lost', async () => {
    const {connection, outcome} = await connectFirst();
    const heard = notices(connection);
    authenticate(sshRuns.started[0]);
    await outcome;
    sshRuns.started[0]?.exit(255);
    await drive();
    deepStrictEqual(
      heard.map(notice => notice.type),
      ['sshLines', 'transportLost', 'helperGone'],
    );
  });

  it('#2598 (F-2109 AC-12): a LocalCommand’s lines the helper sends reach a window that holds the connection as a notice of their own', async () => {
    const {connection, outcome} = await connectFirst();
    const heard = notices(connection);
    sshRuns.started[0]?.error(AUTHENTICATED);
    sshRuns.started[0]?.output('out-marker\n');
    sshRuns.started[0]?.output('LAYER1-READY\n');
    await outcome;
    deepStrictEqual(
      heard.filter(notice => notice.type === 'localCommandLines'),
      [{type: 'localCommandLines', lines: ['out-marker']}],
    );
  });

  /** The program of ssh asks `text` at the askpass endpoint, as it does when ssh needs an answer. */
  async function askAtEndpoint(text: string): Promise<void> {
    const askpass = await endpoints.connect(
      sshRuns.started[0]?.specification.environment
        .REMOTE_OSS_ASKPASS_ENDPOINT ?? '',
    );
    askpass.send({type: 'ask', nonce: 'askpass-nonce', text});
    await drive();
  }

  it('shows a question of ssh once and closes it for every window when one answers', async () => {
    const {connection} = await connectFirst();
    const heard = notices(connection);
    await askAtEndpoint("dev@harness's password: ");
    const joining = await acquired();
    await drive();
    const answered = await joining.answer(1, 'secret');
    await drive();
    deepStrictEqual(
      [heard.map(notice => notice.type), answered],
      [['prompt', 'promptClosed'], true],
    );
  });

  it('does not show an open question twice to a window that was told again', async () => {
    await connectFirst();
    const second = await acquired();
    const heard = notices(second);
    await askAtEndpoint('password: ');
    void second.connect(new AbortController().signal);
    await drive();
    deepStrictEqual(
      heard.map(notice => notice.type),
      ['prompt', 'waitingForOtherWindow'],
    );
  });

  it('F-2102 AC-9, AC-10: a window that joins while a question is open is shown it as it asks to connect, its login limit waits with the question, and its answer connects both windows', async () => {
    const first = await connectFirst();
    await askAtEndpoint('password: ');
    const joining = await acquired();
    const heard = notices(joining);
    const waiting = joining.connect(new AbortController().signal);
    await drive();
    clock.advance(3 * LIMITS.loginMilliseconds);
    const answered = await joining.answer(1, 'secret');
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(
      [
        questionTypes(heard),
        answered,
        (await waiting).kind,
        (await first.outcome).kind,
      ],
      [
        ['prompt', 'waitingForOtherWindow', 'promptClosed'],
        true,
        'connected',
        'connected',
      ],
    );
  });

  /** The kinds of `heard`, without the lines of ssh that a window also hears. */
  function questionTypes(heard: ConnectionNotice[]): string[] {
    return heard.map(notice => notice.type).filter(type => type !== 'sshLines');
  }

  it('F-2102 AC-9, AC-10: two windows that join while a question is open are each shown it as they ask, and the answer of one connects all three', async () => {
    const first = await connectFirst();
    await askAtEndpoint('password: ');
    const second = await acquired();
    const third = await acquired();
    const heardBySecond = notices(second);
    const heardByThird = notices(third);
    const secondWaits = second.connect(new AbortController().signal);
    const thirdWaits = third.connect(new AbortController().signal);
    await drive();
    clock.advance(3 * LIMITS.loginMilliseconds);
    const answered = await third.answer(1, 'secret');
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(
      [
        questionTypes(heardBySecond),
        questionTypes(heardByThird),
        answered,
        (await first.outcome).kind,
        (await secondWaits).kind,
        (await thirdWaits).kind,
        sshRuns.started.length,
      ],
      [
        ['prompt', 'waitingForOtherWindow', 'promptClosed'],
        ['prompt', 'waitingForOtherWindow', 'promptClosed'],
        true,
        'connected',
        'connected',
        'connected',
        1,
      ],
    );
  });

  it('F-2102 AC-9, AC-10: a window that leaves while a question is open and joins again is shown it again as it asks, and its answer connects it and the first window', async () => {
    const first = await connectFirst();
    await askAtEndpoint('password: ');
    const leaving = await acquired();
    const heardBeforeLeaving = notices(leaving);
    const cancel = new AbortController();
    const leftWait = leaving.connect(cancel.signal);
    await drive();
    cancel.abort();
    leaving.release();
    await drive();
    const back = await acquired();
    const heardWhenBack = notices(back);
    const backWaits = back.connect(new AbortController().signal);
    await drive();
    const answered = await back.answer(1, 'secret');
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(
      [
        questionTypes(heardBeforeLeaving),
        (await leftWait).kind,
        questionTypes(heardWhenBack),
        answered,
        (await first.outcome).kind,
        (await backWaits).kind,
      ],
      [
        ['prompt', 'waitingForOtherWindow'],
        'failed',
        ['prompt', 'waitingForOtherWindow', 'promptClosed'],
        true,
        'connected',
        'connected',
      ],
    );
  });

  it('F-2102 AC-9: a window that stops waiting and asks to connect again while the question is open shows it once, and its answer connects it', async () => {
    const first = await connectFirst();
    await askAtEndpoint('password: ');
    const joining = await acquired();
    const heard = notices(joining);
    const cancel = new AbortController();
    const firstWait = joining.connect(cancel.signal);
    await drive();
    cancel.abort();
    const secondWait = joining.connect(new AbortController().signal);
    await drive();
    const answered = await joining.answer(1, 'secret');
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual(
      [
        questionTypes(heard),
        (await firstWait).kind,
        answered,
        (await first.outcome).kind,
        (await secondWait).kind,
      ],
      [
        [
          'prompt',
          'waitingForOtherWindow',
          'waitingForOtherWindow',
          'promptClosed',
        ],
        'failed',
        true,
        'connected',
        'connected',
      ],
    );
  });

  it('refuses a second answer to the same question', async () => {
    const {connection} = await connectFirst();
    await askAtEndpoint('password: ');
    await connection.answer(1, 'first');
    deepStrictEqual(await connection.answer(1, 'second'), false);
  });

  it('stops telling a window that unsubscribed', async () => {
    const {connection} = await connectFirst();
    const heard: ConnectionNotice[] = [];
    const unsubscribe = connection.onNotice(notice => heard.push(notice));
    unsubscribe();
    await askAtEndpoint('password: ');
    deepStrictEqual(heard, []);
  });

  it('answers false after the helper is gone', async () => {
    const {connection} = await connectFirst();
    await killConnection(environment, '/registry', 'harness');
    await drive();
    deepStrictEqual(await connection.answer(1, 'late'), false);
  });

  it('refuses false after the helper is gone', async () => {
    const {connection} = await connectFirst();
    await killConnection(environment, '/registry', 'harness');
    await drive();
    deepStrictEqual(await connection.refuse(1), false);
  });

  it('refuses false when the question was not open', async () => {
    const {connection} = await connectFirst();
    deepStrictEqual(await connection.refuse(1), false);
  });

  /** A connection whose helper answers the refuse with the given reply. */
  function refusingWith(reply: PlainData): SharedConnection {
    const lease = {
      leaseId: 1,
      payload: {},
      onEvent: () => undefined,
      release: () => undefined,
      request: () => Promise.resolve({kind: 'reply', body: reply}),
    } as unknown as HelperLease;
    return new SharedConnection(
      lease,
      () => ({requestMilliseconds: 1000, loginMilliseconds: 60000}),
      () => () => undefined,
    );
  }

  it('refuses true when the helper says the question was closed', async () => {
    deepStrictEqual(
      await refusingWith({type: 'questionRefused', accepted: true}).refuse(1),
      true,
    );
  });

  it('refuses false when the helper answered a connect refusal, not a question', async () => {
    deepStrictEqual(
      await refusingWith({type: 'refused', reason: 'notOwner'}).refuse(1),
      false,
    );
  });

  it('refuses a question: the connection closes it, and the rest of the run is refused at the door', async () => {
    const {connection} = await connectFirst();
    const heard = notices(connection);
    await askAtEndpoint("dev@harness's password: ");
    const refused = await connection.refuse(1);
    await drive();
    await askAtEndpoint("dev@harness's password: ");
    await drive();
    deepStrictEqual(
      [
        refused,
        heard.map(notice => notice.type),
        heard.some(notice => 'promptId' in notice && notice.promptId === 2),
      ],
      [true, ['prompt', 'promptClosed'], false],
    );
  });

  it('reports an ssh that cannot be started as a failed start, not as a timeout', async () => {
    sshRuns = new ScriptedSpawner(startError('ENOENT', 'spawn ssh ENOENT'));
    const connection = await acquired();
    const outcome = connection.connect(new AbortController().signal);
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {
        kind: 'spawnFailed',
        cause: 'clientVanished',
        detail: 'spawn ssh ENOENT',
      },
    });
  });

  it('does not run the login limit down while a question waits for the user', async () => {
    const {connection, outcome} = await connectFirst();
    await askAtEndpoint('password: ');
    clock.advance(3 * LIMITS.loginMilliseconds);
    await connection.answer(1, 'secret');
    authenticate(sshRuns.started[0]);
    await drive();
    deepStrictEqual((await outcome).kind, 'connected');
  });

  it('starts the login limit over when the question is closed, and the timeout then sends one kill', async () => {
    const order = recordingKills();
    const {connection, outcome} = await connectFirst();
    await askAtEndpoint('password: ');
    clock.advance(3 * LIMITS.loginMilliseconds);
    await connection.answer(1, 'secret');
    await drive();
    clock.advance(LIMITS.loginMilliseconds);
    await drive();
    deepStrictEqual(
      [await outcome, order],
      [{kind: 'failed', failure: {kind: 'timeout'}}, ['kill']],
    );
  });

  it('F-2505 AC-25: checks the session of the helper: alive when it answers', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    deepStrictEqual(await driven(connection.checkSession()), 'alive');
  });

  it('F-2505 AC-25: checks the session of the helper: ended when it stays silent for three seconds, and ssh is killed', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    probeScript.answers = false;
    const checking = connection.checkSession();
    await drive();
    clock.advance(3000);
    deepStrictEqual(
      [await driven(checking), sshRuns.started[0]?.killed],
      ['ended', true],
    );
  });

  it('runs a script on the session of the helper, with its lines and its exit status', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    const lines: string[] = [];
    const running = connection.runOnSession(
      {
        script: 'echo hello',
        environment: {},
        inputBase64: null,
        deadlineMilliseconds: 1000,
      },
      line => lines.push(line),
      5000,
    );
    await drive();
    sshRuns.started[0]?.output(
      'noise\naskpass-nonce:start\nhello\naskpass-nonce:end 2\n',
    );
    deepStrictEqual(
      [await driven(running), lines],
      [{kind: 'ended', status: 2}, ['hello']],
    );
  });

  it('sends a script that is asked to go compressed to the helper’s session compressed, and a plain one as it is (card #6010)', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    const request = {
      script: 'echo hello',
      environment: {},
      inputBase64: null,
      deadlineMilliseconds: 1000,
    };
    void connection.runOnSession(
      {...request, compressed: true},
      () => undefined,
      5000,
    );
    await drive();
    const sent = new TextDecoder().decode(
      Buffer.concat(sshRuns.started[0]?.input ?? []),
    );
    deepStrictEqual(
      [
        sent.includes(`REMOTE_OSS_SCRIPT=$(printf '%s' '`),
        sent.includes("sh -c 'echo hello'"),
      ],
      [true, false],
    );
  });

  it('gives each script its own lines when two run through one connection', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    const request = {
      script: 'echo',
      environment: {},
      inputBase64: null,
      deadlineMilliseconds: 1000,
    };
    const first: string[] = [];
    const second: string[] = [];
    const runs = Promise.all([
      connection.runOnSession(request, line => first.push(line), 5000),
      connection.runOnSession(request, line => second.push(line), 5000),
    ]);
    await drive();
    sshRuns.started[0]?.output(
      'askpass-nonce:start\none\naskpass-nonce:end 0\n',
    );
    await drive();
    sshRuns.started[0]?.output(
      'askpass-nonce:start\ntwo\naskpass-nonce:end 0\n',
    );
    await driven(runs);
    deepStrictEqual([first, second], [['one'], ['two']]);
  });

  it('fails a script that was not answered in the time it was given', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    const running = connection.runOnSession(
      {
        script: 'sleep 100',
        environment: {},
        inputBase64: null,
        deadlineMilliseconds: 100000,
      },
      () => undefined,
      500,
    );
    await drive();
    clock.advance(500);
    deepStrictEqual(await driven(running), {
      kind: 'failed',
      reason: 'timeout',
      detail: 'no end in time',
    });
  });

  it('fails a script as a closed channel when the helper is gone', async () => {
    const {connection, outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    await killConnection(environment, '/registry', 'harness');
    await drive();
    deepStrictEqual(
      await driven(
        connection.runOnSession(
          {
            script: 'x',
            environment: {},
            inputBase64: null,
            deadlineMilliseconds: 1000,
          },
          () => undefined,
          500,
        ),
      ),
      {kind: 'failed', reason: 'channelClosed', detail: 'the helper is gone'},
    );
  });

  it('ends the wait when the caller cancels, and keeps the lease', async () => {
    const connection = await acquired();
    const controller = new AbortController();
    const outcome = connection.connect(controller.signal);
    await drive();
    controller.abort();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {kind: 'cancelled'},
    });
  });

  it('does not ask at all when the caller has cancelled already', async () => {
    const connection = await acquired();
    const controller = new AbortController();
    controller.abort();
    await connection.connect(controller.signal);
    deepStrictEqual(sshRuns.started.length, 0);
  });

  it('ends the wait at the login limit', async () => {
    const connection = await acquired();
    const outcome = connection.connect(new AbortController().signal);
    await drive();
    clock.advance(LIMITS.loginMilliseconds);
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {kind: 'timeout'},
    });
  });

  /** Has the window side record the order of the kill requests it sends and of the outcomes it hands on. */
  function recordingKills(): string[] {
    const order: string[] = [];
    const real = environment.helper.endpoints;
    environment.helper = {
      ...environment.helper,
      endpoints: {
        listen: (endpoint, onConnection) => real.listen(endpoint, onConnection),
        connect: async endpoint => {
          const connection = await real.connect(endpoint);
          return {
            ...connection,
            send: message => {
              if (JSON.stringify(message).includes('"type":"kill"')) {
                order.push('kill');
              }
              connection.send(message);
            },
            onMessage: listener => {
              connection.onMessage(listener);
            },
            onClose: listener => {
              connection.onClose(listener);
            },
            close: () => {
              connection.close();
            },
          };
        },
      },
    };
    return order;
  }

  it('AC-32 (F-2704): the window that owns the login sends one kill at the login limit, before the outcome is handed on', async () => {
    const order = recordingKills();
    const connection = await acquired();
    const outcome = connection.connect(new AbortController().signal);
    void outcome.then(() => order.push('outcome'));
    await drive();
    clock.advance(LIMITS.loginMilliseconds);
    await drive();
    await outcome;
    await drive();
    deepStrictEqual(
      [order, sshRuns.started[0]?.killed],
      [['kill', 'outcome'], true],
    );
  });

  it('AC-32 (F-2704): a window that waits on another window’s login sends no kill at its own limit', async () => {
    const order = recordingKills();
    const first = await acquiredWith({
      requestMilliseconds: 5000,
      loginMilliseconds: 10 * LIMITS.loginMilliseconds,
    });
    void first.connect(new AbortController().signal);
    await drive();
    const second = await acquired();
    const outcome = second.connect(new AbortController().signal);
    await drive();
    clock.advance(LIMITS.loginMilliseconds);
    await drive();
    deepStrictEqual(
      [await outcome, order],
      [{kind: 'failed', failure: {kind: 'timeout'}}, []],
    );
  });

  it('AC-32 (F-2704): a wait that finished before its limit sends no kill when the limit passes', async () => {
    const order = recordingKills();
    const {outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    clock.advance(2 * LIMITS.loginMilliseconds);
    await drive();
    deepStrictEqual(order, []);
  });

  it('reports a helper that is gone', async () => {
    const connection = await acquired();
    const outcome = connection.connect(new AbortController().signal);
    await drive();
    await killConnection(environment, '/registry', 'harness');
    await drive();
    deepStrictEqual(await outcome, {
      kind: 'failed',
      failure: {kind: 'helperGone'},
    });
  });

  it('ends ssh and the helper when the connection is killed', async () => {
    const {outcome} = await connectFirst();
    authenticate(sshRuns.started[0]);
    await outcome;
    await killConnection(environment, '/registry', 'harness');
    await drive();
    deepStrictEqual(
      [sshRuns.started[0]?.killed, await Promise.all(helperEnds)],
      [true, ['stopped']],
    );
  });

  it('kills silently when nothing runs', async () => {
    await killConnection(environment, '/registry', 'harness');
    deepStrictEqual(sshRuns.started.length, 0);
  });

  it('passes on the failure of the helper to start', async () => {
    spawnFails = true;
    deepStrictEqual(
      await acquireConnection(environment, request(), () => LIMITS),
      {
        kind: 'failed',
        failure: 'spawnFailed',
      },
    );
  });

  it('F-2101 6.4: a window that joins gets the run facts of the window that started the helper, which it never looked up', async () => {
    const starterFacts = {...RUN_FACTS, sshProgram: '/opt/starter/ssh'};
    const {outcome} = await connectFirst(request({}, starterFacts));
    authenticate(sshRuns.started[0]);
    await outcome;
    const joiner = await acquired({
      prepare: () => {
        throw new Error('the joiner must not prepare');
      },
    });
    const joined = await joiner.connect(new AbortController().signal);
    deepStrictEqual(
      joined.kind === 'connected' ? joined.runFacts : joined,
      starterFacts,
    );
  });

  it('F-2101 BR-9: a refusal of the preparation is the outcome and starts no helper', async () => {
    const outcome = await driven(
      acquireConnection<string>(
        environment,
        {
          ...request(),
          prepare: () =>
            Promise.resolve({kind: 'refused' as const, refusal: 'no client'}),
        },
        () => LIMITS,
      ),
    );
    deepStrictEqual(
      [outcome, files.files.size],
      [{kind: 'refused', refusal: 'no client'}, 0],
    );
  });

  it('gives the helper the SOCKS port and its record file as start values', async () => {
    await acquired();
    const [record] = [...files.files.keys()];
    deepStrictEqual(
      [sshRuns.started.length, record?.startsWith('/registry/ssh.connection/')],
      [0, true],
    );
  });

  it('ends the helper a grace after the last window releases its lease', async () => {
    const connection = await acquired();
    await drive();
    connection.release();
    await drive(400);
    deepStrictEqual(await Promise.all(helperEnds), ['policy']);
  });
});
