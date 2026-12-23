import {deepStrictEqual, rejects, strictEqual} from 'node:assert';
import {scriptedProbe, type ProbeScript} from './scripted-probe.ts';
import type {SocksProbe} from '../../src/index.ts';
import type {EndpointConnection, HelperControl, PlainData} from 'lib-helper';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {FakeEndpointPort} from 'lib-helper/testing/fake-endpoint';
import {
  ConnectionHandler,
  type ConnectionHandlerOptions,
  SHARED_CLI_STOP_MILLISECONDS,
} from '../../src/index.ts';
import {
  type FakeClientProcess,
  ScriptedSpawner,
  startError,
} from './fake-client-process.ts';
import {
  AUTHENTICATED,
  authenticate,
  DIRECT_TARGET,
  HOP_AUTHENTICATED,
  PROXIED_AUTHENTICATED,
  PROXIED_TARGET,
} from './connection-fixture.ts';
import {
  platformProbeInput,
  probeHandOverLine,
} from '../../src/connection-server/platform-probe.ts';
import {LOCAL_COMMAND_DROPPED_LINE} from '../../src/connection-server/local-command-log.ts';

const INVOCATION = {
  program: 'ssh',
  arguments: ['-v', '-D', '127.0.0.1:41000', 'host'],
  environment: {},
};
const RECORD = {
  remotePort: 41001,
  operatingSystem: 'linux',
  architecture: 'x64',
  temporaryFolder: '/tmp',
  connectionToken: 'token-value',
};
const ASKPASS_NONCE = 'askpass-nonce';
const ASKPASS_ENDPOINT = '/run/ra-0123456789abcdef.sock';

async function settled(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await Promise.resolve();
  }
}

/** The failure of a login that ended with status 255 and gave nothing the classification knows. */
const UNKNOWN_AFTER_255 = {
  type: 'loginFailed',
  kind: 'unknown',
  hints: [],
  exitStatus: 255,
};

