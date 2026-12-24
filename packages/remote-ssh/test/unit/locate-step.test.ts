import {deepStrictEqual} from 'node:assert';
import {createLogger, type Level, type LogLine} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {ConnectionMode} from 'lib-ssh';
import {
  type ConnectState,
  locateClientStep,
  scpStartableOf,
} from '../../src/pipeline/locate-step.ts';
import type {ConnectInput} from '../../src/pipeline/steps.ts';
import {
  type Answer,
  LOOKUP,
  OPENSSH,
  OPTIONS_TEXT,
  plainClientSearch,
  type Seen,
  SSH_PROGRAM,
  spawnerOf,
} from './locate.fixture.ts';
import {INPUT} from './pipeline.fixture.ts';

/** A lookup that fails with ssh's own words on standard error. */
function lookupFailing(errorOutput: string): Answer {
  return {kind: 'exit', errorOutput, status: 255};
}

/** The parts of one run of the step that a row may set. */
interface Scenario {
  checks?: Readonly<Record<string, Answer>>;
  lookup?: Answer;
  settingValue?: string;
  ptySetting?: unknown;
  searchPath?: string;
  platform?: 'linux' | 'windows' | 'macOS';
  configFile?: string;
  connectTimeout?: unknown;
  mode?: ConnectionMode;
  input?: ConnectInput;
  processEnvironment?: Readonly<Record<string, string>>;
  /** The Windows `SystemRoot` of the environment; unset when none. */
  systemRoot?: string;
  /** The files that exist, as the search path's first `ssh.exe` is told. */
  files?: readonly string[];
  /** `remote.SSH.suppressWindowsSshWarning`. */
  suppressed?: boolean;
}

/** Runs the step once and gives its result, what it kept, what the spawner saw, and the log. */
async function located(scenario: Scenario = {}): Promise<{
  result: Awaited<ReturnType<ReturnType<typeof locateClientStep>>>;
  state: ConnectState;
  seen: Seen;
  lines: LogLine[];
  /** The lines at warn and error level: what went wrong. */
  logged: string[];
  /** The lines at info level: the client search. */
  searched: string[];
  /** How many times the warning about the Windows-bundled client was shown. */
  warnings: number;
}> {
  const seen: Seen = {started: [], killed: [], environments: []};
  const state: ConnectState = {};
  const sink = new MemorySink();
  let warnings = 0;
  const step = locateClientStep({
    settingValue: () => scenario.settingValue ?? '',
    ptySetting: () => scenario.ptySetting,
    configFile: () => scenario.configFile ?? '',
    mode: () => scenario.mode ?? 'shared',
    connectTimeout: () => scenario.connectTimeout,
    environment: {
      searchPath: scenario.searchPath ?? '/usr/bin',
      programFilesFolder: '',
      systemRootFolder: scenario.systemRoot ?? '',
    },
    fileExists: file => scenario.files?.includes(file) ?? false,
    windowsWarningSuppressed: () => scenario.suppressed ?? false,
    warnWindowsBundled: () => {
      warnings += 1;
    },
    platform: scenario.platform ?? 'linux',
    homeFolder: '/home/a',
    spawner: spawnerOf(
      scenario.checks ?? {[SSH_PROGRAM]: OPENSSH},
      scenario.lookup ?? LOOKUP,
      seen,
    ),
    processEnvironment: scenario.processEnvironment ?? {},
    checkMilliseconds: 20,
    state,
    logger: createLogger(sink, {minimumLevel: (): Level => 'info'}),
  });
  const result = await step(scenario.input ?? INPUT);
  return {
    result,
    state,
    seen,
    lines: sink.lines,
    logged: sink.lines
      .filter(line => line.level !== 'info')
      .map(line => line.message),
    searched: sink.lines
      .filter(line => line.level === 'info')
      .map(line => line.message),
    warnings,
  };
}

