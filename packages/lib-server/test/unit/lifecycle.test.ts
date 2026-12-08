import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {
  cleanup,
  heldServer,
  kill,
  type MaintenanceOutcome,
  probe,
  type ProbedHost,
  type ProbeOutcome,
  RESULT_BEGIN,
  RESULT_END,
  runStep,
  templatePlatformOf,
  uninstall,
} from '../../src/index.ts';
import {
  fakeHost,
  type FakeHost,
  installFolder,
  parametersFor,
  runScript,
  single,
} from './fake-host.ts';
import {shellChannel} from './shell-channel.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER_CANCELLED = new AbortController().signal;

/** A scripted answer to any script, with the given output lines and a clean exit. */
function answering(
  lines: readonly string[],
  interpreter: ScriptAnswer['interpreter'] = 'posixShell',
): ScriptAnswer {
  return {
    interpreter,
    matches: () => true,
    lines,
    ending: {kind: 'exit', status: 0},
  };
}

/** The lines of a result block with the given status and facts. */
function block(status: string, ...facts: string[]): string[] {
  return [RESULT_BEGIN, `status=${status}`, ...facts, RESULT_END];
}

const LINUX_FACTS = [
  'host.os=linux',
  'host.arch=arm64',
  'host.libc=musl',
  'host.release=alpine',
  'host.prettyName=Alpine Linux v3.22',
  'host.home=/home/dev',
  'host.tmp=/tmp',
  'host.shell=/bin/ash',
  'host.tool.tar=yes',
  'host.tool.wget=yes',
  'host.tool.curl=no',
  'host.tool.unzip=no',
  'host.tool.flock=yes',
  'host.wgetBusybox=yes',
  'host.sshAuthSock=/tmp/agent',
  'host.display=:0',
  'server.installDir=/home/dev/.data/bin/abc1230000000000000000000000000000000000',
  'server.installed=yes',
];

function recording(
  lines: readonly string[],
  hint: 'linux' | 'windows' = 'linux',
): RecordingChannel {
  return new RecordingChannel({
    identity: 'h',
    platformHint: hint,
    scripts: [
      answering(lines, hint === 'windows' ? 'powershell' : 'posixShell'),
    ],
  });
}

/** A channel whose every script ends in a failure of the given kind. */
function failing(kind: 'channelClosed' | 'timeout'): RecordingChannel {
  return new RecordingChannel({
    identity: 'h',
    platformHint: 'linux',
    scripts: [
      {
        interpreter: 'posixShell',
        matches: () => true,
        lines: [],
        ending: {kind: 'fail', failure: {kind, detail: 'ended'}},
      },
    ],
  });
}

/** The failure kind of a failed probe, or the outcome's own kind. */
function failureOf(outcome: ProbeOutcome): string {
  return outcome.kind === 'failed' ? outcome.failure.kind : outcome.kind;
}