describe('connection handler (contracts §4 S9)', () => {
  let clock: FakeClock;
  let spawner: ScriptedSpawner;
  let handler: ConnectionHandler;
  let events: PlainData[];
  let sshEvents: PlainData[];
  let order: string[];
  let stops: number;
  let logged: string[];
  let markers: number;
  let notices: PlainData[];
  let probeScript: ProbeScript;
  let probes: Array<Parameters<SocksProbe>[0]>;

  function create(changes: Partial<ConnectionHandlerOptions> = {}): void {
    handler = new ConnectionHandler({
      invocation: INVOCATION,
      target: DIRECT_TARGET,
      socksProbe: scriptedProbe(clock.scheduler(), probeScript, probes),
      socksPort: 41000,
      spawner: spawner.spawn,
      askpassEnvironment: {},
      editorEnvironment: {},
      opening: {kind: 'known', prelude: 'P\n', interpreter: 'posixShell'},
      waitSettings: {
        connectTimeoutSeconds: 10,
        fromHost: false,
        unboundedWaitSeconds: 120,
      },
      scheduler: clock.scheduler(),
      askpass: {
        nonce: ASKPASS_NONCE,
        displayHost: 'h.invalid',
        firstMessageMilliseconds: 5000,
      },
      newMarker: () => {
        markers += 1;
        return `m${String(markers)}`;
      },
      logLine: line => logged.push(line),
      ...changes,
    });
    const control: HelperControl = {
      broadcast: body => {
        order.push(String((body as {type?: string}).type));
        if ((body as {type?: string}).type === 'sshLines') {
          sshEvents.push(body);
        } else {
          events.push(body);
        }
      },
      stop: () => {
        stops += 1;
      },
    };
    handler.attach(control);
  }

  /** Two windows, the first connected through a session that is authenticated. */
  async function connected(): Promise<void> {
    handler.onLeasesChanged([1, 2]);
    await send(1, {type: 'connect'});
    authenticate(spawner.started[0]);
    events.length = 0;
  }

  function send(lease: number, body: PlainData): Promise<PlainData> {
    return handler.onRequest(body, {
      lease,
      broadcast: () => undefined,
      notify: notice => notices.push(notice),
    });
  }

  function wasKilled(): boolean {
    return spawner.started[0]?.killed === true;
  }

  function eventTypes(): unknown[] {
    return events.map(event => (event as {type: string}).type);
  }

  beforeEach(() => {
    clock = new FakeClock();
    spawner = new ScriptedSpawner(() => undefined);
    events = [];
    sshEvents = [];
    order = [];
    stops = 0;
    logged = [];
    markers = 0;
    notices = [];
    probeScript = {answers: true};
    probes = [];
    create();
  });

  describe('login ownership', () => {
    it('tells the windows who owns the login as leases come and go', () => {
      handler.onLeasesChanged([1, 2]);
      handler.onLeasesChanged([2]);
      deepStrictEqual(events, [
        {type: 'ownerChanged', owner: 1},
        {type: 'ownerChanged', owner: 2},
      ]);
    });

    it('refuses a connect from a window that is not the owner, and starts nothing', async () => {
      handler.onLeasesChanged([1, 2]);
      const reply = await send(2, {type: 'connect'});
      deepStrictEqual(
        [reply, spawner.started.length],
        [{type: 'refused', reason: 'notOwner'}, 0],
      );
    });
  });

  describe('connect', () => {
    beforeEach(() => {
      handler.onLeasesChanged([1, 2]);
      events.length = 0;
    });

    it('starts ssh once, with the invocation, for the owner', async () => {
      const reply = await send(1, {type: 'connect'});
      deepStrictEqual(
        [
          reply,
          spawner.started.map(started => [
            started.specification.program,
            started.specification.programArguments,
          ]),
        ],
        [{type: 'accepted'}, [['ssh', INVOCATION.arguments]]],
      );
    });

    it('refuses a second connect while the first is under way', async () => {
      await send(1, {type: 'connect'});
      deepStrictEqual(await send(1, {type: 'connect'}), {
        type: 'refused',
        reason: 'alreadyConnecting',
      });
    });

    it('reports the SOCKS port at the ready line, even when pieces split it', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      client?.error(
        'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".\n',
      );
      client?.output('LAYER1-REA');
      const before = [...events];
      client?.output('DY\n');
      deepStrictEqual(
        [before, events],
        [[], [{type: 'connected', socksPort: 41000}]],
      );
    });

    it('F-2003 BR-6 item 6: the helper sends ssh’s lines live, in order, before the connection is reported', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      client?.error('debug1: first\n');
      client?.error('Warning: second\n');
      client?.error(
        'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".\n',
      );
      client?.output('LAYER1-READY\n');
      deepStrictEqual(
        [sshEvents, order.filter(type => type !== 'ownerChanged')],
        [
          [
            {
              type: 'sshLines',
              lines: [
                'debug1: first',
                'Warning: second',
                'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".',
              ],
            },
          ],
          ['sshLines', 'connected'],
        ],
      );
    });

    it('#2598 (F-2109 AC-12): the standard output lines before the first protocol line are a LocalCommand’s, sent for the log alone; later lines are not, and the protocol is read as before', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      client?.error(
        'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".\n',
      );
      client?.output('out-marker\n');
      client?.output('\n');
      client?.output('second line\n');
      client?.output('LAYER1-READY\n');
      client?.output('after the protocol\n');
      deepStrictEqual(
        [
          events.filter(
            event => (event as {type?: string}).type === 'localCommandLines',
          ),
          eventTypes().includes('connected'),
        ],
        [
          [
            {type: 'localCommandLines', lines: ['out-marker']},
            {type: 'localCommandLines', lines: ['second line']},
          ],
          true,
        ],
      );
    });

    it('F-2704 BR-5: a line the login shell writes after ssh entered the session is the profile’s, sent for the log alone, and the LocalCommand’s lines before it stay the LocalCommand’s', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      client?.error(AUTHENTICATED);
      client?.output('local-line\n');
      client?.error('debug1: Entering interactive session.\n');
      client?.output('f2704-marker-line\n');
      client?.output('\n');
      client?.output('second profile line\n');
      client?.output('LAYER1-READY\n');
      client?.output('after the protocol\n');
      deepStrictEqual(
        [
          events.filter(event =>
            ['localCommandLines', 'profileLines'].includes(
              (event as {type?: string}).type ?? '',
            ),
          ),
          eventTypes().includes('connected'),
        ],
        [
          [
            {type: 'localCommandLines', lines: ['local-line']},
            {type: 'profileLines', lines: ['f2704-marker-line']},
            {type: 'profileLines', lines: ['second profile line']},
          ],
          true,
        ],
      );
    });

    /** The lines logged as a LocalCommand's and whether the connection was read as made, after `pieces` of output. */
    async function afterOutput(
      pieces: string[],
    ): Promise<[unknown[], boolean]> {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      for (const piece of pieces) {
        client?.output(piece);
      }
      return [
        events.filter(
          event => (event as {type?: string}).type === 'localCommandLines',
        ),
        eventTypes().includes('connected'),
      ];
    }

    it('#2603 (F-2109 AC-12): the bootstrap prints a line end before its marker, so the last words of a command that wrote none are a line of their own, logged, and the marker is read', async () => {
      deepStrictEqual(await afterOutput(['out-marker', '\nLAYER1-READY\n']), [
        [{type: 'localCommandLines', lines: ['out-marker']}],
        true,
      ]);
    });

    it('#2598 (F-2109 AC-12): a marker that shares its line with text, as a host whose bootstrap printed no line end in front of it would write it, is logged and not read as the protocol', async () => {
      deepStrictEqual(await afterOutput(['out-marker', 'LAYER1-READY\n']), [
        [{type: 'localCommandLines', lines: ['out-markerLAYER1-READY']}],
        false,
      ]);
    });

    it('#2598 (F-2109 AC-12): the output of a LocalCommand is cut at 100 lines, with one line saying so', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      for (let line = 1; line <= 105; line += 1) {
        client?.output(`line ${String(line)}\n`);
      }
      const sent = events
        .filter(
          event => (event as {type?: string}).type === 'localCommandLines',
        )
        .flatMap(event => (event as {lines: string[]}).lines);
      deepStrictEqual(
        [sent.length, sent[99], sent[100]],
        [101, 'line 100', LOCAL_COMMAND_DROPPED_LINE],
      );
    });

    it('F-2704 BR-5: the profile’s output is cut at 100 lines, with one line saying so and nothing after it', async () => {
      await send(1, {type: 'connect'});
      const client = spawner.started[0];
      client?.error(AUTHENTICATED);
      client?.error('debug1: Entering interactive session.\n');
      for (let line = 1; line <= 105; line += 1) {
        client?.output(`profile ${String(line)}\n`);
      }
      const sent = events
        .filter(event => (event as {type?: string}).type === 'profileLines')
        .flatMap(event => (event as {lines: string[]}).lines);
      deepStrictEqual(
        [sent.length, sent[99], sent[100]],
        [101, 'profile 100', LOCAL_COMMAND_DROPPED_LINE],
      );
    });

    it('F-2003 BR-8: a later ssh line reaches the windows once the connection is set up, in a batch of its own', async () => {
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      const before = sshEvents.length;
      spawner.started[0]?.error(
        'channel 3: open failed: administratively prohibited: open failed\n',
      );
      clock.advance(100);
      deepStrictEqual(
        [before, sshEvents.slice(before)],
        [
          before,
          [
            {
              type: 'sshLines',
              lines: [
                'channel 3: open failed: administratively prohibited: open failed',
              ],
            },
          ],
        ],
      );
    });

    it('connect-95: the session prelude is not written before ssh reports it is authenticated, and is written once after it', async () => {
      await send(1, {type: 'connect'});
      await settled();
      const before = spawner.started[0]?.inputText();
      spawner.started[0]?.error('debug1: Connecting to 192.0.2.10 port 22.\n');
      await settled();
      const stillBefore = spawner.started[0]?.inputText();
      authenticate(spawner.started[0]);
      authenticate(spawner.started[0]);
      await settled();
      deepStrictEqual(
        [before, stillBefore, spawner.started[0]?.inputText()],
        ['', '', 'P\n'],
      );
    });

    it("#5803: through a jump host, the session prelude waits for the target's login line, not the hop's", async () => {
      create({target: PROXIED_TARGET});
      handler.onLeasesChanged([1, 2]);
      await send(1, {type: 'connect'});
      await settled();
      spawner.started[0]?.error(HOP_AUTHENTICATED);
      await settled();
      const afterHop = spawner.started[0]?.inputText();
      spawner.started[0]?.error(PROXIED_AUTHENTICATED);
      await settled();
      deepStrictEqual([afterHop, spawner.started[0]?.inputText()], ['', 'P\n']);
    });

    it('F-2003 BR-6 item 6, connect-95: the lines that wait when ssh ends leave before the login failure, and a session that ends before ssh is authenticated is written nothing', async () => {
      await send(1, {type: 'connect'});
      spawner.started[0]?.error(
        'ssh: connect to host 127.0.0.1 port 1: Connection refused\n',
      );
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(
        [
          order.filter(type => type !== 'ownerChanged'),
          spawner.started[0]?.inputText(),
        ],
        [['sshLines', 'loginFailed'], ''],
      );
    });

    it('card ssh-38: authentication alone does not report the connection', async () => {
      await send(1, {type: 'connect'});
      spawner.started[0]?.error(
        'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".\n',
      );
      deepStrictEqual(eventTypes(), []);
    });

    it('refuses a connect once the connection is set up, and ignores the lines after it', async () => {
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      spawner.started[0]?.error('debug1: Entering interactive session.\n');
      const reply = await send(2, {type: 'connect'});
      deepStrictEqual(
        [reply, eventTypes()],
        [{type: 'refused', reason: 'alreadyConnected'}, ['connected']],
      );
    });

    it('keeps the login with the owner once the connection is set up', async () => {
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      handler.onLeasesChanged([2]);
      deepStrictEqual(eventTypes(), ['connected']);
    });
  });

  describe('a session whose host platform is unknown (#1835)', () => {
    const SESSION_ENTERED = 'debug1: Entering interactive session.\n';
    /** The connection's probe and hand-over line: its nonce is the first marker drawn. */
    const PROBE = platformProbeInput('m1');
    const HAND_OVER = probeHandOverLine('m1', 'POSIX-PROGRAM');
    const OPENING = {
      kind: 'detect',
      posix: {program: 'POSIX-PROGRAM', prelude: 'P\n', lead: '' as string},
      windows: {line: 'WINDOWS-LINE\n'},
    } as const;
    const RUN_REQUEST = {
      type: 'runScript',
      runId: 7,
      script: 'echo hello',
      environment: {},
      inputBase64: null,
      deadlineMilliseconds: 1000,
    } as const;

    /** The owner's connect, up to ssh's report that the login is done. */
    async function authenticated(opening = OPENING): Promise<void> {
      create({opening});
      handler.onLeasesChanged([1, 2]);
      events.length = 0;
      await send(1, {type: 'connect'});
      spawner.started[0]?.error(AUTHENTICATED);
      spawner.started[0]?.error(SESSION_ENTERED);
      await settled();
    }

    /** The owner's connect, alone, up to ssh's report that the login is done and before it enters the session. */
    async function loggedIn(): Promise<void> {
      create({opening: OPENING});
      handler.onLeasesChanged([1]);
      events.length = 0;
      await send(1, {type: 'connect'});
      spawner.started[0]?.error(AUTHENTICATED);
    }

    /**
     * What the opening wrote and the LocalCommand lines it told, once the owner's connect logged in, the host's output
     * `pieces` came, and only then ssh's line of the session.
     */
    async function outputFirst(
      pieces: readonly string[],
    ): Promise<[string | undefined, PlainData[]]> {
      await loggedIn();
      for (const piece of pieces) {
        spawner.started[0]?.output(piece);
      }
      spawner.started[0]?.error(SESSION_ENTERED);
      await settled();
      return [
        written(),
        events.filter(
          event => (event as {type: string}).type === 'localCommandLines',
        ),
      ];
    }

    function written(): string | undefined {
      return spawner.started[0]?.inputText();
    }

    it('F-2704 BR-5: a platform that is not known yet: the line the login shell writes before the probe’s answers is the profile’s and is sent for the log, and the probe is read as before', async () => {
      await authenticated();
      spawner.started[0]?.output('f2704-marker-line\n');
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-HOME-m1-/home/h\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      deepStrictEqual(
        [
          events.filter(event =>
            ['localCommandLines', 'profileLines'].includes(
              (event as {type?: string}).type ?? '',
            ),
          ),
          written()?.endsWith(HAND_OVER),
        ],
        [[{type: 'profileLines', lines: ['f2704-marker-line']}], true],
      );
    });

    it('#1835: the probe is written once ssh reports the login, and nothing before', async () => {
      create({opening: OPENING});
      handler.onLeasesChanged([1]);
      await send(1, {type: 'connect'});
      await settled();
      const before = written();
      spawner.started[0]?.error(AUTHENTICATED);
      await settled();
      deepStrictEqual([before, written()], ['', PROBE]);
    });

    it("#1835: Windows answers write the loop's line, the session frames its scripts for the PowerShell loop, and the record request tells windows", async () => {
      await authenticated();
      spawner.started[0]?.output(
        'C:\\>echo REMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-Windows_NT\r\n\r\nREMOTE-OSS-PROBE-m1-DONE\r\n',
      );
      await settled();
      const afterAnswers = written() ?? '';
      spawner.started[0]?.output('\nLAYER1-READY\n');
      void send(1, RUN_REQUEST);
      await settled();
      deepStrictEqual(
        [
          afterAnswers,
          eventTypes(),
          /^m2 [0-9]+ 0$/.test(
            (written() ?? '').slice(afterAnswers.length).split('\n')[0] ?? '',
          ),
          await send(2, {type: 'sharedRecord'}),
        ],
        [
          `${PROBE}WINDOWS-LINE\n`,
          ['connected'],
          true,
          {type: 'sharedRecord', record: null, detectedPlatform: 'windows'},
        ],
      );
    });

    for (const [shell, expected] of [
      ['/bin/bash', `${PROBE}LEAD\n${HAND_OVER}`],
      ['/bin/tcsh', `${PROBE}${HAND_OVER}`],
      ['/bin/mksh', `${PROBE}${HAND_OVER}`],
      ['', `${PROBE}${HAND_OVER}`],
    ] as const) {
      it(`#3574: the lead of the opening is written in front of the hand-over line of a bash login shell only: ${shell === '' ? 'no answer' : shell}`, async () => {
        await authenticated({
          ...OPENING,
          posix: {...OPENING.posix, lead: 'LEAD\n'},
        });
        spawner.started[0]?.output(
          `REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-HOME-m1-/home/h\n${shell === '' ? '' : `REMOTE-OSS-SHELL-m1-${shell}\n`}REMOTE-OSS-PROBE-m1-DONE\n`,
        );
        await settled();
        deepStrictEqual(written(), expected);
      });
    }

    it('#1835: POSIX answers write the hand-over line, the prelude only once the shell has printed the hand-over, then POSIX runs', async () => {
      await authenticated();
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-HOME-m1-/home/h\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      const handing = written();
      spawner.started[0]?.output('REMOTE-OSS-PROBE-m1-EXEC\n');
      await settled();
      const handed = written();
      spawner.started[0]?.output('LAYER1-READY\n');
      void send(1, RUN_REQUEST);
      await settled();
      deepStrictEqual(
        [
          handing,
          handed,
          (written() ?? '').slice(handed?.length).split('\n')[0],
          await send(2, {type: 'sharedRecord'}),
        ],
        [
          `${PROBE}${HAND_OVER}`,
          `${PROBE}${HAND_OVER}P\n`,
          "printf '%s%s\\n' 'm2:st' 'art'",
          {type: 'sharedRecord', record: null, detectedPlatform: 'posix'},
        ],
      );
    });

    it('F-2408 BR-4: a run with a session lock reaches the session shell as the guarded open of descriptor 9, written before the run, and a release run as the release commands', async () => {
      await authenticated();
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-HOME-m1-/home/h\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      spawner.started[0]?.output('REMOTE-OSS-PROBE-m1-EXEC\n');
      await settled();
      const handed = written() ?? '';
      spawner.started[0]?.output('LAYER1-READY\n');
      void send(1, {
        ...RUN_REQUEST,
        sessionLock: {path: '/tmp/lock', action: 'open'},
      });
      await settled();
      deepStrictEqual(
        (written() ?? '').slice(handed.length).split('\n').slice(0, 2),
        [
          "[ -n \"${REMOTE_OSS_LOCK_HELD:-}\" ] || { ( exec 9>>'/tmp/lock' ) 2>/dev/null && exec 9>>'/tmp/lock'; }",
          "printf '%s%s\\n' 'm2:st' 'art'",
        ],
      );
    });

    it("#1835: a hand-over line before the answers end writes no prelude, a line in front of it is the profile's, and the probe's lines are no LocalCommand's output", async () => {
      await authenticated();
      spawner.started[0]?.output(
        'banner\nREMOTE-OSS-PROBE-m1-EXEC\nREMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      deepStrictEqual(
        [written(), eventTypes()],
        [`${PROBE}${HAND_OVER}`, ['profileLines']],
      );
    });

    it("#2598 (F-2109 AC-12), #1835: what comes before ssh enters the session is a LocalCommand's output, and the host shell's lines after it are not", async () => {
      await loggedIn();
      spawner.started[0]?.output('out-marker\n');
      spawner.started[0]?.error(SESSION_ENTERED);
      spawner.started[0]?.output(
        'Windows PowerShell\r\nREMOTE-OSS-HOME-m1-C:\\Users\\x\r\nREMOTE-OSS-PROBE-m1-DONE\r\n',
      );
      await settled();
      deepStrictEqual(
        events.filter(
          event => (event as {type: string}).type === 'localCommandLines',
        ),
        [{type: 'localCommandLines', lines: ['out-marker']}],
      );
    });

    it("#2598 (F-2109 AC-12), #1835: a LocalCommand's last words with no line end are its own line once ssh enters the session, not part of the host's first line", async () => {
      await loggedIn();
      spawner.started[0]?.output('out-marker-tail');
      spawner.started[0]?.error(SESSION_ENTERED);
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      deepStrictEqual(
        [
          events.filter(
            event => (event as {type: string}).type === 'localCommandLines',
          ),
          written(),
        ],
        [
          [{type: 'localCommandLines', lines: ['out-marker-tail']}],
          `${PROBE}${HAND_OVER}`,
        ],
      );
    });

    it('#1835: lines a startup file could print, with no nonce or another one, never count, and the answers of this connection do', async () => {
      await authenticated();
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-Windows_NT\nREMOTE-OSS-HOME-C:\\Users\\x\nREMOTE-OSS-PROBE-DONE\nREMOTE-OSS-PROBE-ffff-DONE\nREMOTE-OSS-PROBE-m1-EXEC\n',
      );
      await settled();
      const forged = written();
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      deepStrictEqual([forged, written()], [PROBE, `${PROBE}${HAND_OVER}`]);
    });

    it("#1835: an answer of this connection's nonce that comes before ssh's line of the session shows the session was entered, and the answers are read", async () => {
      deepStrictEqual(
        await outputFirst([
          'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-DONE\n',
        ]),
        [`${PROBE}${HAND_OVER}`, []],
      );
    });

    it("#2598 (F-2109 AC-12), #1835: a LocalCommand's last words with no line end, then a cmd host's answers before ssh's line of the session, join only the probe's start line, and Windows is found", async () => {
      deepStrictEqual(
        await outputFirst([
          'out-marker-tail',
          'REMOTE-OSS-PROBE-m1-START\r\nREMOTE-OSS-PROBE-m1-Windows_NT\r\nREMOTE-OSS-PROBE-m1-DONE\r\n',
        ]),
        [
          `${PROBE}WINDOWS-LINE\n`,
          [
            {
              type: 'localCommandLines',
              lines: ['out-marker-tailREMOTE-OSS-PROBE-m1-START'],
            },
          ],
        ],
      );
    });

    it('F-2704 AC-13, #1835: a login shell that ends during the opening, with its own status, fails the login as one that ended at its startup, and is logged', async () => {
      await authenticated();
      spawner.started[0]?.exit(3);
      await settled();
      const detail =
        "the SSH session ended before the host reported its platform: the login shell's startup exited with status 3";
      deepStrictEqual(
        [events[0], logged],
        [
          {
            type: 'loginFailed',
            kind: 'unknown',
            hints: [],
            exitStatus: 3,
            detail,
          },
          [detail],
        ],
      );
    });

    it("#1835: ssh's own failure, status 255, during the opening is no login shell's end", async () => {
      await authenticated();
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(
        [(events[0] as {detail?: string}).detail, logged],
        [undefined, []],
      );
    });

    it("F-2704 AC-11: a POSIX shell whose startup file read the probe's first line is told to exit with status 1, with no hand-over, and the cause is logged", async () => {
      await authenticated();
      spawner.started[0]?.output(
        'REMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-HOME-m1-/home/h\nREMOTE-OSS-PROBE-m1-DONE\n',
      );
      await settled();
      const told = written();
      spawner.started[0]?.output('REMOTE-OSS-PROBE-m1-EXEC\nlater\n');
      await settled();
      deepStrictEqual(
        [told, written(), logged, eventTypes()],
        [
          `${PROBE}exit 1\n`,
          `${PROBE}exit 1\n`,
          [
            "the host's shell did not answer the first line of the platform check: its startup files may have read the connection's input",
          ],
          [],
        ],
      );
    });

    it("F-2704 AC-11, #2598 (F-2109 AC-12): a LocalCommand's last words joined to the first line's answer stay its own line, and the answer still counts", async () => {
      deepStrictEqual(
        await outputFirst([
          'out-marker-tail',
          'REMOTE-OSS-PROBE-m1-START\nREMOTE-OSS-PROBE-m1-%OS%\nREMOTE-OSS-PROBE-m1-DONE\n',
        ]),
        [
          `${PROBE}${HAND_OVER}`,
          [
            {
              type: 'localCommandLines',
              lines: ['out-marker-tailREMOTE-OSS-PROBE-m1-START'],
            },
          ],
        ],
      );
    });

    it('#1835: a session that ends before the answers end fails the login as any other, and is written nothing more', async () => {
      await authenticated();
      spawner.started[0]?.output('REMOTE-OSS-PROBE-m1-%OS%\n');
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(
        [written(), eventTypes()],
        [PROBE, ['loginFailed', 'ownerChanged']],
      );
    });
  });

  describe('a login that fails', () => {
    beforeEach(async () => {
      handler.onLeasesChanged([1, 2]);
      events.length = 0;
      await send(1, {type: 'connect'});
    });

    it('is classified, and the next window takes the login', async () => {
      spawner.started[0]?.error('dev@host: Permission denied (publickey).\r\n');
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(events, [
        {
          type: 'loginFailed',
          kind: 'authentication',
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
          exitStatus: 255,
        },
        {type: 'ownerChanged', owner: 2},
      ]);
    });

    it("connect-64: a refused login tells the windows ssh's exit status, and no lines", async () => {
      spawner.started[0]?.error(
        'ssh: connect to host 127.0.0.1 port 1: Connection refused\r\n',
      );
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(events[0], UNKNOWN_AFTER_255);
    });

    it('connect-64: an ssh that ended on a signal has a null exit status', async () => {
      spawner.started[0]?.exit(undefined);
      await settled();
      deepStrictEqual(events[0], {
        type: 'loginFailed',
        kind: 'unknown',
        hints: [],
        exitStatus: null,
      });
    });

    it('card ssh-38: a login shell that outlasted its bound fails the login as a timeout, and is logged', async () => {
      spawner.started[0]?.output('LAYER1-TIMEOUT 5\n');
      spawner.started[0]?.exit(124);
      await settled();
      deepStrictEqual(
        [events, logged],
        [
          [
            {
              type: 'loginFailed',
              kind: 'timeout',
              hints: [],
              exitStatus: 124,
              detail: 'the login shell did not finish its startup within 5 s',
            },
            {type: 'ownerChanged', owner: 2},
          ],
          ['the login shell did not finish its startup within 5 s'],
        ],
      );
    });

    it('#1835: with the platform known, a session that ends with its own status and no line of the bootstrap is no startup end: the bootstrap reports its own', async () => {
      spawner.started[0]?.exit(1);
      await settled();
      deepStrictEqual(
        [(events[0] as {detail?: string}).detail, logged],
        [undefined, []],
      );
    });

    it("card ssh-38: a login shell that ended by itself fails the login with no reason of ssh's, and is logged", async () => {
      spawner.started[0]?.output('LAYER1-EXITED 1\n');
      spawner.started[0]?.exit(1);
      await settled();
      deepStrictEqual(
        [events, logged],
        [
          [
            {
              type: 'loginFailed',
              kind: 'unknown',
              hints: [],
              exitStatus: 1,
              detail:
                "the SSH session ended before the host reported its platform: the login shell's startup exited with status 1",
            },
            {type: 'ownerChanged', owner: 2},
          ],
          [
            "the SSH session ended before the host reported its platform: the login shell's startup exited with status 1",
          ],
        ],
      );
    });

    it('card ssh-38: the bootstrap lines are never passed to the runs', () => {
      spawner.started[0]?.output('LAYER1-TIMEOUT 5\n');
      deepStrictEqual(eventTypes(), []);
    });

    it('lets the new owner connect again with a new ssh', async () => {
      spawner.started[0]?.exit(255);
      await settled();
      const reply = await send(2, {type: 'connect'});
      deepStrictEqual([reply, spawner.started.length], [{type: 'accepted'}, 2]);
    });

    it('is a timeout when the wait runs out, and ssh is ended', async () => {
      clock.advance(11999);
      const early = wasKilled();
      clock.advance(1);
      await settled();
      deepStrictEqual(
        [early, wasKilled(), (events[0] as {kind: string}).kind],
        [false, true, 'timeout'],
      );
    });

    it('keeps the kind the text gives when the wait ran out on a known failure', async () => {
      spawner.started[0]?.error(
        'ssh: Could not resolve hostname h: Name or service not known\n',
      );
      clock.advance(12000);
      await settled();
      strictEqual((events[0] as {kind: string}).kind, 'unreachable');
    });

    it("F-2105 AC-17: a timeout text only in ssh's debug lines of an earlier attempt leaves the run a timeout with no reason when the wait runs out", async () => {
      spawner.started[0]?.error(
        'debug1: connect to address 192.0.2.1 port 22: Connection timed out\n',
      );
      clock.advance(12000);
      await settled();
      const event = events[0] as {kind: string; reason?: unknown};
      deepStrictEqual([event.kind, event.reason], ['timeout', undefined]);
    });

    it('ADR-0010: classifies only the lines before authentication, so remote text after it changes nothing', async () => {
      spawner.started[0]?.error(
        'Authenticated to h ([10.0.0.1]:22) using "publickey".\n',
      );
      spawner.started[0]?.error(
        'curl: (28) Connection timed out after 5001 milliseconds\n',
      );
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(events[0], UNKNOWN_AFTER_255);
    });

    it('reads the last line of ssh when it ended without a line end', async () => {
      spawner.started[0]?.error('dev@host: Permission denied (password).');
      spawner.started[0]?.exit(255);
      await settled();
      strictEqual((events[0] as {kind: string}).kind, 'authentication');
    });

    it('does not time out after the setup report', () => {
      authenticate(spawner.started[0]);
      clock.advance(60000);
      deepStrictEqual(
        [spawner.started[0]?.killed, eventTypes()],
        [false, ['connected']],
      );
    });
  });

  describe('ssh that cannot start', () => {
    it('is told to the windows as a failed start, and logged', async () => {
      spawner = new ScriptedSpawner(startError('ENOENT', 'spawn ssh ENOENT'));
      create();
      handler.onLeasesChanged([1, 2]);
      events.length = 0;
      const reply = await send(1, {type: 'connect'});
      deepStrictEqual(
        [reply, events, logged],
        [
          {type: 'accepted'},
          [
            {
              type: 'spawnFailed',
              cause: 'clientVanished',
              detail: 'spawn ssh ENOENT',
            },
            {type: 'ownerChanged', owner: 2},
          ],
          ['ssh did not start: clientVanished'],
        ],
      );
    });
  });

  describe('a connection that was set up', () => {
    beforeEach(async () => {
      handler.onLeasesChanged([1]);
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      events.length = 0;
    });

    it('tells the windows when ssh ends, and ends the helper', async () => {
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual([events, stops], [[{type: 'transportLost'}], 1]);
    });
  });

  describe('kill', () => {
    beforeEach(() => {
      handler.onLeasesChanged([1]);
      events.length = 0;
    });

    it('ends ssh and the helper without an event, also while the login is under way', async () => {
      await send(1, {type: 'connect'});
      const reply = await send(1, {type: 'kill'});
      await settled();
      deepStrictEqual(
        [reply, wasKilled(), events, stops],
        [{type: 'accepted'}, true, [], 1],
      );
    });

    it('ends ssh without a lost-connection event after the connection was set up', async () => {
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      events.length = 0;
      await send(1, {type: 'kill'});
      await settled();
      deepStrictEqual([events, stops], [[], 1]);
    });

    it('ends the helper when nothing runs', async () => {
      const reply = await send(1, {type: 'kill'});
      deepStrictEqual([reply, events, stops], [{type: 'accepted'}, [], 1]);
    });

    it('ends an ssh that started after the kill', async () => {
      let start: (() => void) | undefined;
      const slow = new ScriptedSpawner(() => undefined);
      create({
        spawner: specification =>
          new Promise((resolve, reject) => {
            start = () => {
              slow.spawn(specification).then(resolve, reject);
            };
          }),
      });
      handler.onLeasesChanged([1]);
      events.length = 0;
      const connecting = send(1, {type: 'connect'});
      await send(1, {type: 'kill'});
      start?.();
      await connecting;
      deepStrictEqual([slow.started[0]?.killed, events, stops], [true, [], 1]);
    });
  });

  describe('the questions of ssh', () => {
    const QUESTION = "dev@h.invalid's password: ";
    let port: FakeEndpointPort;
    let program: {
      connection: EndpointConnection;
      received: unknown[];
      closed: boolean;
    };

    /** The askpass program asks `text` over the askpass endpoint. */
    async function askQuestion(text = QUESTION): Promise<typeof program> {
      program = {
        connection: await port.connect(ASKPASS_ENDPOINT),
        received: [],
        closed: false,
      };
      program.connection.onMessage(message => program.received.push(message));
      program.connection.onClose(() => {
        program.closed = true;
      });
      program.connection.send({type: 'ask', nonce: ASKPASS_NONCE, text});
      await settled();
      return program;
    }

    beforeEach(async () => {
      port = new FakeEndpointPort();
      await port.listen(ASKPASS_ENDPOINT, connection => {
        handler.acceptAskpass(connection);
      });
      handler.onLeasesChanged([1, 2]);
      await send(1, {type: 'connect'});
      events.length = 0;
    });

    it('goes to the windows as a prompt', async () => {
      await askQuestion();
      deepStrictEqual(events, [
        {type: 'prompt', promptId: 1, surface: 'maskedInput', text: QUESTION},
      ]);
    });

    it('F-2003 BR-6 item 7: ssh’s lines from before a question reach the windows before the question', async () => {
      spawner.started[0]?.error('Authenticating to h.invalid:22\n');
      await askQuestion();
      deepStrictEqual(
        order.filter(type => type !== 'ownerChanged'),
        ['sshLines', 'prompt'],
      );
    });

    it('F-2003 BR-6 item 7: a line ssh writes while the question is open reaches the windows before the question closes', async () => {
      await askQuestion();
      spawner.started[0]?.error('Permission denied, please try again.\n');
      await send(1, {type: 'answer', promptId: 1, text: 'secret'});
      deepStrictEqual(
        order.filter(type => type !== 'ownerChanged'),
        ['prompt', 'sshLines', 'promptClosed'],
      );
    });

    it('F-2003 BR-6 item 7: a question that ssh drops closes after the lines that came before it', async () => {
      await askQuestion();
      spawner.started[0]?.error('Connection closed\n');
      program.connection.close();
      await settled();
      deepStrictEqual(
        order.filter(type => type !== 'ownerChanged'),
        ['prompt', 'sshLines', 'promptClosed'],
      );
    });

    it("passes the first window's answer to ssh and closes the question for the others", async () => {
      await askQuestion();
      const reply = await send(2, {
        type: 'answer',
        promptId: 1,
        text: 'secret',
      });
      await settled();
      deepStrictEqual(
        [reply, program.received, events.slice(1)],
        [
          {type: 'answered', accepted: true},
          [{type: 'answer', text: 'secret'}],
          [{type: 'promptClosed', promptId: 1}],
        ],
      );
    });

    it('refuses a second answer to the same question', async () => {
      await askQuestion();
      await send(1, {type: 'answer', promptId: 1, text: 'first'});
      deepStrictEqual(
        await send(2, {type: 'answer', promptId: 1, text: 'second'}),
        {type: 'answered', accepted: false},
      );
    });

    it('closes the question when ssh drops it', async () => {
      await askQuestion();
      program.connection.close();
      await settled();
      deepStrictEqual(events.slice(1), [{type: 'promptClosed', promptId: 1}]);
    });

    it('stops the connect wait while a question is open', async () => {
      await askQuestion();
      clock.advance(60000);
      deepStrictEqual(wasKilled(), false);
    });

    it('starts the whole connect wait over once the question is answered', async () => {
      await askQuestion();
      clock.advance(60000);
      await send(1, {type: 'answer', promptId: 1, text: 'secret'});
      clock.advance(11999);
      const early = wasKilled();
      clock.advance(1);
      deepStrictEqual([early, wasKilled()], [false, true]);
    });

    it('resumes the connect wait when ssh drops the question', async () => {
      await askQuestion();
      program.connection.close();
      await settled();
      clock.advance(12000);
      deepStrictEqual(wasKilled(), true);
    });

    it('F-2102 AC-9: shows the open questions to a window as it asks to connect, before its answer, and to no window as one joins or leaves', async () => {
      await askQuestion();
      handler.onLeasesChanged([1, 2, 3]);
      handler.onLeasesChanged([1, 2]);
      const asking = send(2, {type: 'connect'});
      const toldBeforeAnswer = notices.map(
        notice => (notice as {type: string}).type,
      );
      deepStrictEqual(
        [toldBeforeAnswer, await asking, eventTypes()],
        [
          ['prompt'],
          {type: 'refused', reason: 'alreadyConnecting'},
          ['prompt'],
        ],
      );
    });

    it('F-2102 AC-9: tells a window the open questions each time it asks to connect', async () => {
      await askQuestion();
      const replies = [
        await send(2, {type: 'connect'}),
        await send(2, {type: 'connect'}),
      ];
      deepStrictEqual(
        [notices.map(notice => (notice as {type: string}).type), replies],
        [
          ['prompt', 'prompt'],
          [
            {type: 'refused', reason: 'alreadyConnecting'},
            {type: 'refused', reason: 'alreadyConnecting'},
          ],
        ],
      );
    });

    it('F-2102 AC-27: a refuse from the waiting window closes nothing, and the owner still answers', async () => {
      const asked = await askQuestion();
      const refused = await send(2, {type: 'refuse', promptId: 1});
      const openAfter = asked.closed;
      const answered = await send(1, {
        type: 'answer',
        promptId: 1,
        text: 'secret',
      });
      await settled();
      deepStrictEqual(
        [refused, openAfter, answered, asked.received, eventTypes()],
        [
          {type: 'questionRefused', accepted: false},
          false,
          {type: 'answered', accepted: true},
          [{type: 'answer', text: 'secret'}],
          ['prompt', 'promptClosed'],
        ],
      );
    });

    it('F-2102 AC-36: a waiting window that leaves leaves the owner’s question open, and the owner still answers', async () => {
      const asked = await askQuestion();
      handler.onLeasesChanged([1]);
      const answered = await send(1, {
        type: 'answer',
        promptId: 1,
        text: 'secret',
      });
      await settled();
      deepStrictEqual(
        [answered, asked.closed, asked.received, eventTypes()],
        [
          {type: 'answered', accepted: true},
          true,
          [{type: 'answer', text: 'secret'}],
          ['prompt', 'promptClosed'],
        ],
      );
    });

    it('closes the open question before the login is reported failed', async () => {
      await askQuestion();
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(
        events.slice(1, 3).map(event => (event as {type: string}).type),
        ['promptClosed', 'loginFailed'],
      );
    });

    it('closes the connection of the program when the login ends', async () => {
      await askQuestion();
      let closed = false;
      program.connection.onClose(() => {
        closed = true;
      });
      spawner.started[0]?.exit(255);
      await settled();
      deepStrictEqual(closed, true);
    });

    it('closes the open question when the server is killed', async () => {
      await askQuestion();
      await send(1, {type: 'kill'});
      deepStrictEqual(
        events.slice(1).map(event => (event as {type: string}).type),
        ['promptClosed'],
      );
    });

    it('ignores a question whose program does not know the nonce', async () => {
      const stranger = await port.connect(ASKPASS_ENDPOINT);
      stranger.send({type: 'ask', nonce: 'other', text: QUESTION});
      await settled();
      deepStrictEqual(events, []);
    });
    it("closes the owner's question on its refuse, with the promptClosed", async () => {
      const asked = await askQuestion();
      const reply = await send(1, {type: 'refuse', promptId: 1});
      deepStrictEqual(
        [reply, asked.closed, eventTypes()],
        [
          {type: 'questionRefused', accepted: true},
          true,
          ['prompt', 'promptClosed'],
        ],
      );
    });

    it('refuses a question that is not open', async () => {
      const asked = await askQuestion();
      const first = await send(1, {type: 'refuse', promptId: 1});
      const second = await send(1, {type: 'refuse', promptId: 2});
      deepStrictEqual(
        [first, second, asked.closed, eventTypes()],
        [
          {type: 'questionRefused', accepted: true},
          {type: 'questionRefused', accepted: false},
          true,
          ['prompt', 'promptClosed'],
        ],
      );
    });

    it('keeps the rest of the refused run silent: no prompt, the program closes at once', async () => {
      const first = await askQuestion();
      await send(1, {type: 'refuse', promptId: 1});
      const second = await askQuestion();
      deepStrictEqual(
        [first.closed, second.closed, eventTypes()],
        [true, true, ['prompt', 'promptClosed']],
      );
    });

    it('asks a new run after the run the refusal belonged to has failed', async () => {
      const first = await askQuestion();
      await send(1, {type: 'refuse', promptId: 1});
      spawner.started[0]?.exit(255);
      await settled();
      await send(2, {type: 'connect'});
      const second = await askQuestion('a second question');
      deepStrictEqual(
        [first.closed, second.closed, events.at(-1)],
        [
          true,
          false,
          {
            type: 'prompt',
            promptId: 2,
            surface: 'maskedInput',
            text: 'a second question',
          },
        ],
      );
    });

    it('answers the refuse of a window that is not the owner, and keeps the question open', async () => {
      const asked = await askQuestion();
      const reply = await send(2, {type: 'refuse', promptId: 1});
      deepStrictEqual(
        [reply, asked.closed, eventTypes()],
        [{type: 'questionRefused', accepted: false}, false, ['prompt']],
      );
    });

    it('refuses an answer that comes after the refuse of its question', async () => {
      const asked = await askQuestion();
      await send(1, {type: 'refuse', promptId: 1});
      const reply = await send(1, {type: 'answer', promptId: 1, text: 'late'});
      deepStrictEqual(
        [reply, asked.closed, eventTypes()],
        [{type: 'answered', accepted: false}, true, ['prompt', 'promptClosed']],
      );
    });
  });

  describe('scripts on the session', () => {
    const RUN_REQUEST = {
      type: 'runScript',
      runId: 7,
      script: 'echo hello',
      environment: {},
      inputBase64: null,
      deadlineMilliseconds: 1000,
    } as const;

    it('are refused before the connection is set up', async () => {
      handler.onLeasesChanged([1]);
      deepStrictEqual(await send(1, RUN_REQUEST), {
        type: 'scriptFailed',
        reason: 'notConnected',
        detail: 'the connection is not set up',
      });
    });

    it('are written to the standard input of the ssh session after the session prelude', async () => {
      await connected();
      void send(1, RUN_REQUEST);
      await settled();
      deepStrictEqual(
        spawner.started[0]?.inputText(),
        "P\nprintf '%s%s\\n' 'm1:st' 'art'\nsh -c 'echo hello' 9>&- </dev/null\nprintf '%s%s %s\\n' 'm1:e' 'nd' \"$?\"\n",
      );
    });

    it('#443: the session prelude is written once, however many runs follow', async () => {
      await connected();
      void send(1, RUN_REQUEST);
      await settled();
      spawner.started[0]?.output('m1:start\nhello\nm1:end 0\n');
      await settled();
      void send(1, {...RUN_REQUEST, runId: 8});
      await settled();
      deepStrictEqual(
        (spawner.started[0]?.inputText() ?? '').split('P\n').length - 1,
        1,
      );
    });

    it('send their lines to the asking lease alone, and end with the exit status', async () => {
      await connected();
      const reply = send(1, RUN_REQUEST);
      await settled();
      spawner.started[0]?.output('motd\nm1:start\nhello\nm1:end 4\n');
      deepStrictEqual(
        [await reply, notices, events],
        [
          {type: 'scriptEnded', status: 4},
          [{type: 'scriptLine', runId: 7, line: 'hello'}],
          [],
        ],
      );
    });

    it('fail as a closed channel, and the windows hear of the lost connection, when ssh ends during a run', async () => {
      await connected();
      const reply = send(1, RUN_REQUEST);
      await settled();
      spawner.started[0]?.exit(255);
      deepStrictEqual(
        [await reply, eventTypes()],
        [
          {
            type: 'scriptFailed',
            reason: 'channelClosed',
            detail: 'the session ended',
          },
          ['transportLost'],
        ],
      );
    });

    it('fail as a timeout, and end the session, when the script does not end in time', async () => {
      await connected();
      const reply = send(1, RUN_REQUEST);
      await settled();
      clock.advance(1000);
      deepStrictEqual(
        [await reply, wasKilled()],
        [
          {
            type: 'scriptFailed',
            reason: 'timeout',
            detail: 'no end within 1000 ms',
          },
          true,
        ],
      );
    });

    it('wait for the one before them', async () => {
      await connected();
      void send(1, RUN_REQUEST);
      void send(2, {...RUN_REQUEST, runId: 8});
      await settled();
      const text = spawner.started[0]?.inputText() ?? '';
      deepStrictEqual(
        [text.includes('m1:st'), text.includes('m2:st')],
        [true, false],
      );
    });
  });

  describe('checkSession (card #2751)', () => {
    const CHECK = {type: 'checkSession'} as const;

    it('F-2505 AC-25: finds no session to answer before the connection is set up, asks no probe and ends nothing', async () => {
      handler.onLeasesChanged([1]);
      deepStrictEqual(
        [await send(1, CHECK), probes, wasKilled(), stops],
        [{type: 'sessionChecked', alive: false}, [], false, 0],
      );
    });

    it('F-2505 AC-25: asks the forward for a connect to the host’s own sshd within three seconds and writes nothing to the session', async () => {
      await connected();
      deepStrictEqual(
        [
          await send(1, CHECK),
          probes,
          (spawner.started[0]?.inputText() ?? '').includes('m1:st'),
          wasKilled(),
          events,
        ],
        [
          {type: 'sessionChecked', alive: true},
          [{socksPort: 41000, targetPort: 22, deadlineMilliseconds: 3000}],
          false,
          false,
          [],
        ],
      );
    });

    it('F-2505 AC-25: a session that stays silent is ended after three seconds, every lease is told its transport is lost and the helper stays', async () => {
      await connected();
      probeScript.answers = false;
      const reply = send(2, CHECK);
      await settled();
      clock.advance(3000);
      deepStrictEqual(
        [await reply, wasKilled(), eventTypes(), stops],
        [
          {type: 'sessionChecked', alive: false},
          true,
          ['transportLost', 'ownerChanged'],
          0,
        ],
      );
    });

    it('F-2505 AC-25: lets the next connect start a fresh session on the same helper after the session ended', async () => {
      await connected();
      probeScript.answers = false;
      const reply = send(1, CHECK);
      await settled();
      clock.advance(3000);
      await reply;
      deepStrictEqual(
        [await send(1, {type: 'connect'}), spawner.started.length],
        [{type: 'accepted'}, 2],
      );
    });

    it('F-2505 AC-25: shares one probe among checks that come while it runs', async () => {
      await connected();
      probeScript.answers = false;
      const first = send(1, CHECK);
      const second = send(2, CHECK);
      await settled();
      clock.advance(3000);
      deepStrictEqual(
        [[await first, await second], probes.length],
        [
          [
            {type: 'sessionChecked', alive: false},
            {type: 'sessionChecked', alive: false},
          ],
          1,
        ],
      );
    });

    it('F-2505 AC-25: answers while another window’s run is on the session, since it does not wait for the run', async () => {
      await connected();
      const running = send(1, {
        type: 'runScript',
        runId: 7,
        script: 'tar x',
        environment: {},
        inputBase64: null,
        deadlineMilliseconds: 600000,
      });
      await settled();
      const reply = await send(2, CHECK);
      let ended = false;
      void running.then(() => {
        ended = true;
      });
      await settled();
      deepStrictEqual(
        [reply, ended],
        [{type: 'sessionChecked', alive: true}, false],
      );
    });
  });

  describe('close', () => {
    it('ends ssh without an event when the helper ends', async () => {
      handler.onLeasesChanged([1]);
      await send(1, {type: 'connect'});
      events.length = 0;
      handler.close();
      await settled();
      deepStrictEqual([wasKilled(), events], [true, []]);
    });

    it('is harmless when nothing runs', () => {
      handler.close();
      deepStrictEqual(events, []);
    });
  });

  describe('the shared record', () => {
    it('is empty before one is set', async () => {
      deepStrictEqual(await send(1, {type: 'sharedRecord'}), {
        type: 'sharedRecord',
        record: null,
        detectedPlatform: null,
      });
    });

    it('cannot be set before the connection is set up', async () => {
      handler.onLeasesChanged([1]);
      await rejects(
        send(1, {type: 'setSharedRecord', record: RECORD}),
        /not set up/,
      );
    });

    it('is kept in memory once set, and given to a later window', async () => {
      handler.onLeasesChanged([1]);
      await send(1, {type: 'connect'});
      authenticate(spawner.started[0]);
      const stored = await send(1, {type: 'setSharedRecord', record: RECORD});
      const shared = await send(2, {type: 'sharedRecord'});
      deepStrictEqual(
        [stored, shared],
        [
          {type: 'accepted'},
          {type: 'sharedRecord', record: RECORD, detectedPlatform: null},
        ],
      );
    });
  });

  describe('the program the connection shares (ruling-3028-shared-cli)', () => {
    const SHARED_PROGRAM = {
      port: 31545,
      controlToken: 'control-token',
      connectionToken: 'server-token',
      stopScript: 'stop it',
    };

    /** The record the connection gives a later window. */
    async function sharedRecord(): Promise<unknown> {
      return ((await send(2, {type: 'sharedRecord'})) as {record: unknown})
        .record;
    }

    /** Runs the end action with a program shared, and lets `session` answer the stop before it ends. */
    async function endedWith(
      session: (started: FakeClientProcess) => void,
    ): Promise<void> {
      await connected();
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, sharedCli: SHARED_PROGRAM},
      });
      const ended = handler.runAction('stopSharedCli');
      await settled();
      const started = spawner.started[0];
      if (started !== undefined) {
        session(started);
      }
      await ended;
    }

    it("keeps the record's program when a window stores a record without one, and takes a new one an earlier window stores, which names nothing it replaces", async () => {
      await connected();
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, sharedCli: SHARED_PROGRAM},
      });
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, remotePort: 41002},
      });
      const kept = await sharedRecord();
      const other = {...SHARED_PROGRAM, port: 31546};
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, sharedCli: other},
      });
      deepStrictEqual(
        [kept, await sharedRecord()],
        [
          {...RECORD, remotePort: 41002, sharedCli: SHARED_PROGRAM},
          {...RECORD, sharedCli: other},
        ],
      );
    });

    /** The connection's reply to a record naming `program` in place of `replacing`, after one naming `first`. */
    async function offered(
      first: typeof SHARED_PROGRAM | undefined,
      program: typeof SHARED_PROGRAM,
      replacing: string | null,
    ): Promise<unknown> {
      await connected();
      if (first !== undefined) {
        await send(1, {
          type: 'setSharedRecord',
          record: {...RECORD, sharedCli: first},
          replacing: null,
        });
      }
      return send(2, {
        type: 'setSharedRecord',
        record: {...RECORD, remotePort: 41002, sharedCli: program},
        replacing,
      });
    }

    const OTHER_PROGRAM = {
      ...SHARED_PROGRAM,
      port: 31546,
      controlToken: 'other-token',
    };

    it('ruling-3305-shared-cli-cas: a program offered in place of none, while the connection shares one, is kept out, and the reply names the one it keeps', async () => {
      const reply = await offered(SHARED_PROGRAM, OTHER_PROGRAM, null);
      deepStrictEqual(
        [reply, await sharedRecord()],
        [
          {type: 'sharedCliKept', sharedCli: SHARED_PROGRAM},
          {...RECORD, sharedCli: SHARED_PROGRAM},
        ],
      );
    });

    it('ruling-3305-shared-cli-cas: a program offered in place of one the connection no longer shares is kept out too', async () => {
      const reply = await offered(SHARED_PROGRAM, OTHER_PROGRAM, 'old-token');
      deepStrictEqual(reply, {
        type: 'sharedCliKept',
        sharedCli: SHARED_PROGRAM,
      });
    });

    it('ruling-3305-shared-cli-cas: a program offered in place of the one the connection shares replaces it', async () => {
      const reply = await offered(
        SHARED_PROGRAM,
        OTHER_PROGRAM,
        SHARED_PROGRAM.controlToken,
      );
      deepStrictEqual(
        [reply, await sharedRecord()],
        [
          {type: 'accepted'},
          {...RECORD, remotePort: 41002, sharedCli: OTHER_PROGRAM},
        ],
      );
    });

    it('ruling-3305-shared-cli-cas: a program offered in place of one, when the connection shares none, is taken', async () => {
      const reply = await offered(undefined, OTHER_PROGRAM, 'old-token');
      deepStrictEqual(
        [reply, await sharedRecord()],
        [
          {type: 'accepted'},
          {...RECORD, remotePort: 41002, sharedCli: OTHER_PROGRAM},
        ],
      );
    });

    it('at the end runs the stop script over the session, and forgets the program', async () => {
      await endedWith(started => {
        started.output('m1:start\nm1:end 0\n');
      });
      deepStrictEqual(
        [
          spawner.started[0]?.inputText().includes("sh -c 'stop it'"),
          await sharedRecord(),
          logged.filter(line => line.includes('shared CLI')),
        ],
        [true, RECORD, []],
      );
    });

    it('logs a stop that fails, by its status', async () => {
      await endedWith(started => {
        started.output('m1:start\nm1:end 3\n');
      });
      deepStrictEqual(
        logged.filter(line => line.includes('shared CLI')),
        ['the shared CLI was not stopped: status 3'],
      );
    });

    it('logs a stop the session ends under, by its reason', async () => {
      await endedWith(started => {
        started.exit(255);
      });
      deepStrictEqual(
        logged.filter(line => line.includes('shared CLI')),
        ['the shared CLI was not stopped: channelClosed'],
      );
    });

    it('runs nothing at the end once a session check has ended the session, though the record names a program', async () => {
      await connected();
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, sharedCli: SHARED_PROGRAM},
      });
      probeScript.answers = false;
      const checked = send(1, {type: 'checkSession'});
      await settled();
      clock.advance(3000);
      await checked;
      await handler.runAction('stopSharedCli');
      deepStrictEqual(
        [
          spawner.started[0]?.inputText().includes("sh -c 'stop it'"),
          logged.filter(line => line.includes('shared CLI')),
        ],
        [false, []],
      );
    });

    it('gives the stop its own bound: a stop the session never answers ends as a timeout once that bound has passed', async () => {
      await connected();
      await send(1, {
        type: 'setSharedRecord',
        record: {...RECORD, sharedCli: SHARED_PROGRAM},
      });
      const ended = handler.runAction('stopSharedCli');
      await settled();
      clock.advance(SHARED_CLI_STOP_MILLISECONDS - 1);
      await settled();
      const early = logged.filter(line => line.includes('shared CLI'));
      clock.advance(1);
      await ended;
      deepStrictEqual(
        [early, logged.filter(line => line.includes('shared CLI'))],
        [[], ['the shared CLI was not stopped: timeout']],
      );
    });

    it('runs nothing at the end when no program is shared, or when the session is gone', async () => {
      await connected();
      await send(1, {type: 'setSharedRecord', record: RECORD});
      const before = spawner.started[0]?.inputText();
      await handler.runAction('stopSharedCli');
      const unshared = spawner.started[0]?.inputText() === before;
      create();
      await handler.runAction('stopSharedCli');
      deepStrictEqual([unshared, spawner.started.length], [true, 1]);
    });
  });

  describe('other requests', () => {
    it('answers no question, since none is open', async () => {
      deepStrictEqual(await send(1, {type: 'answer', promptId: 1, text: 'x'}), {
        type: 'answered',
        accepted: false,
      });
    });

    it('fails a body that is no request', async () => {
      await rejects(send(1, {type: 'dance'}), /not a connection request/);
    });

    it('runs no end action it does not know', async () => {
      await handler.runAction('dance');
    });
  });
});