describe('the step that finds the ssh client', () => {
  it('F-2101: the ssh on the search path is accepted, with scp by name', async () => {
    const {state} = await located();
    deepStrictEqual(state.programs, {sshProgram: 'ssh', scpProgram: 'scp'});
  });

  it('F-2101: the setting comes first, and scp is taken beside it', async () => {
    const {state} = await located({
      checks: {'/opt/ssh/bin/ssh': OPENSSH, [SSH_PROGRAM]: OPENSSH},
      settingValue: '/opt/ssh/bin/ssh',
    });
    deepStrictEqual(state.programs, {
      sshProgram: '/opt/ssh/bin/ssh',
      scpProgram: '/opt/ssh/bin/scp',
    });
  });

  it('F-2101 AC-27: the lookup runs only the check and ssh -G, and has no port that writes a setting, a state key or a file', async () => {
    const {seen} = await located();
    deepStrictEqual(seen.started, ['ssh -V', 'ssh -G -- dev']);
  });

  it('F-2101 AC-2, AC-17: each candidate is started once, with -V alone and exactly the editor environment', async () => {
    const editor = {
      HOME: '/home/a',
      PATH: '/usr/bin',
      SSH_AUTH_SOCK: '/run/agent.sock',
    };
    const {seen} = await located({
      checks: {
        '/opt/other': {kind: 'exit', errorOutput: 'Dropbear', status: 0},
        [SSH_PROGRAM]: OPENSSH,
      },
      settingValue: '/opt/other',
      processEnvironment: editor,
    });
    deepStrictEqual(
      [seen.started, seen.environments],
      [
        ['/opt/other -V', 'ssh -V', 'ssh -G -- dev'],
        [editor, editor, editor],
      ],
    );
  });

  it('F-2101: a banner on standard output is accepted too', async () => {
    const {state} = await located({
      checks: {[SSH_PROGRAM]: {kind: 'exit', output: 'OpenSSH_9.6', status: 0}},
    });
    deepStrictEqual(state.programs?.sshProgram, 'ssh');
  });

  it('F-2101 7.E1: a configured program that is not OpenSSH falls through to the search path', async () => {
    const {state} = await located({
      checks: {
        '/opt/other': {kind: 'exit', errorOutput: 'Dropbear', status: 0},
        [SSH_PROGRAM]: OPENSSH,
      },
      settingValue: '/opt/other',
    });
    deepStrictEqual(state.programs?.sshProgram, 'ssh');
  });

  it('F-2101: a banner with a failing status is not accepted', async () => {
    const {result} = await located({
      checks: {
        [SSH_PROGRAM]: {kind: 'exit', errorOutput: 'OpenSSH_9.6', status: 1},
      },
    });
    deepStrictEqual(result.kind, 'failed');
  });

  it('F-2101: a program that does not answer in time is killed and not accepted', async () => {
    const {result, seen} = await located({
      checks: {[SSH_PROGRAM]: {kind: 'hang'}},
    });
    deepStrictEqual([result.kind, seen.killed], ['failed', ['ssh']]);
  });

  it('F-2101 S009: no accepted client fails with the missing-installation reason, and keeps nothing', async () => {
    const {result, state} = await located({checks: {}});
    deepStrictEqual(
      [result, state],
      [
        {
          kind: 'failed',
          failure: {kind: 'prerequisiteMissing', reason: {id: 'S009'}},
        },
        {},
      ],
    );
  });

  it('F-2201 7.E8: a configured file that is not absolute fails as unknown with no reason', async () => {
    const {result} = await located({configFile: 'relcfg/x'});
    deepStrictEqual(result, {kind: 'failed', failure: {kind: 'unknown'}});
  });

  it('F-2201 7.E8: the same starts no process', async () => {
    const {seen} = await located({configFile: 'relcfg/x'});
    deepStrictEqual([seen.started, seen.killed], [[], []]);
  });

  it('F-2201 7.E8: the same is told to the log once as an error', async () => {
    const {lines} = await located({configFile: 'relcfg/x'});
    deepStrictEqual(
      lines.map(line => `${line.level} ${line.message}`),
      ['error remote.SSH.configFile is not an absolute path: "relcfg/x"'],
    );
  });
});