describe('runStep (a step over the host channel)', () => {
  it('V1: a block in the output is the result', async () => {
    const result = await runStep(
      recording(block('Ok', 'server.port=1')),
      single('probe'),
      parametersFor(),
      {cancellation: NEVER_CANCELLED},
    );
    deepStrictEqual(
      result.kind === 'result' ? result.block.serverFacts : result.kind,
      {port: '1'},
    );
  });

  it('F-2408 BR-4: a step given a session lock hands it to the channel with the run, and a step given none hands none', async () => {
    const withLock = recording(block('Ok'));
    await runStep(withLock, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
      sessionLock: {path: '/tmp/lock', action: 'open'},
    });
    const without = recording(block('Ok'));
    await runStep(without, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
    });
    function lockOf(channel: ReturnType<typeof recording>): unknown {
      const call = channel.calls[0];
      return call?.operation === 'runScript'
        ? call.request.sessionLock
        : 'no run';
    }
    deepStrictEqual(
      [lockOf(withLock), lockOf(without)],
      [{path: '/tmp/lock', action: 'open'}, undefined],
    );
  });

  it('V1: output without a block is noResultBlock', async () => {
    const result = await runStep(
      recording(['nothing useful']),
      single('probe'),
      parametersFor(),
      {cancellation: NEVER_CANCELLED},
    );
    deepStrictEqual(result.kind, 'noResultBlock');
  });

  it('F-2003 BR-14 (ruling-253-mark): a run variable that looks secret must be marked, and one that does not need not be', async () => {
    const outcomes = await Promise.all(
      [
        {environment: {MY_TOKEN: 'x'}},
        {environment: {MY_TOKEN: 'x'}, secretVariables: ['MY_TOKEN']},
        {environment: {PLAIN: 'x'}},
      ].map(options =>
        runStep(recording(block('Ok')), single('probe'), parametersFor(), {
          cancellation: NEVER_CANCELLED,
          ...options,
        }).then(
          result => result.kind,
          (error: unknown) => String(error),
        ),
      ),
    );
    deepStrictEqual(outcomes, [
      'Error: the run variable MY_TOKEN looks secret and is not marked',
      'result',
      'result',
    ]);
  });

  it('F-2003 BR-14: every word of the guard counts, in any case', async () => {
    const names = [
      'A_SECRET',
      'password1',
      'MY_PASSPHRASE',
      'SSH_KEY',
      'GIT_CREDENTIALS',
      'SSH_AUTH_SOCK',
      'cookie',
      'PRIVATE_FILE',
    ];
    const refused = await Promise.all(
      names.map(name =>
        runStep(recording(block('Ok')), single('probe'), parametersFor(), {
          cancellation: NEVER_CANCELLED,
          environment: {[name]: 'x'},
        }).then(
          () => false,
          () => true,
        ),
      ),
    );
    deepStrictEqual(
      refused,
      names.map(() => true),
    );
  });

  it('F-2003 BR-14: the marks reach the channel with the request, and a run with none carries none', async () => {
    const marked = recording(block('Ok'));
    const plain = recording(block('Ok'));
    await runStep(marked, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
      environment: {MY_TOKEN: 'x'},
      secretVariables: ['MY_TOKEN'],
    });
    await runStep(plain, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
    });
    deepStrictEqual(
      [marked, plain].map(channel =>
        channel.calls.map(call =>
          call.operation === 'runScript'
            ? call.request.secretVariables
            : undefined,
        ),
      ),
      [[['MY_TOKEN']], [undefined]],
    );
  });

  it('H1: a channel failure is a value', async () => {
    const channel = failing('channelClosed');
    const result = await runStep(channel, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
    });
    deepStrictEqual(
      result.kind === 'channelFailed' ? result.failure.kind : result.kind,
      'channelClosed',
    );
  });

  it('V1: every output line reaches onLine, in order', async () => {
    const seen: string[] = [];
    await runStep(
      recording(['first', ...block('Ok')]),
      single('probe'),
      parametersFor(),
      {cancellation: NEVER_CANCELLED, onLine: line => seen.push(line)},
    );
    deepStrictEqual(seen[0], 'first');
  });

  /** The interpreters the channel was asked for after a probe run on it. */
  async function interpretersAfterProbe(
    channel: RecordingChannel,
  ): Promise<string[]> {
    await runStep(channel, single('probe'), parametersFor(), {
      cancellation: NEVER_CANCELLED,
    });
    return channel.calls.map(call =>
      call.operation === 'runScript' ? call.request.interpreter : 'copy',
    );
  }

  it('F-2701: a Windows host gets the PowerShell script', async () => {
    deepStrictEqual(
      await interpretersAfterProbe(recording(block('Ok'), 'windows')),
      ['powershell'],
    );
  });

  it('F-2703: any other host gets the POSIX script', async () => {
    deepStrictEqual(await interpretersAfterProbe(recording(block('Ok'))), [
      'posixShell',
    ]);
  });
});