describe('the warning about the Windows-bundled client (card #4300)', () => {
  const BUNDLED = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
  const WINDOWS: Scenario = {
    platform: 'windows',
    searchPath: 'C:\\Windows\\System32\\OpenSSH',
    systemRoot: 'C:\\Windows',
    files: [BUNDLED],
    checks: {[BUNDLED]: OPENSSH},
  };

  it('F-2101.AC-22: the bundled client found on Windows is warned about once and the connect goes on', async () => {
    const {result, warnings} = await located(WINDOWS);
    deepStrictEqual([result.kind, warnings], ['done', 1]);
  });

  it('F-2101.AC-22 (c5278-first-none): a configured client with no ssh.exe on the search path is logged with the first one as none', async () => {
    const configured = 'D:\\Tools\\ssh.exe';
    const {searched} = await located({
      ...WINDOWS,
      searchPath: 'C:\\nowhere',
      settingValue: configured,
      files: [configured],
      checks: {[configured]: OPENSSH},
    });
    deepStrictEqual(
      searched.filter(line => line.startsWith('Windows client check')),
      [
        'Windows client check: origin setting, first ssh.exe on the search path none, SystemRoot C:\\Windows',
      ],
    );
  });

  it('F-2101.AC-22: the log names the origin, the first ssh.exe on the search path and SystemRoot, so a missing warning can be told from its cause', async () => {
    const found = await located(WINDOWS);
    const unset = await located({...WINDOWS, systemRoot: ''});
    deepStrictEqual(
      [found, unset].map(each =>
        each.searched.filter(line => line.startsWith('Windows client check')),
      ),
      [
        [
          'Windows client check: origin path, first ssh.exe on the search path C:\\Windows\\System32\\OpenSSH\\ssh.exe, SystemRoot C:\\Windows',
        ],
        [
          'Windows client check: origin path, first ssh.exe on the search path C:\\Windows\\System32\\OpenSSH\\ssh.exe, SystemRoot unset',
        ],
      ],
    );
  });

  it('F-2101.AC-23: the setting being on shows no warning', async () => {
    const {result, warnings} = await located({...WINDOWS, suppressed: true});
    deepStrictEqual([result.kind, warnings], ['done', 0]);
  });

  it("F-2101.AC-22, BR-12: a client that is not the system's own shows no warning, nor does Linux with the setting off", async () => {
    const other = await located({
      ...WINDOWS,
      files: ['C:\\Tools\\ssh.exe'],
    });
    const linux = await located({suppressed: false});
    deepStrictEqual([other.warnings, linux.warnings], [0, 0]);
  });

  it('F-2101.AC-22: a lookup of the same run that finds the client again warns once only', async () => {
    const seen: Seen = {started: [], killed: [], environments: []};
    let warnings = 0;
    const step = locateClientStep({
      settingValue: () => '',
      ptySetting: () => false,
      configFile: () => '',
      mode: () => 'shared',
      connectTimeout: () => undefined,
      environment: {
        searchPath: WINDOWS.searchPath ?? '',
        programFilesFolder: '',
        systemRootFolder: 'C:\\Windows',
      },
      fileExists: file => file === BUNDLED,
      windowsWarningSuppressed: () => false,
      warnWindowsBundled: () => {
        warnings += 1;
      },
      platform: 'windows',
      homeFolder: 'C:\\Users\\a',
      spawner: spawnerOf({[BUNDLED]: OPENSSH}, LOOKUP, seen),
      processEnvironment: {},
      checkMilliseconds: 20,
      state: {},
      logger: createLogger(new MemorySink(), {
        minimumLevel: (): Level => 'info',
      }),
    });
    await step(INPUT);
    await step(INPUT);
    deepStrictEqual(warnings, 1);
  });
});

describe("the lookup of the host's configuration", () => {
  it('F-2202: the options ssh -G printed are kept for the connect', async () => {
    const {state} = await located();
    deepStrictEqual(state.effective, {
      hostName: 'dev',
      user: 'alex',
      port: '22',
      localForwards: [],
      clearAllForwardings: false,
      proxied: false,
    });
  });

  it('connect-14: the lookup names the target as the connection does, with its user and port', async () => {
    const {seen} = await located({
      input: {...INPUT, target: {kind: 'plain', text: 'alice@h1:2222'}},
    });
    deepStrictEqual(seen.started[1], 'ssh -G -l alice -p 2222 -- h1');
  });

  it('F-2202: the configuration file setting is given to the lookup, its ~ expanded', async () => {
    const {seen} = await located({configFile: '~/cfg'});
    deepStrictEqual(seen.started[1], 'ssh -F /home/a/cfg -G -- dev');
  });

  it("F-2105 BR-1: the host's connect timeout decides the probe's and the tunnel's waits", async () => {
    const {result} = await located({
      lookup: {
        kind: 'exit',
        output: `${OPTIONS_TEXT}connecttimeout 9\n`,
        status: 0,
      },
      connectTimeout: 30,
    });
    deepStrictEqual(result, {
      kind: 'done',
      value: {probeMilliseconds: 11000, tunnelMilliseconds: 9000},
    });
  });

  it('F-2105 BR-1: a host that names no connect timeout takes the setting', async () => {
    const {result} = await located({connectTimeout: 30});
    deepStrictEqual(result, {
      kind: 'done',
      value: {probeMilliseconds: 32000, tunnelMilliseconds: 30000},
    });
  });

  it('F-2201: a lookup ssh refuses is read as the connection would be, with its reason and hints', async () => {
    const {result} = await located({
      lookup: lookupFailing(
        'ssh: Could not resolve hostname dev: Name or service not known\n',
      ),
    });
    deepStrictEqual(result, {
      kind: 'failed',
      failure: {
        kind: 'unreachable',
        reason: {id: 'S032'},
        hints: [
          {
            status: 'OfflineError',
            message: 'Error: OfflineError',
            details: {id: 'S032'},
            mitigations: [],
            resources: [],
          },
        ],
      },
    });
  });

  it("F-2201 7.E6: ssh's complaint goes to the log, line by line", async () => {
    const {logged} = await located({
      lookup: lookupFailing('/cfg line 3: Bad configuration option: foo\n\n'),
    });
    deepStrictEqual(logged, ['/cfg line 3: Bad configuration option: foo']);
  });

  it('F-2201 AC-26: a refused configuration file shows no reason, and nothing is kept', async () => {
    const {result, state} = await located({
      lookup: lookupFailing(
        '/cfg line 3: Bad configuration option: foo\n/cfg: terminating, 1 bad configuration options\n',
      ),
    });
    deepStrictEqual(
      [result, state],
      [{kind: 'failed', failure: {kind: 'unknown', hints: []}}, {}],
    );
  });

  it("F-2201 7.E6: ssh's lines ended with \\r\\n reach the log without the \\r", async () => {
    const {logged} = await located({
      lookup: lookupFailing(
        '/cfg line 3: Bad configuration option: foo\r\n/cfg: terminating, 1 bad configuration options\r\n',
      ),
    });
    deepStrictEqual(logged, [
      '/cfg line 3: Bad configuration option: foo',
      '/cfg: terminating, 1 bad configuration options',
    ]);
  });

  it('F-2201 AC-26: a refused configuration file ended with \\r\\n shows no reason either', async () => {
    const {result} = await located({
      lookup: lookupFailing(
        '/cfg line 3: Bad configuration option: foo\r\n/cfg: terminating, 1 bad configuration options\r\n',
      ),
    });
    deepStrictEqual(result, {
      kind: 'failed',
      failure: {kind: 'unknown', hints: []},
    });
  });

  it("F-2201: a reason taken from ssh's words carries no \\r", async () => {
    const {result} = await located({
      lookup: lookupFailing('alex@dev: Permission denied (publickey).\r\n'),
    });
    deepStrictEqual(result.kind === 'failed' && result.failure.reason, {
      text: 'Permission denied (publickey).',
    });
  });

  it('F-2201 AC-35: a configuration file ssh cannot read, its line ended with \\r\\n, is "Permission denied"', async () => {
    const {result} = await located({
      lookup: lookupFailing(
        "Can't open user config file /home/a/cfg: Permission denied\r\n",
      ),
    });
    deepStrictEqual(result, {
      kind: 'failed',
      failure: {
        kind: 'unknown',
        reason: {text: 'Permission denied'},
        hints: [],
      },
    });
  });

  it('F-2201 7.E6: a last line with no line end is logged too', async () => {
    const {logged} = await located({
      lookup: lookupFailing('first\r\nlast'),
    });
    deepStrictEqual(logged, ['first', 'last']);
  });

  it("connect-14: the connect's mode reads the failure: a changed host key in a shared connection", async () => {
    const {result} = await located({
      lookup: lookupFailing(
        '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n',
      ),
    });
    deepStrictEqual(
      result.kind === 'failed' && result.failure.kind,
      'hostKeyChanged',
    );
  });

  it('connect-14: the same lines in a terminal connection are not a changed host key', async () => {
    const {result} = await located({
      lookup: lookupFailing(
        '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n',
      ),
      mode: 'terminal',
    });
    deepStrictEqual(result.kind === 'failed' && result.failure.kind, 'unknown');
  });

  it('connect-14: a lookup that ends well but prints no options fails as unknown with no reason', async () => {
    const {result} = await located({
      lookup: {kind: 'exit', output: 'nothing useful\n', status: 0},
    });
    deepStrictEqual(result, {kind: 'failed', failure: {kind: 'unknown'}});
  });

  it('connect-14: the text that could not be read is logged', async () => {
    const {logged} = await located({
      lookup: {kind: 'exit', output: 'nothing useful\n', status: 0},
    });
    deepStrictEqual(logged, [
      'ssh -G: the output names no hostname, user or port',
    ]);
  });

  it('connect-14: a lookup past its bound is killed and fails as a timeout with no reason', async () => {
    const {result, seen} = await located({lookup: {kind: 'hang'}});
    deepStrictEqual(
      [result, seen.killed],
      [{kind: 'failed', failure: {kind: 'timeout'}}, ['ssh']],
    );
  });

  it('connect-14: a lookup a signal ended is read from its lines, not as a timeout', async () => {
    const {result} = await located({
      lookup: {
        kind: 'exit',
        errorOutput:
          'ssh: Could not resolve hostname dev: Name or service not known\n',
        status: undefined,
      },
    });
    deepStrictEqual(
      result.kind === 'failed' && result.failure.kind,
      'unreachable',
    );
  });

  it('connect-14: a lookup that cannot start fails as unknown with no reason', async () => {
    const {result} = await located({lookup: {kind: 'refuse'}});
    deepStrictEqual(result, {
      kind: 'failed',
      failure: {kind: 'unknown', hints: []},
    });
  });
});