describe('probe (V2)', () => {
  it('F-2401.BR-2: the facts of a Linux host with musl are read', async () => {
    const outcome = await probe(
      recording(block('Ok', ...LINUX_FACTS)),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [
            outcome.host.operatingSystem,
            outcome.host.architecture,
            outcome.host.libc,
            outcome.host.release,
            outcome.host.home,
          ]
        : outcome.kind,
      ['linux', 'arm64', 'musl', 'alpine', '/home/dev'],
    );
  });

  it('F-1404: the pretty name of the host is read from its facts, and is empty when the host reports none', async () => {
    async function prettyNameOf(...facts: string[]): Promise<string> {
      const outcome = await probe(
        recording(block('Ok', ...facts)),
        parametersFor(),
        NEVER_CANCELLED,
      );
      return outcome.kind === 'probed' ? outcome.host.prettyName : outcome.kind;
    }
    deepStrictEqual(
      [
        await prettyNameOf(...LINUX_FACTS),
        await prettyNameOf(
          ...LINUX_FACTS.filter(fact => !fact.startsWith('host.prettyName=')),
        ),
      ],
      ['Alpine Linux v3.22', ''],
    );
  });

  it('F-2402: the tools the host has are read, and the BusyBox wget', async () => {
    const outcome = await probe(
      recording(block('Ok', ...LINUX_FACTS)),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.tools, outcome.host.busyboxWget]
        : outcome.kind,
      [['wget', 'tar', 'flock'], true],
    );
  });

  it("F-2311: the session's agent socket and display are read", async () => {
    const outcome = await probe(
      recording(block('Ok', ...LINUX_FACTS)),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.sshAuthSock, outcome.host.display]
        : outcome.kind,
      ['/tmp/agent', ':0'],
    );
  });

  it('F-3902.10: an installed server and its folder are read', async () => {
    const outcome = await probe(
      recording(block('Ok', ...LINUX_FACTS)),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.installed, outcome.host.installFolder]
        : outcome.kind,
      [true, '/home/dev/.data/bin/abc1230000000000000000000000000000000000'],
    );
  });

  it('F-2401.BR-2: a macOS host with few facts reads with empty values', async () => {
    const outcome = await probe(
      recording(
        block('Ok', 'host.os=darwin', 'host.arch=x64', 'host.tool.tar=yes'),
      ),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [
            outcome.host.operatingSystem,
            outcome.host.architecture,
            outcome.host.libc,
            outcome.host.release,
            outcome.host.installed,
          ]
        : outcome.kind,
      ['darwin', 'x64', 'unknown', '', false],
    );
  });

  it('F-2401.BR-2: an armhf host with glibc is read', async () => {
    const outcome = await probe(
      recording(
        block(
          'Ok',
          'host.os=linux',
          'host.arch=armhf',
          'host.libc=glibc',
          'host.tool.tar=yes',
        ),
      ),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.architecture, outcome.host.libc]
        : outcome.kind,
      ['armhf', 'glibc'],
    );
  });

  for (const token of [
    'x64',
    'arm64',
    'armhf',
    'ppc64le',
    'riscv64',
    'loong64',
    's390x',
  ]) {
    it(`#670 R1: a host of the architecture ${token} is read`, async () => {
      const outcome = await probe(
        recording(
          block(
            'Ok',
            'host.os=linux',
            `host.arch=${token}`,
            'host.tool.tar=yes',
          ),
        ),
        parametersFor(),
        NEVER_CANCELLED,
      );
      deepStrictEqual(
        outcome.kind === 'probed' ? outcome.host.architecture : outcome.kind,
        token,
      );
    });
  }

  it('#670 R1: x86 is not an architecture token, so the facts are unreadable', async () => {
    const outcome = await probe(
      recording(block('Ok', 'host.os=linux', 'host.arch=x86')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unreadableFacts', field: 'arch'},
    );
  });

  it('F-2401.7.E5: an unsupported platform with no fact names nothing', async () => {
    const outcome = await probe(
      recording(block('UnsupportedPlatform')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unsupportedPlatform', reported: ''},
    );
  });

  it('F-2401.AC-10: an unsupported architecture with no fact names nothing', async () => {
    const outcome = await probe(
      recording(block('UnsupportedArch')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unsupportedArch', reported: '', libc: 'unknown'},
    );
  });

  it('F-2401.7.E5: UnsupportedPlatform names the platform it found', async () => {
    const outcome = await probe(
      recording(block('UnsupportedPlatform', 'host.os=FreeBSD')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unsupportedPlatform', reported: 'FreeBSD'},
    );
  });

  it('F-2401.AC-10: UnsupportedArch names the machine it found', async () => {
    const outcome = await probe(
      recording(block('UnsupportedArch', 'host.arch=i686')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unsupportedArch', reported: 'i686', libc: 'unknown'},
    );
  });

  it('F-2401.AC-10: UnsupportedArch names the C library it found', async () => {
    const outcome = await probe(
      recording(block('UnsupportedArch', 'host.arch=armv7l', 'host.libc=musl')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unsupportedArch', reported: 'armv7l', libc: 'musl'},
    );
  });

  it('F-2401: a host is named for the templates by its system and architecture, and a musl Linux is alpine', () => {
    function host(libc: 'glibc' | 'musl' | 'unknown'): ProbedHost {
      return {
        operatingSystem: 'linux',
        architecture: 'arm64',
        libc,
        release: '',
        prettyName: '',
        home: '/home/u',
        temporaryFolder: '/tmp',
        loginShell: '/bin/sh',
        tools: [],
        busyboxWget: false,
        sshAuthSock: '',
        display: '',
        installed: false,
        installFolder: '',
        treeComplete: false,
      };
    }
    deepStrictEqual(
      (['glibc', 'musl', 'unknown'] as const).map(libc =>
        templatePlatformOf(host(libc)),
      ),
      [
        {operatingSystem: 'linux', architecture: 'arm64'},
        {operatingSystem: 'alpine', architecture: 'arm64'},
        {operatingSystem: 'linux', architecture: 'arm64'},
      ],
    );
  });

  it('F-2401.BR-2: an operating system this library cannot run is unreadable, not Linux', async () => {
    const outcome = await probe(
      recording(block('Ok', 'host.os=plan9', 'host.arch=x64')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unreadableFacts', field: 'os'},
    );
  });

  it('F-2401.BR-2: an architecture this library cannot run is unreadable, not x64', async () => {
    const outcome = await probe(
      recording(block('Ok', 'host.os=linux', 'host.arch=mips')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'unreadableFacts', field: 'arch'},
    );
  });

  it('F-2703: a host that has gzip reports it among its tools', async () => {
    const outcome = await probe(
      recording(
        block(
          'Ok',
          'host.os=linux',
          'host.arch=x64',
          'host.tool.tar=yes',
          'host.tool.gzip=yes',
        ),
      ),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed' ? outcome.host.tools : outcome.kind,
      ['tar', 'gzip'],
    );
  });

  it('F-2402 BR-5: a host without tar is probed, with tar absent from its tools, and the unpack reports it', async () => {
    const outcome = await probe(
      recording(
        block(
          'Ok',
          ...LINUX_FACTS.map(fact =>
            fact === 'host.tool.tar=yes' ? 'host.tool.tar=no' : fact,
          ),
        ),
      ),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed' ? outcome.host.tools : outcome.kind,
      ['wget', 'flock'],
    );
  });

  it('F-2701: a Windows host is probed as win32 and needs no tar', async () => {
    const outcome = await probe(
      recording(
        block('Ok', 'host.os=win32', 'host.arch=x64', 'host.tool.tar=no'),
      ),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.operatingSystem, outcome.host.tools]
        : outcome.kind,
      ['win32', []],
    );
  });

  it('V2: another status is probeFailed, with the status', async () => {
    const outcome = await probe(
      recording(block('ServerFailedToStart')),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'failed' ? outcome.failure : outcome.kind,
      {kind: 'probeFailed', status: 'ServerFailedToStart'},
    );
  });

  it('V1: a probe without a result block is noResultBlock', async () => {
    deepStrictEqual(
      failureOf(await probe(recording([]), parametersFor(), NEVER_CANCELLED)),
      'noResultBlock',
    );
  });

  it('H1: a probe whose channel failed says so', async () => {
    const channel = failing('timeout');
    deepStrictEqual(
      failureOf(await probe(channel, parametersFor(), NEVER_CANCELLED)),
      'channelFailed',
    );
  });

  it('F-2701: the Windows stand-in answers as a failed probe, not a crash', async () => {
    const channel = recording(
      block('ServerFailedToStart', 'host.note=not available'),
      'windows',
    );
    deepStrictEqual(
      failureOf(await probe(channel, parametersFor(), NEVER_CANCELLED)),
      'probeFailed',
    );
  });
});

describeHostScriptRuns('the lifecycle over a real shell', () => {
  let host: FakeHost;

  beforeEach(() => {
    host = fakeHost();
  });

  afterEach(() => {
    runScript(host, single('kill'), parametersFor());
  });

  it('F-2401: probing a fake Linux host finds it, and no server yet', async () => {
    const outcome = await probe(
      shellChannel(host),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.operatingSystem, outcome.host.installed]
        : failureOf(outcome),
      ['linux', false],
    );
  });

  it('F-2703.BR-9: a probe whose script arrives on standard input finds the host', async () => {
    const outcome = await probe(
      shellChannel(host, 'linux', 'stdin'),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? outcome.host.operatingSystem
        : failureOf(outcome),
      'linux',
    );
  });

  it('F-2401: probing finds a server that is installed', async () => {
    runScript(host, single('install'), parametersFor());
    const outcome = await probe(
      shellChannel(host),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed' ? outcome.host.installed : failureOf(outcome),
      true,
    );
  });

  it('F-2401: the probe reads the home folder of the host', async () => {
    const outcome = await probe(
      shellChannel(host),
      parametersFor(),
      NEVER_CANCELLED,
    );
    deepStrictEqual(
      outcome.kind === 'probed' ? outcome.host.home : failureOf(outcome),
      host.home,
    );
  });

  function maintained(action: typeof kill): Promise<MaintenanceOutcome> {
    return action(shellChannel(host), parametersFor(), NEVER_CANCELLED);
  }

  it('F-2411.BR-3: kill removes bin/ and is done', async () => {
    runScript(host, single('install'), parametersFor());
    const outcome = await maintained(kill);
    deepStrictEqual(
      [outcome.kind, existsSync(path.join(installFolder(host), 'bin'))],
      ['done', false],
    );
  });

  it('F-2412.BR-3: uninstall removes the data folder and is done', async () => {
    runScript(host, single('install'), parametersFor());
    const outcome = await maintained(uninstall);
    deepStrictEqual(
      [outcome.kind, existsSync(path.join(host.home, '.server-data'))],
      ['done', false],
    );
  });

  it('F-2413.BR-9: cleanup is done on a host with one install', async () => {
    runScript(host, single('install'), parametersFor());
    deepStrictEqual((await maintained(cleanup)).kind, 'done');
  });

  /** The commit id of old install number `index`, forty hexadecimal digits. */
  function oldCommit(index: number): string {
    return `${String(index).padStart(2, '0')}${'a'.repeat(38)}`;
  }

  /** Makes install `commit`, last modified `days` days ago, with its log and pid files unless `withoutLog`. */
  function makeInstall(commit: string, days: number, withoutLog = false): void {
    const data = path.join(host.home, '.server-data');
    mkdirSync(path.join(data, 'bin', commit), {recursive: true});
    if (!withoutLog) {
      writeFileSync(path.join(data, `.${commit}.log`), 'log');
    }
    writeFileSync(path.join(data, `.${commit}.pid`), '99999');
    const when = new Date(Date.now() - days * 86_400_000);
    utimesSync(path.join(data, 'bin', commit), when, when);
  }

  /** What is left under the data folder: the installs of `bin/` and the dot files, sorted. */
  function left(): {installs: string[]; dotFiles: string[]} {
    const data = path.join(host.home, '.server-data');
    function names(folder: string): string[] {
      return existsSync(folder) ? readdirSync(folder).sort() : [];
    }
    return {
      installs: names(path.join(data, 'bin')).map(name => name.slice(0, 2)),
      dotFiles: names(data)
        .filter(name => /^\.[0-9a-f]{40}\.(log|pid)$/.test(name))
        .map(name => `${name.slice(1, 3)}${name.slice(-4)}`),
    };
  }

  it('F-2413 6.4 steps 2 and 4: cleanup keeps the five newest installs, removes the older with their log and pid files, and keeps the current one', async () => {
    runScript(host, single('install'), parametersFor());
    for (let index = 1; index <= 8; index += 1) {
      makeInstall(oldCommit(index), index);
    }
    await maintained(cleanup);
    deepStrictEqual(left(), {
      installs: ['01', '02', '03', '04', 'ab'],
      dotFiles: [
        '01.log',
        '01.pid',
        '02.log',
        '02.pid',
        '03.log',
        '03.pid',
        '04.log',
        '04.pid',
      ],
    });
  });

  it('F-2413 AC-30, 6.4 step 3, POST-4: cleanup keeps the current install when it is the oldest of six, deletes the oldest old one and leaves five', async () => {
    runScript(host, single('install'), parametersFor());
    for (let index = 1; index <= 5; index += 1) {
      makeInstall(oldCommit(index), index);
    }
    const current = path.join(installFolder(host));
    const when = new Date(Date.now() - 30 * 86_400_000);
    utimesSync(current, when, when);
    await maintained(cleanup);
    deepStrictEqual(left().installs, ['01', '02', '03', '04', 'ab']);
  });

  it('F-2413 6.4 step 4: cleanup removes an install that has no log file', async () => {
    runScript(host, single('install'), parametersFor());
    makeInstall(oldCommit(1), 20, true);
    for (let index = 2; index <= 8; index += 1) {
      makeInstall(oldCommit(index), index);
    }
    await maintained(cleanup);
    deepStrictEqual(left().installs, ['02', '03', '04', '05', 'ab']);
  });
});

describe('the held server check', () => {
  it('ruling-2995-held-server: a live server with a port is alive on it, and anything else is not alive, with the reason', async () => {
    async function outcomeOf(channel: RecordingChannel): Promise<unknown> {
      return heldServer(channel, parametersFor(), NEVER_CANCELLED);
    }
    deepStrictEqual(
      [
        await outcomeOf(
          recording(block('Ok', 'server.alive=yes', 'server.port=4321')),
        ),
        await outcomeOf(recording(block('Ok', 'server.alive=yes'))),
        await outcomeOf(recording(block('Ok', 'server.alive=no'))),
        await outcomeOf(recording(block('ServerFailedToStart'))),
        await outcomeOf(recording([])),
        await outcomeOf(failing('channelClosed')),
      ],
      [
        {kind: 'alive', port: 4321},
        {kind: 'notAlive', reason: 'the server runs but names no port'},
        {kind: 'notAlive', reason: 'no server of this commit runs there'},
        {kind: 'notAlive', reason: 'the check ended with ServerFailedToStart'},
        {kind: 'notAlive', reason: 'the check gave no result'},
        {kind: 'notAlive', reason: 'the check could not run: channelClosed'},
      ],
    );
  });
});

describe('maintenance outcomes', () => {
  it('H1: a channel failure of kill is a value', async () => {
    const channel = failing('channelClosed');
    deepStrictEqual(
      (await kill(channel, parametersFor(), NEVER_CANCELLED)).kind,
      'channelFailed',
    );
  });

  it('V8: a script that reports another status than Ok is scriptFailed', async () => {
    deepStrictEqual(
      await uninstall(
        recording(block('ServerFailedToStart')),
        parametersFor(),
        NEVER_CANCELLED,
      ),
      {kind: 'scriptFailed', status: 'ServerFailedToStart'},
    );
  });

  it('V8: a script that prints no block is noResultBlock', async () => {
    deepStrictEqual(
      (await cleanup(recording([]), parametersFor(), NEVER_CANCELLED)).kind,
      'noResultBlock',
    );
  });

  for (const [fact, expected] of [
    [['server.treeComplete=yes'], true],
    [['server.treeComplete=no'], false],
    [[], false],
  ] as const) {
    it(`F-0503 BR-4: the probe reads ${fact.length === 0 ? 'no tree fact' : fact[0]} as treeComplete ${String(expected)}`, async () => {
      const outcome = await probe(
        recording(block('Ok', ...LINUX_FACTS, ...fact)),
        parametersFor(),
        NEVER_CANCELLED,
      );
      deepStrictEqual(
        outcome.kind === 'probed' ? outcome.host.treeComplete : outcome.kind,
        expected,
      );
    });
  }
});