describe('the lines of the client search (card connect-28, F-2101 §9)', () => {
  const BANNER = 'OpenSSH_9.6p1, OpenSSL 3.0.13';

  it('F-2101 §9: a configured client that works is logged as set, checked, its banner and used', async () => {
    const {searched} = await located({
      settingValue: '/opt/ssh/bin/ssh',
      checks: {'/opt/ssh/bin/ssh': OPENSSH},
    });
    deepStrictEqual(searched, [
      'remote.SSH.path = "/opt/ssh/bin/ssh"',
      'remote.SSH.permitPtyAllocation = false',
      'Checking ssh client: /opt/ssh/bin/ssh',
      `ssh client: ${BANNER}`,
      'Using ssh client: /opt/ssh/bin/ssh',
      'The connect timeout in use is 15 seconds',
    ]);
  });

  it('F-2101 AC-6: a missing configured file is logged as not a valid SSH binary, then the search path is used', async () => {
    const {searched} = await located({
      settingValue: '/nowhere/ssh',
      checks: {[SSH_PROGRAM]: OPENSSH},
    });
    deepStrictEqual(searched, [
      'remote.SSH.path = "/nowhere/ssh"',
      'remote.SSH.permitPtyAllocation = false',
      'Checking ssh client: /nowhere/ssh',
      'ssh client: (no banner)',
      'ssh client /nowhere/ssh was rejected: it could not be started: not found',
      'remote.SSH.path "/nowhere/ssh" is not a valid SSH binary',
      'Searched for ssh in: /usr/bin',
      'Checking ssh client: ssh',
      `ssh client: ${BANNER}`,
      'Using ssh client: ssh',
      'The connect timeout in use is 15 seconds',
    ]);
  });

  it('F-2101 §9: an unset setting goes straight to the search path', async () => {
    const {searched} = await located();
    deepStrictEqual(searched, [
      'remote.SSH.path = ""',
      'remote.SSH.permitPtyAllocation = false',
      'Searched for ssh in: /usr/bin',
      'Checking ssh client: ssh',
      `ssh client: ${BANNER}`,
      'Using ssh client: ssh',
      'The connect timeout in use is 15 seconds',
    ]);
  });

  it('F-2106 AC-13: the pty line logs right after the path line', async () => {
    const {searched} = await located({ptySetting: true});
    deepStrictEqual(searched.slice(0, 2), [
      'remote.SSH.path = ""',
      'remote.SSH.permitPtyAllocation = true',
    ]);
  });

  it('F-2106 BR-7: an unset pty allocation logs false', async () => {
    const {searched} = await located();
    deepStrictEqual(searched[1], 'remote.SSH.permitPtyAllocation = false');
  });

  it('F-2101 §9: an unset setting is logged as ""', async () => {
    const {searched} = await located();
    deepStrictEqual(searched[0], 'remote.SSH.path = ""');
  });

  it('F-2101 §9: every folder of the search path is a line, in order', async () => {
    const {searched} = await located({searchPath: '/usr/local/bin:/usr/bin'});
    deepStrictEqual(searched.slice(2, 4), [
      'Searched for ssh in: /usr/local/bin',
      'Searched for ssh in: /usr/bin',
    ]);
  });

  it('c5278-setting-relative: a relative remote.SSH.path on Windows logs its refusal once and the search goes on to PATH', async () => {
    const {logged, state} = await located({
      platform: 'windows',
      settingValue: '.\\ssh.exe',
      searchPath: 'C:\\a',
      files: ['C:\\a\\ssh.exe'],
      checks: {'C:\\a\\ssh.exe': OPENSSH},
    });
    deepStrictEqual(
      [logged, state.programs],
      [
        ['remote.SSH.path is not an absolute path: ".\\ssh.exe"'],
        {sshProgram: 'C:\\a\\ssh.exe', scpProgram: 'C:\\a\\scp.exe'},
      ],
    );
  });

  it('F-2101 §9: the search path of a Windows client is split at semicolons', async () => {
    const {searched} = await located({
      platform: 'windows',
      searchPath: 'C:\\Windows;C:\\Tools',
      files: ['C:\\Tools\\ssh.exe'],
      checks: {'C:\\Tools\\ssh.exe': OPENSSH},
    });
    deepStrictEqual(searched.slice(2, 4), [
      'Searched for ssh in: C:\\Windows',
      'Searched for ssh in: C:\\Tools',
    ]);
  });

  it('F-2201 §9: a non-empty setting logs the configuration file in use, expanded', async () => {
    const {searched} = await located({configFile: '~/cfg'});
    deepStrictEqual(searched[0], 'SSH configuration file in use: /home/a/cfg');
  });

  it('F-2201 §9: an absolute setting is logged as typed', async () => {
    const {searched} = await located({configFile: '/etc/ssh/custom'});
    deepStrictEqual(
      searched[0],
      'SSH configuration file in use: /etc/ssh/custom',
    );
  });

  it('F-2201 §9: the configuration file line comes before the client search', async () => {
    const {searched} = await located({configFile: '~/cfg'});
    deepStrictEqual(searched.slice(0, 2), [
      'SSH configuration file in use: /home/a/cfg',
      'remote.SSH.path = ""',
    ]);
  });

  it('F-2202 §9: the connect timeout the lookup and the setting give is logged once the client is accepted, the host’s own before the setting’s', async () => {
    const setting = await located({connectTimeout: 30});
    const hosts = await located({
      connectTimeout: 30,
      lookup: {
        kind: 'exit',
        output: `${OPTIONS_TEXT}connecttimeout 7\n`,
        status: 0,
      },
    });
    deepStrictEqual(
      [setting, hosts].map(outcome =>
        outcome.searched.filter(line => line.startsWith('The connect timeout')),
      ),
      [
        ['The connect timeout in use is 30 seconds'],
        ['The connect timeout in use is 7 seconds'],
      ],
    );
  });

  it('F-2201 §9: an empty setting logs no configuration file line', async () => {
    const {searched} = await located();
    deepStrictEqual(
      searched.filter(line => line.startsWith('SSH configuration file')),
      [],
    );
  });

  it('F-2201 §9: an invalid setting logs no configuration file line', async () => {
    const {searched} = await located({configFile: 'relative/cfg'});
    deepStrictEqual(searched, []);
  });

  it('F-2101 §9: a rejected banner says why', async () => {
    const {searched} = await located({
      checks: {
        [SSH_PROGRAM]: {
          kind: 'exit',
          errorOutput: 'PuTTY Release 0.81',
          status: 0,
        },
      },
    });
    deepStrictEqual(
      searched.filter(line => line.includes('was rejected')),
      ['ssh client ssh was rejected: its banner does not name OpenSSH'],
    );
  });

  it('F-2101 §9: a failed check gives its exit status', async () => {
    const {searched} = await located({
      checks: {
        [SSH_PROGRAM]: {kind: 'exit', errorOutput: BANNER, status: 1},
      },
    });
    deepStrictEqual(
      searched.filter(line => line.includes('was rejected')),
      ['ssh client ssh was rejected: exit status 1'],
    );
  });

  it('F-2101 §9: a check that outlasts its bound says it timed out', async () => {
    const {searched} = await located({checks: {[SSH_PROGRAM]: {kind: 'hang'}}});
    deepStrictEqual(
      searched.filter(line => line.includes('was rejected')),
      ['ssh client ssh was rejected: it timed out'],
    );
  });

  it('F-2101 §9: a check that a signal ended says so', async () => {
    const {searched} = await located({
      checks: {
        [SSH_PROGRAM]: {kind: 'exit', errorOutput: BANNER, status: undefined},
      },
    });
    deepStrictEqual(
      searched.filter(line => line.includes('was rejected')),
      ['ssh client ssh was rejected: it was ended by a signal'],
    );
  });

  it('F-2101 §9: the banner is read from standard error only', async () => {
    const {searched} = await located({
      checks: {[SSH_PROGRAM]: {kind: 'exit', output: BANNER, status: 0}},
    });
    deepStrictEqual(
      searched.filter(line => line.startsWith('ssh client:')),
      ['ssh client: (no banner)'],
    );
  });

  it('F-2101 §9: the candidate whose banner is on standard output only is still used', async () => {
    const {searched} = await located({
      checks: {[SSH_PROGRAM]: {kind: 'exit', output: BANNER, status: 0}},
    });
    deepStrictEqual(searched.at(-2), 'Using ssh client: ssh');
  });

  it('F-2101 §9: the first non-empty line of standard error is the banner', async () => {
    const {searched} = await located({
      checks: {
        [SSH_PROGRAM]: {
          kind: 'exit',
          errorOutput: `\n\n${BANNER}\nmore\n`,
          status: 0,
        },
      },
    });
    deepStrictEqual(
      searched.filter(line => line.startsWith('ssh client:')),
      [`ssh client: ${BANNER}`],
    );
  });

  it('F-2101 §9: a rejected candidate that did not come from the setting has no "not a valid" line', async () => {
    const {searched} = await located({checks: {}});
    deepStrictEqual(
      searched.filter(line => line.includes('not a valid SSH binary')),
      [],
    );
  });

  it('F-2101 §9: no candidate accepted writes no "Using" line', async () => {
    const {searched} = await located({checks: {}});
    deepStrictEqual(
      searched.filter(line => line.startsWith('Using ssh client')),
      [],
    );
  });
});

/** The bare name the copy program has when the client was found on the PATH. */
const SCP_PROGRAM = 'scp';

describe('the scp the connect copies with (card connect-120)', () => {
  /** Whether the check finds `scp` startable, with the programs `checks` answers and the sibling of a configured ssh kept. */
  async function startable(
    checks: Readonly<Record<string, Answer>>,
    kept: string | undefined,
  ): Promise<[boolean, string[]]> {
    const seen: Seen = {started: [], killed: [], environments: []};
    const state: ConnectState = {};
    if (kept !== undefined) {
      state.programs = {sshProgram: '/c/ssh', scpProgram: kept};
    }
    const check = scpStartableOf({
      settingValue: () => '',
      ptySetting: () => false,
      configFile: () => '',
      mode: () => 'shared',
      connectTimeout: () => undefined,
      ...plainClientSearch(),
      platform: 'linux',
      homeFolder: '/home/a',
      spawner: spawnerOf(checks, LOOKUP, seen),
      processEnvironment: {},
      checkMilliseconds: 20,
      state,
      logger: createLogger(new MemorySink(), {
        minimumLevel: (): Level => 'info',
      }),
    });
    return [await check(), seen.started];
  }

  it('F-2405 AC-14: the sibling of a configured ssh that starts is found, and one that cannot start is not', async () => {
    deepStrictEqual(
      [
        await startable({'/c/scp': {kind: 'exit', status: 1}}, '/c/scp'),
        await startable({}, '/c/scp'),
      ],
      [
        [true, ['/c/scp ']],
        [false, []],
      ],
    );
  });

  it('F-2405 AC-14: with no ssh kept the scp on the PATH is the one asked for', async () => {
    deepStrictEqual(
      await startable({[SCP_PROGRAM]: {kind: 'exit', status: 1}}, undefined),
      [true, ['scp ']],
    );
  });
});

describe('the connection sharing a Windows client turns off (F-2102 BR-14)', () => {
  /** The scenario of a client on `platform` that has an accepted ssh. */
  function clientOf(platform: 'linux' | 'windows' | 'macOS'): Scenario {
    return platform === 'windows'
      ? {
          platform,
          searchPath: 'C:\\a',
          files: ['C:\\a\\ssh.exe'],
          checks: {'C:\\a\\ssh.exe': OPENSSH},
        }
      : {platform};
  }

  /** The lines of the log that say a configuration's sharing was turned off, for the options `ssh -G` printed. */
  async function sharingLines(
    sharing: string,
    platform: 'linux' | 'windows' | 'macOS' = 'windows',
  ): Promise<string[]> {
    const {searched} = await located({
      ...clientOf(platform),
      lookup: {
        kind: 'exit',
        output: `${OPTIONS_TEXT}${sharing}`,
        status: 0,
      },
    });
    return searched.filter(line => line.includes('turned off'));
  }

  it('BR-14: the line names ControlMaster, ControlPath or both, with the host as the connect names it, once for the attempt', async () => {
    deepStrictEqual(
      [
        await sharingLines('controlmaster auto\n'),
        await sharingLines('controlmaster false\ncontrolpath /c/cm\n'),
        await sharingLines('controlmaster auto\ncontrolpath /c/cm\n'),
      ],
      [
        [
          "the configuration's ControlMaster was turned off for dev: the Windows OpenSSH client has no connection sharing",
        ],
        [
          "the configuration's ControlPath was turned off for dev: the Windows OpenSSH client has no connection sharing",
        ],
        [
          "the configuration's ControlMaster and ControlPath were turned off for dev: the Windows OpenSSH client has no connection sharing",
        ],
      ],
    );
  });

  it('BR-14: no line with the sharing off, and none on Linux or macOS whatever the configuration asks for', async () => {
    deepStrictEqual(
      [
        await sharingLines('controlmaster false\n'),
        await sharingLines(''),
        await sharingLines('controlmaster auto\ncontrolpath /c/cm\n', 'linux'),
        await sharingLines('controlmaster auto\ncontrolpath /c/cm\n', 'macOS'),
      ],
      [[], [], [], []],
    );
  });

  it('BR-14: the options the connect keeps are the ones ssh -G printed, the sharing included', async () => {
    const {state} = await located({
      ...clientOf('windows'),
      lookup: {
        kind: 'exit',
        output: `${OPTIONS_TEXT}controlmaster auto\ncontrolpath /c/cm\n`,
        status: 0,
      },
    });
    deepStrictEqual(
      [state.effective?.controlMaster, state.effective?.controlPath],
      ['auto', '/c/cm'],
    );
  });
});
