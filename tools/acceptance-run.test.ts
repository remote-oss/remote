/**
 * @fileoverview The run identity, the shared start of the SSH host and the clean-up (card tooling-10), against a
 * fake CommandRunner that records each call and answers from a script.
 */

import {
  deepStrictEqual,
  notStrictEqual,
  strictEqual,
  throws,
} from 'node:assert';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  acceptanceRunId,
  aptFetchLinesOf,
  buildDevContainerImage,
  cleanJob,
  cleanPodmanRun,
  cleanRun,
  CLUSTER_LABEL,
  clusterNameOf,
  connectRunNetwork,
  createdSecondsOf,
  HOST_EPHEMERAL_RANGE,
  hostImageOf,
  type HostContainer,
  loadImageIntoPodman,
  NETWORK_AGE_FORMAT,
  newPassword,
  requirePodman,
  RUN_LABEL,
  runFolderBase,
  runNetworkOf,
  startHostContainer,
  sweepStaleRunObjects,
  usesHostNetworking,
} from './acceptance-run.ts';
import {
  checked,
  checkedResult,
  type CommandResult,
  type CommandRunner,
  runCommand,
} from './command-runner.ts';
import {HOST_BASE_VARIANTS} from './host-variants.ts';
import {KEEPS_MODES} from './platform-scope.ts';

const RUN_ID = '77-2';

/** The command arguments of one recorded call. */
interface RecordedCall {
  program: string;
  argv: string[];
}

/** A scripted CommandRunner: it records each call and answers from a list of results, one per call. */
interface ScriptedCommands {
  readonly calls: RecordedCall[];
  /** Queues a successful answer with the given standard output and error. */
  passes(stdout?: string, stderr?: string): void;
  /** Queues a failed answer with the given status and standard error. */
  fails(status: number, stderr: string): void;
  /** The arguments of the calls made to one program, in order. */
  callsOf(program: string): string[][];
}

/** Makes the scripted runner; a call past the script is a bug in the test. */
function scriptedCommands(): ScriptedCommands & CommandRunner {
  const calls: RecordedCall[] = [];
  const script: CommandResult[] = [];

  function command(program: string, argv: readonly string[]): CommandResult {
    calls.push({program, argv: [...argv]});
    if (program === 'ssh-keygen') {
      // The real ssh-keygen writes the key named by -f and its public part next to it.
      const target = argv.indexOf('-f');
      const keyFile = target !== -1 ? argv[target + 1] : undefined;
      if (keyFile !== undefined) {
        writeFileSync(keyFile, 'private\n');
        writeFileSync(`${keyFile}.pub`, 'ssh-ed25519 AAAA acceptance\n');
      }
    }
    const answer = script.shift();
    if (answer === undefined) {
      throw new Error(`no scripted answer for ${program} ${argv.join(' ')}`);
    }
    return answer;
  }

  function passes(stdout = '', stderr = ''): void {
    script.push({status: 0, stdout, stderr});
  }

  function fails(status: number, stderr: string): void {
    script.push({status, stdout: '', stderr});
  }

  function callsOf(program: string): string[][] {
    return calls
      .filter(call => call.program === program)
      .map(call => call.argv);
  }

  return Object.assign(command, {calls, passes, fails, callsOf});
}

describe('runFolderBase (card tooling-195)', () => {
  it("#2350: the run's folder is made in /tmp on macOS, whose own temporary folder is too long for the editor's socket, and in the temporary folder elsewhere", () => {
    deepStrictEqual(
      (['darwin', 'linux', 'win32'] as const).map(platform =>
        runFolderBase(platform, {}),
      ),
      ['/tmp', tmpdir(), tmpdir()],
    );
  });

  it('#2763: HARNESS_RUN_BASE chooses the folder on every platform, and an empty value counts as unset', () => {
    deepStrictEqual(
      [
        ...(['darwin', 'linux', 'win32'] as const).map(platform =>
          runFolderBase(platform, {HARNESS_RUN_BASE: '/tmp/colima'}),
        ),
        runFolderBase('darwin', {HARNESS_RUN_BASE: ''}),
      ],
      ['/tmp/colima', '/tmp/colima', '/tmp/colima', '/tmp'],
    );
  });
});

describe('acceptanceRunId (card tooling-10)', () => {
  it('gives the run id, the attempt and the job in CI', () => {
    strictEqual(
      acceptanceRunId(
        {
          GITHUB_RUN_ID: '77',
          GITHUB_RUN_ATTEMPT: '2',
          GITHUB_JOB: 'acceptance-server',
        },
        1,
      ),
      '77-2-acceptance-server',
    );
  });

  it('gives different ids for two jobs of one run', () => {
    notStrictEqual(
      acceptanceRunId(
        {
          GITHUB_RUN_ID: '77',
          GITHUB_RUN_ATTEMPT: '2',
          GITHUB_JOB: 'acceptance-slice-1',
        },
        1,
      ),
      acceptanceRunId(
        {
          GITHUB_RUN_ID: '77',
          GITHUB_RUN_ATTEMPT: '2',
          GITHUB_JOB: 'acceptance-server',
        },
        1,
      ),
    );
  });

  it('gives local-<process id> when the job is empty', () => {
    strictEqual(
      acceptanceRunId(
        {GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2', GITHUB_JOB: ''},
        4242,
      ),
      'local-4242',
    );
  });

  it('gives local-<process id> without the GitHub variables', () => {
    strictEqual(acceptanceRunId({}, 4242), 'local-4242');
  });

  it('gives local-<process id> when the attempt is empty', () => {
    strictEqual(
      acceptanceRunId({GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: ''}, 4242),
      'local-4242',
    );
  });

  it('gives local-<process id> when the job is absent', () => {
    strictEqual(
      acceptanceRunId({GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2'}, 4242),
      'local-4242',
    );
  });

  it('gives local-<process id> when the run id is empty', () => {
    strictEqual(
      acceptanceRunId({GITHUB_RUN_ID: '', GITHUB_RUN_ATTEMPT: '2'}, 4242),
      'local-4242',
    );
  });

  it('gives local-<process id> when the attempt is absent', () => {
    strictEqual(acceptanceRunId({GITHUB_RUN_ID: '77'}, 4242), 'local-4242');
  });
});

describe('hostImageOf (card tooling-10)', () => {
  it('tags the shared host image with the run id', () => {
    strictEqual(hostImageOf('77-2'), 'remote-oss-acceptance-host:77-2');
  });
});

describe('checked (card tooling-10)', () => {
  it('throws naming the program, its arguments, the status and the standard error', () => {
    const scripted = scriptedCommands();
    scripted.fails(1, 'bad');
    let message = '';
    try {
      checked(scripted, 'ssh-keygen', ['-t', 'ed25519']);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    deepStrictEqual(
      {message, calls: scripted.calls},
      {
        message: 'ssh-keygen -t ed25519 failed (1): bad',
        calls: [{program: 'ssh-keygen', argv: ['-t', 'ed25519']}],
      },
    );
  });
});

describe('checkedResult (#3536)', () => {
  it('gives the standard output and error of a command that succeeded', () => {
    const scripted = scriptedCommands();
    scripted.passes('out\n', 'progress\n');
    deepStrictEqual(checkedResult(scripted, 'docker', ['build']), {
      status: 0,
      stdout: 'out\n',
      stderr: 'progress\n',
    });
  });
});

/** A host build's plain progress on standard error, its apt step on the runner's mirror after two failed attempts. */
const APT_FETCH_BUILD = [
  '#1 [internal] load build definition from Dockerfile',
  '#8 [stage-0 3/6] RUN apt-fetch openssh-server openssh-client',
  '#8 0.214 apt-fetch: the Ubuntu sources point at http://azure.archive.ubuntu.com/ubuntu',
  '#8 0.402 Hit:1 http://azure.archive.ubuntu.com/ubuntu resolute InRelease',
  '#8 20.13 apt-fetch: attempt 1 failed; the next in 15 s\r',
  '#8 95.7 apt-fetch: attempt 2 failed; the next in 60 s',
  '#8 DONE 158.3s',
  '',
].join('\n');

describe('aptFetchLinesOf (#3536)', () => {
  it('takes the apt-fetch lines of a plain-progress build, the mirror and the failed attempts, in order', () => {
    deepStrictEqual(aptFetchLinesOf(APT_FETCH_BUILD), [
      'apt-fetch: the Ubuntu sources point at http://azure.archive.ubuntu.com/ubuntu',
      'apt-fetch: attempt 1 failed; the next in 15 s',
      'apt-fetch: attempt 2 failed; the next in 60 s',
    ]);
  });

  it('takes none from a cached step, the step that names the command, or a line without the step prefix at its start', () => {
    deepStrictEqual(
      aptFetchLinesOf(
        [
          '#8 [stage-0 3/6] RUN apt-fetch openssh-server',
          '#8 CACHED',
          'apt-fetch: the Ubuntu sources point at http://azure.archive.ubuntu.com/ubuntu',
          'echo #8 0.214 apt-fetch: the Ubuntu sources point at http://azure.archive.ubuntu.com/ubuntu',
        ].join('\n'),
      ),
      [],
    );
  });
});

/** The scripted commands of a successful start: build, key, run, the range inside, port. */
function startingCommands(): ScriptedCommands & CommandRunner {
  const scripted = scriptedCommands();
  scripted.passes(); // docker build
  scripted.passes(); // ssh-keygen
  scripted.passes('c123\n'); // docker run
  scripted.passes('47000\t60999\n'); // docker exec: the range inside
  scripted.passes('127.0.0.1:49153\n'); // docker port
  return scripted;
}

describe('startHostContainer (card tooling-10)', () => {
  it('passes the extra arguments to docker run, before the image (card tooling-14)', () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const scripted = startingCommands();
      startHostContainer(scripted, '/root', RUN_ID, runFolder, [
        '--env',
        'HOST_FETCH=curl',
      ]);
      deepStrictEqual(
        scripted
          .callsOf('docker')
          .find(argv => argv[0] === 'run')
          ?.slice(-4),
        [
          '127.0.0.1::22',
          '--env',
          'HOST_FETCH=curl',
          'remote-oss-acceptance-host:77-2',
        ],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("builds the run's image, makes the run's key and runs the labelled container", () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const scripted = startingCommands();

      const host: HostContainer = startHostContainer(
        scripted,
        '/root',
        RUN_ID,
        runFolder,
      );

      deepStrictEqual(
        {
          host,
          build: scripted.callsOf('docker').filter(argv => argv[0] === 'build'),
          runCall: scripted.callsOf('docker').filter(argv => argv[0] === 'run'),
        },
        {
          host: {
            container: 'c123',
            port: 49153,
            keyFile: path.join(runFolder, 'id_ed25519'),
            passwordFile: path.join(runFolder, 'password'),
            totpFile: path.join(runFolder, 'totp-secret'),
            aptFetchLines: [],
          },
          build: [
            [
              'build',
              '--load',
              '--progress=plain',
              '--tag',
              'remote-oss-acceptance-host:77-2',
              path.join('/root', 'tests', 'acceptance', 'host'),
            ],
          ],
          runCall: [
            [
              'run',
              '--detach',
              '--rm',
              '--label',
              'remote-oss.acceptance.run=77-2',
              '--env',
              'AUTHORIZED_KEY=ssh-ed25519 AAAA acceptance',
              '--env-file',
              path.join(runFolder, 'host.env'),
              '--cap-add',
              'NET_ADMIN',
              '--sysctl',
              'net.ipv4.ip_local_port_range=47000 60999',
              '--tmpfs',
              '/mnt/small:rw,exec,size=150m,mode=1777',
              '--publish',
              '127.0.0.1::22',
              'remote-oss-acceptance-host:77-2',
            ],
          ],
        },
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });
});

/** The message of the error `start` throws, or undefined when it does not. */
function failureOf(start: () => unknown): string | undefined {
  try {
    start();
    return undefined;
  } catch (caught) {
    return (caught as Error).message;
  }
}

describe("the host container's ephemeral port range (card #2683)", () => {
  it("is read inside the container after it starts, and a range other than the run's ends the start", () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const scripted = scriptedCommands();
      scripted.passes(); // docker build
      scripted.passes(); // ssh-keygen
      scripted.passes('c123\n'); // docker run
      scripted.passes('32768\t60999\n'); // docker exec: the kernel's default
      deepStrictEqual(
        [
          failureOf(() =>
            startHostContainer(scripted, '/root', RUN_ID, runFolder),
          )?.split(': the setting')[0],
          scripted.callsOf('docker').filter(argv => argv[0] === 'exec'),
        ],
        [
          `the host container's ephemeral port range is "32768 60999", not "47000 60999"`,
          [['exec', 'c123', 'cat', '/proc/sys/net/ipv4/ip_local_port_range']],
        ],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('is never a setting of the host network: both spellings of host networking end the start before anything runs', () => {
    const scripted = scriptedCommands();
    deepStrictEqual(
      [
        [
          ['--network=host'],
          ['--net=host'],
          ['--network', 'host'],
          ['--net', 'host'],
          ['--network', 'bridge'],
          ['--env', 'HOST=host'],
        ].map(usesHostNetworking),
        failureOf(() =>
          startHostContainer(scripted, '/root', RUN_ID, tmpdir(), [
            '--network',
            'host',
          ]),
        )?.includes("ask for the host's network"),
        scripted.callsOf('docker'),
      ],
      [[true, true, true, true, false, false], true, []],
    );
  });

  it("is not combined with host networking by any caller: the files that build a host container's arguments name no network", () => {
    const named = [
      'acceptance.ts',
      'acceptance-keys.ts',
      'acceptance-downloads.ts',
    ].filter(file =>
      /'--(?:network|net)(?:=host)?'/u.test(
        readFileSync(path.join(import.meta.dirname, file), 'utf8'),
      ),
    );
    deepStrictEqual([named, HOST_EPHEMERAL_RANGE], [[], '47000 60999']);
  });
});

describe('the Ubuntu host (card tooling-70)', () => {
  it("builds from host-ubuntu under its own tag, with the Alpine host's folder as alpine-host (tooling-75), and a second start in the run folder keeps the run key and password", () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const alpine = startHostContainer(
        startingCommands(),
        '/root',
        RUN_ID,
        runFolder,
      );
      const password = readFileSync(alpine.passwordFile, 'utf8');
      const second = scriptedCommands();
      second.passes(); // docker build
      second.passes('c456\n'); // docker run
      second.passes('47000\t60999\n'); // docker exec: the range inside
      second.passes('127.0.0.1:49154\n'); // docker port
      const ubuntu = startHostContainer(
        second,
        '/root',
        RUN_ID,
        runFolder,
        [],
        'ubuntu-26.04',
      );
      deepStrictEqual(
        [
          second
            .callsOf('docker')
            .find(argv => argv[0] === 'build')
            ?.slice(-6),
          second.callsOf('ssh-keygen').length,
          readFileSync(ubuntu.passwordFile, 'utf8') === password,
          second
            .callsOf('docker')
            .find(argv => argv[0] === 'run')
            ?.at(-1),
          [ubuntu.container, ubuntu.port],
        ],
        [
          [
            'remote-oss-acceptance-host:77-2-ubuntu-26.04',
            '--build-context',
            `alpine-host=${path.join('/root', 'tests', 'acceptance', 'host')}`,
            '--build-context',
            `apt-host=${path.join('/root', 'tests', 'acceptance', 'host-ubuntu')}`,
            path.join('/root', 'tests', 'acceptance', 'host-ubuntu'),
          ],
          0,
          true,
          'remote-oss-acceptance-host:77-2-ubuntu-26.04',
          ['c456', 49154],
        ],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("names Alpine's host image by the run id alone and another base's with the base after it", () => {
    deepStrictEqual(
      [hostImageOf('77-2'), hostImageOf('77-2', 'ubuntu-26.04')],
      [
        'remote-oss-acceptance-host:77-2',
        'remote-oss-acceptance-host:77-2-ubuntu-26.04',
      ],
    );
  });

  it("gives the apt-fetch lines its image's build printed on standard error (#3536)", () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const scripted = scriptedCommands();
      scripted.passes('', APT_FETCH_BUILD); // docker build
      scripted.passes(); // ssh-keygen
      scripted.passes('c456\n'); // docker run
      scripted.passes('47000\t60999\n'); // docker exec: the range inside
      scripted.passes('127.0.0.1:49154\n'); // docker port
      const ubuntu = startHostContainer(
        scripted,
        '/root',
        RUN_ID,
        runFolder,
        [],
        'ubuntu-26.04',
      );
      deepStrictEqual(ubuntu.aptFetchLines, aptFetchLinesOf(APT_FETCH_BUILD));
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });
});

describe('newPassword (card tooling-17)', () => {
  it('makes 24 letters and digits', () => {
    strictEqual(/^[A-Za-z0-9]{24}$/.test(newPassword()), true);
  });

  it('draws every character from the whole alphabet of 62', () => {
    const limits: number[] = [];
    newPassword(limit => {
      limits.push(limit);
      return limit - 1;
    });
    deepStrictEqual([new Set(limits), limits.length], [new Set([62]), 24]);
  });

  it('maps the draw 0 to A, 25 to Z, 26 to a, 51 to z, 52 to 0 and 61 to 9', () => {
    const draws = [0, 25, 26, 51, 52, 61];
    strictEqual(newPassword(() => draws.shift() ?? 0).slice(0, 6), 'AZaz09');
  });

  it('differs between two calls', () => {
    notStrictEqual(newPassword(), newPassword());
  });
});

describe('the one-time-code secret of the start (card tooling-34)', () => {
  it('is 32 characters of base32 in its file, mode 600, and a second start in the run folder keeps it', () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    try {
      const first = startHostContainer(
        startingCommands(),
        '/root',
        RUN_ID,
        runFolder,
      );
      const secret = readFileSync(first.totpFile, 'utf8');
      const again = scriptedCommands();
      again.passes(); // docker build
      again.passes('c456\n'); // docker run, the run's key kept
      again.passes('47000\t60999\n'); // docker exec: the range inside
      again.passes('127.0.0.1:49154\n'); // docker port
      const second = startHostContainer(again, '/root', RUN_ID, runFolder);
      deepStrictEqual(
        [
          /^[A-Z2-7]{32}$/.test(secret),
          KEEPS_MODES ? statSync(first.totpFile).mode & 0o777 : undefined,
          readFileSync(second.totpFile, 'utf8'),
        ],
        [true, KEEPS_MODES ? 0o600 : undefined, secret],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });
});

describe('the password of the start (card tooling-17)', () => {
  /** Starts a host in a fresh run folder and gives back the folder, the host and the docker run call. */
  function started(): {
    runFolder: string;
    host: HostContainer;
    runCall: string[];
  } {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'acceptance-run-'));
    const scripted = startingCommands();
    const host = startHostContainer(scripted, '/root', RUN_ID, runFolder);
    return {
      runFolder,
      host,
      runCall: scripted.callsOf('docker').find(argv => argv[0] === 'run') ?? [],
    };
  }

  it('tooling-34: is the first of the two lines of the env file, HOST_PASSWORD=<password> and HOST_TOTP_SECRET=<secret>', () => {
    const {runFolder, host} = started();
    try {
      const password = readFileSync(host.passwordFile, 'utf8');
      const secret = readFileSync(host.totpFile, 'utf8');
      strictEqual(
        readFileSync(path.join(runFolder, 'host.env'), 'utf8'),
        `HOST_PASSWORD=${password}\nHOST_TOTP_SECRET=${secret}\n`,
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('is the bare password, of 24 letters and digits, in the password file', () => {
    const {runFolder, host} = started();
    try {
      strictEqual(
        /^[A-Za-z0-9]{24}$/.test(readFileSync(host.passwordFile, 'utf8')),
        true,
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('is kept in files of mode 600', () => {
    const {runFolder, host} = started();
    try {
      deepStrictEqual(
        [
          KEEPS_MODES ? statSync(host.passwordFile).mode & 0o777 : undefined,
          KEEPS_MODES
            ? statSync(path.join(runFolder, 'host.env')).mode & 0o777
            : undefined,
        ],
        [KEEPS_MODES ? 0o600 : undefined, KEEPS_MODES ? 0o600 : undefined],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('never appears in the docker command line', () => {
    const {runFolder, host, runCall} = started();
    try {
      const password = readFileSync(host.passwordFile, 'utf8');
      strictEqual(
        runCall.some(argument => argument.includes(password)),
        false,
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });
});

const NETWORK = 'remote-oss-acceptance-77-2';

/** The `docker network inspect` that finds the run's network already there, or not. */
const NETWORKS_OF_ANY_RUN = [
  'network',
  'ls',
  '--quiet',
  '--filter',
  `label=${RUN_LABEL}`,
];

describe('the run network (card tooling-47)', () => {
  it('tooling-47: the network is named after the run', () => {
    strictEqual(runNetworkOf(RUN_ID), NETWORK);
  });

  /** A creation time `seconds` before `nowMilliseconds`, as `{{json .Created}}` prints it. */
  function agedBy(nowMilliseconds: number, seconds: number): string {
    return JSON.stringify(
      new Date(nowMilliseconds - seconds * 1000).toISOString(),
    );
  }

  it('a creation time reads as seconds from its JSON string, and anything else as none', () => {
    deepStrictEqual(
      ['"2026-10-20T19:40:54Z"', '"later"', '12', 'later'].map(field =>
        createdSecondsOf(field),
      ),
      [
        Date.parse('2026-10-20T19:40:54Z') / 1000,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it("the network age format is one the daemon formats, and its creation time reads back as now's", function () {
    // A real daemon's first calls can take seconds on a busy hosted runner, past mocha's 10 s.
    this.timeout(60_000);
    if (runCommand('docker', ['info', '--format', '{{.ID}}']).status !== 0) {
      this.skip();
    }
    const name = `remote-oss-acceptance-format-${String(process.pid)}`;
    runCommand('docker', [
      'network',
      'create',
      '--label',
      `${RUN_LABEL}=format`,
      name,
    ]);
    try {
      const line = runCommand('docker', [
        'network',
        'inspect',
        '--format',
        NETWORK_AGE_FORMAT,
        name,
      ]).stdout.trim();
      const [created = '', containers = ''] = line.split(' ');
      const ageSeconds = Date.now() / 1000 - (createdSecondsOf(created) ?? 0);
      deepStrictEqual(
        [ageSeconds >= 0 && ageSeconds < 120, containers],
        [true, '0'],
      );
    } finally {
      runCommand('docker', ['network', 'rm', name]);
    }
  });

  it("tooling-76: on the daemon the sweep removes a plain container that another run left, from the container's own inspect line", function () {
    // A real daemon's first calls can take seconds on a busy hosted runner, past mocha's 10 s.
    this.timeout(60_000);
    if (runCommand('docker', ['info', '--format', '{{.ID}}']).status !== 0) {
      this.skip();
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'acceptance-sweep-'));
    const image = `remote-oss-acceptance-empty:${String(process.pid)}`;
    // An image of no files, made from an empty archive, so that the row needs no registry.
    writeFileSync(path.join(folder, 'empty.tar'), Buffer.alloc(1024));
    checked(runCommand, 'docker', [
      'image',
      'import',
      path.join(folder, 'empty.tar'),
      image,
    ]);
    const containerId = checked(runCommand, 'docker', [
      'create',
      '--label',
      `${RUN_LABEL}=other-run`,
      image,
      '/none',
    ]).trim();
    try {
      const created =
        Date.parse(
          checked(runCommand, 'docker', [
            'inspect',
            '--format',
            '{{.Created}}',
            containerId,
          ]).trim(),
        ) / 1000;
      // The daemon's own listing, narrowed to this row's container and to no image, so that the sweep never reaches
      // the objects of a run that is going on the same daemon.
      function narrowed(
        program: string,
        programArguments: readonly string[],
      ): CommandResult {
        const result = runCommand(program, programArguments);
        if (programArguments[0] === 'ps') {
          return {
            ...result,
            stdout: result.stdout
              .split('\n')
              .filter(
                line =>
                  containerId.startsWith(line.trim()) && line.trim() !== '',
              )
              .join('\n'),
          };
        }
        return programArguments[0] === 'image' && programArguments[1] === 'ls'
          ? {...result, stdout: ''}
          : result;
      }
      sweepStaleRunObjects(narrowed, 'this-run', created + 3 * 3600);
      deepStrictEqual(
        checked(runCommand, 'docker', [
          'ps',
          '--all',
          '--quiet',
          '--filter',
          `id=${containerId}`,
        ]).trim(),
        '',
      );
    } finally {
      runCommand('docker', ['rm', '--force', containerId]);
      runCommand('docker', ['image', 'rm', '--force', image]);
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('tooling-47: connectRunNetwork creates the labelled network once, connects the host and gives its address', () => {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker network ls, the sweep
    scripted.fails(1, 'No such network'); // docker network inspect
    scripted.passes(); // docker network create
    scripted.passes(); // docker network connect
    scripted.passes('172.18.0.2\n'); // docker inspect, the address

    const address = connectRunNetwork(scripted, RUN_ID, 'c1');

    deepStrictEqual(
      [address, scripted.calls],
      [
        '172.18.0.2',
        [
          {program: 'docker', argv: NETWORKS_OF_ANY_RUN},
          {program: 'docker', argv: ['network', 'inspect', NETWORK]},
          {
            program: 'docker',
            argv: [
              'network',
              'create',
              '--label',
              `${RUN_LABEL}=${RUN_ID}`,
              NETWORK,
            ],
          },
          {program: 'docker', argv: ['network', 'connect', NETWORK, 'c1']},
          {
            program: 'docker',
            argv: [
              'inspect',
              '--format',
              `{{(index .NetworkSettings.Networks "${NETWORK}").IPAddress}}`,
              'c1',
            ],
          },
        ],
      ],
    );
  });

  it('tooling-47: a second host of the run joins the network that is there and creates none', () => {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker network ls, the sweep
    scripted.passes(); // docker network inspect: it exists
    scripted.passes(); // docker network connect
    scripted.passes('172.18.0.3\n'); // docker inspect, the address

    const address = connectRunNetwork(scripted, RUN_ID, 'c2');

    deepStrictEqual(
      [
        address,
        scripted.calls.some(call => call.argv.includes('create')),
        scripted.calls.map(call => call.argv.slice(0, 2).join(' ')),
      ],
      [
        '172.18.0.3',
        false,
        [
          'network ls',
          'network inspect',
          'network connect',
          'inspect --format',
        ],
      ],
    );
  });

  it('tooling-47: the opening sweep removes a labelled network older than two hours with no container, before the run creates its own', () => {
    const scripted = scriptedCommands();
    const nowMilliseconds = 1_000_000_000;
    scripted.passes('stale1\n'); // docker network ls, the sweep
    scripted.passes(`${agedBy(nowMilliseconds, 7201)} 0\n`); // docker network inspect stale1
    scripted.passes(); // docker network rm stale1
    scripted.fails(1, 'No such network'); // docker network inspect, the run's
    scripted.passes(); // docker network create
    scripted.passes(); // docker network connect
    scripted.passes('172.18.0.2\n'); // docker inspect, the address

    connectRunNetwork(scripted, RUN_ID, 'c1', () => nowMilliseconds);

    deepStrictEqual(
      [
        scripted.calls.map(call => call.argv.slice(0, 2).join(' ')),
        scripted.calls[2]?.argv,
      ],
      [
        [
          'network ls',
          'network inspect',
          'network rm',
          'network inspect',
          'network create',
          'network connect',
          'inspect --format',
        ],
        ['network', 'rm', 'stale1'],
      ],
    );
  });

  it('tooling-47: the sweep leaves a younger network, one with a container, and one it cannot read or date', () => {
    const scripted = scriptedCommands();
    const nowMilliseconds = 1_000_000_000;
    scripted.passes('young\nbusy\nunreadable\nodd\nundated\n'); // docker network ls
    scripted.passes(`${agedBy(nowMilliseconds, 7199)} 0\n`); // young
    scripted.passes(`${agedBy(nowMilliseconds, 9000)} 1\n`); // busy
    scripted.fails(1, 'No such network'); // unreadable
    scripted.passes('not two numbers\n'); // odd
    scripted.passes('"yesterday" 0\n'); // undated
    scripted.fails(1, 'No such network'); // docker network inspect, the run's
    scripted.passes(); // docker network create
    scripted.passes(); // docker network connect
    scripted.passes('172.18.0.2\n'); // docker inspect, the address

    connectRunNetwork(scripted, RUN_ID, 'c1', () => nowMilliseconds);

    deepStrictEqual(
      scripted.calls.filter(
        call => call.argv[0] === 'network' && call.argv[1] === 'rm',
      ),
      [],
    );
  });

  it('tooling-47: a stale network that another job removed first does not fail the sweep', () => {
    const scripted = scriptedCommands();
    const nowMilliseconds = 1_000_000_000;
    scripted.passes('gone\n'); // docker network ls
    scripted.passes(`${agedBy(nowMilliseconds, 8000)} 0\n`); // docker network inspect
    scripted.fails(1, 'No such network'); // docker network rm: already removed
    scripted.fails(1, 'No such network'); // docker network inspect, the run's
    scripted.passes(); // docker network create
    scripted.passes(); // docker network connect
    scripted.passes('172.18.0.2\n'); // docker inspect, the address

    strictEqual(
      connectRunNetwork(scripted, RUN_ID, 'c1', () => nowMilliseconds),
      '172.18.0.2',
    );
  });

  it('tooling-47: a host with no address on the run network throws, naming the container and the network', () => {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker network ls
    scripted.fails(1, 'No such network'); // docker network inspect
    scripted.passes(); // docker network create
    scripted.passes(); // docker network connect
    scripted.passes('  \n'); // docker inspect: no address

    throws(
      () => {
        connectRunNetwork(scripted, RUN_ID, 'c1');
      },
      {message: `the host c1 has no address on ${NETWORK}`},
    );
  });

  it('tooling-47: a network that cannot be created fails the run with the error', () => {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker network ls
    scripted.fails(1, 'No such network'); // docker network inspect
    scripted.fails(1, 'all predefined address pools have been fully subnetted'); // docker network create

    throws(() => {
      connectRunNetwork(scripted, RUN_ID, 'c1');
    }, /network create .* all predefined address pools have been fully subnetted/);
  });
});

/** Scripts the answers of one clean-up: what the first listings hold and what the second listings still hold. */
function scriptCleanRun(
  scripted: ReturnType<typeof scriptedCommands>,
  state: {
    containers?: string[];
    nodes?: string[];
    networks?: string[];
    volumes?: string[];
    leftContainers?: string;
    leftNetworks?: string;
    leftVolumes?: string;
    imageGone?: boolean;
  } = {},
): void {
  const {
    containers = [],
    nodes = [],
    networks = [],
    volumes = [],
    leftContainers = '',
    leftNetworks = '',
    leftVolumes = '',
  } = state;
  scripted.passes(''); // docker ps, the dev containers' images
  scripted.passes(containers.map(name => `${name}\n`).join('')); // docker ps, the first listing
  containers.forEach(() => {
    scripted.passes();
  }); // docker rm --force
  scripted.passes(nodes.map(name => `${name}\n`).join('')); // docker ps, the nodes of the run's cluster
  nodes.forEach(() => {
    scripted.passes();
  }); // docker rm --force, a node
  scripted.passes(networks.map(name => `${name}\n`).join('')); // docker network ls, the run's networks
  networks.forEach(() => {
    scripted.passes();
  }); // docker network rm
  scripted.passes(volumes.map(name => `${name}\n`).join('')); // docker volume ls, the run's volumes
  volumes.forEach(() => {
    scripted.passes();
  }); // docker volume rm
  scripted.passes(); // pkill
  scripted.passes(); // pkill, stale editors
  for (let index = 0; index <= HOST_BASE_VARIANTS.length; index += 1) {
    // docker image rm --force, the host tag of each base and the dev container tag
    if (state.imageGone) {
      scripted.fails(1, 'No such image');
    } else {
      scripted.passes();
    }
  }
  scripted.passes(leftContainers); // docker ps, the second listing
  scripted.passes(leftNetworks); // docker network ls, the second listing
  scripted.passes(leftVolumes); // docker volume ls, the second listing
}

/** The container and network removals among `calls`, each as its arguments joined. */
function removalsOf(calls: readonly RecordedCall[]): string[] {
  return calls
    .filter(
      call =>
        call.argv[0] === 'rm' ||
        (call.argv[0] === 'network' && call.argv[1] === 'rm'),
    )
    .map(call => call.argv.join(' '));
}

describe('cleanRun (card tooling-10)', () => {
  it("removes the run's containers by label and its image tag, then proves nothing is left", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {containers: ['c1', 'c2']});

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(scripted.calls, [
      {
        program: 'docker',
        argv: [
          'ps',
          '--all',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
          '--filter',
          'label=remote-oss.acceptance.devcontainer=1',
          '--format',
          '{{.Image}}',
        ],
      },
      {
        program: 'docker',
        argv: [
          'ps',
          '--all',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
      {program: 'docker', argv: ['rm', '--force', '--volumes', 'c1']},
      {program: 'docker', argv: ['rm', '--force', '--volumes', 'c2']},
      {
        program: 'docker',
        argv: [
          'ps',
          '--all',
          '--quiet',
          '--filter',
          `label=io.x-k8s.kind.cluster=${clusterNameOf(RUN_ID)}`,
        ],
      },
      {
        program: 'docker',
        argv: [
          'network',
          'ls',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
      {
        program: 'docker',
        argv: [
          'volume',
          'ls',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
      {
        program: 'pkill',
        argv: ['-f', '--', 'acceptance-77-2-[A-Za-z0-9]+/user-data'],
      },
      {
        program: 'pkill',
        argv: [
          '-O',
          '7200',
          '-f',
          '--',
          'acceptance-[0-9]+-[0-9]+-[A-Za-z0-9_-]+-[A-Za-z0-9]+/user-data',
        ],
      },
      {
        program: 'docker',
        argv: ['image', 'rm', '--force', 'remote-oss-acceptance-host:77-2'],
      },
      ...['ubuntu-26.04', 'ubuntu-18.04', 'debian-12'].map(base => ({
        program: 'docker',
        argv: [
          'image',
          'rm',
          '--force',
          `remote-oss-acceptance-host:77-2-${base}`,
        ],
      })),
      {
        program: 'docker',
        argv: [
          'image',
          'rm',
          '--force',
          'remote-oss-acceptance-devcontainer:77-2',
        ],
      },
      {
        program: 'docker',
        argv: [
          'ps',
          '--all',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
      {
        program: 'docker',
        argv: [
          'network',
          'ls',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
      {
        program: 'docker',
        argv: [
          'volume',
          'ls',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run=77-2',
        ],
      },
    ]);
  });

  it('does not throw when the image is already gone', () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {imageGone: true});

    cleanRun(scripted, RUN_ID);

    strictEqual(scripted.calls.length, 15);
  });

  it('tooling-74: a daemon the rows emptied, with no host, registry, network or image left, is clean and nothing is removed', () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {imageGone: true});

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(removalsOf(scripted.calls), []);
  });

  it("throws naming the container when one still carries the run's label", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {leftContainers: 'c9\n'});

    throws(
      () => {
        cleanRun(scripted, RUN_ID);
      },
      {message: 'the run 77-2 still owns containers after the clean-up: c9'},
    );
  });

  it("tooling-47: removes the run's networks after its containers and before the images", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {containers: ['c1'], networks: ['n1', 'n2']});

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(
      scripted.calls
        .filter(
          call =>
            (call.argv[0] === 'network' && call.argv[1] !== 'ls') ||
            call.argv[0] === 'rm' ||
            (call.argv[0] === 'image' && call.argv[1] === 'rm'),
        )
        .map(call => call.argv.join(' ')),
      [
        'rm --force --volumes c1',
        'network rm n1',
        'network rm n2',
        `image rm --force remote-oss-acceptance-host:${RUN_ID}`,
        `image rm --force remote-oss-acceptance-host:${RUN_ID}-ubuntu-26.04`,
        `image rm --force remote-oss-acceptance-host:${RUN_ID}-ubuntu-18.04`,
        `image rm --force remote-oss-acceptance-host:${RUN_ID}-debian-12`,
        `image rm --force remote-oss-acceptance-devcontainer:${RUN_ID}`,
      ],
    );
  });

  it("tooling-47: throws naming the network when one still carries the run's label", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {leftNetworks: 'n9\n'});

    throws(
      () => {
        cleanRun(scripted, RUN_ID);
      },
      {
        message: `the run ${RUN_ID} still owns networks after the clean-up: n9`,
      },
    );
  });

  it('tooling-47: names the containers and the networks when both are left', () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {leftContainers: 'c9\n', leftNetworks: 'n9\n'});

    throws(
      () => {
        cleanRun(scripted, RUN_ID);
      },
      {
        message: `the run ${RUN_ID} still owns containers after the clean-up: c9 and networks after the clean-up: n9`,
      },
    );
  });

  it("removes the run's labelled volumes, a Compose fixture's, after its networks and before the images", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {
      containers: ['c1'],
      networks: ['n1'],
      volumes: ['project_data', 'project_cache'],
    });

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(
      scripted.calls
        .filter(
          call =>
            (call.argv[0] === 'network' && call.argv[1] === 'rm') ||
            (call.argv[0] === 'volume' && call.argv[1] === 'rm') ||
            call.argv[0] === 'rm',
        )
        .map(call => call.argv.join(' ')),
      [
        'rm --force --volumes c1',
        'network rm n1',
        'volume rm --force project_data',
        'volume rm --force project_cache',
      ],
    );
  });

  it("throws naming the volume when one still carries the run's label", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {leftNetworks: 'n9\n', leftVolumes: 'v9\n'});

    throws(
      () => {
        cleanRun(scripted, RUN_ID);
      },
      {
        message: `the run ${RUN_ID} still owns networks after the clean-up: n9 and volumes after the clean-up: v9`,
      },
    );
  });

  it("prunes nothing and filters every container listing by the run's label or its cluster's name alone", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {containers: ['c1']});

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(
      {
        prunesNothing: scripted.calls.every(
          call =>
            !call.program.includes('prune') &&
            !call.argv.some(argValue => argValue.includes('prune')),
        ),
        listings: scripted.calls
          .filter(
            call =>
              call.program === 'docker' &&
              call.argv[0] === 'ps' &&
              call.argv.includes('--quiet'),
          )
          .map(call => call.argv),
      },
      {
        prunesNothing: true,
        listings: [
          [
            'ps',
            '--all',
            '--quiet',
            '--filter',
            `label=${RUN_LABEL}=${RUN_ID}`,
          ],
          [
            'ps',
            '--all',
            '--quiet',
            '--filter',
            `label=${CLUSTER_LABEL}=${clusterNameOf(RUN_ID)}`,
          ],
          [
            'ps',
            '--all',
            '--quiet',
            '--filter',
            `label=${RUN_LABEL}=${RUN_ID}`,
          ],
        ],
      },
    );
  });

  it("#3773: removes the nodes of the run's Kubernetes cluster, which carry the cluster's name and not the run's label, after the run's containers and before its networks", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted, {
      containers: ['c1'],
      nodes: ['node1'],
      networks: ['n1'],
    });

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(removalsOf(scripted.calls), [
      'rm --force --volumes c1',
      'rm --force --volumes node1',
      'network rm n1',
    ]);
  });

  it('does not throw when no editor of the run is running', () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted);

    cleanRun(scripted, RUN_ID);

    strictEqual(scripted.calls.length, 15);
  });

  it("containers-09: notes the run's dev containers' images before removing the containers, then removes them and the run's dev container tag", () => {
    const scripted = scriptedCommands();
    scripted.passes(
      'vsc-gate-image-0123-uid\nremote-oss-acceptance-devcontainer:77-2\n',
    ); // docker ps, the images
    scripted.passes('d1\nc1\n'); // docker ps, the run's containers
    scripted.passes(); // docker rm --force d1
    scripted.passes(); // docker rm --force c1
    scripted.passes(''); // docker ps, the nodes of the run's cluster
    scripted.passes(''); // docker network ls, the run's networks
    scripted.passes(''); // docker volume ls, the run's volumes
    scripted.passes(); // pkill
    scripted.passes(); // pkill, stale editors
    scripted.passes(); // docker image rm --force, the host
    scripted.passes(); // docker image rm --force, the Ubuntu 26.04 host
    scripted.passes(); // docker image rm --force, the Ubuntu 18.04 host
    scripted.passes(); // docker image rm --force, the Debian 12 host
    scripted.fails(1, 'image is being used'); // docker image rm --force, the uid image
    scripted.passes(); // docker image rm --force, the dev container tag
    scripted.passes(''); // docker ps, the second listing
    scripted.passes(''); // docker network ls, the second listing
    scripted.passes(''); // docker volume ls, the second listing

    cleanRun(scripted, RUN_ID);

    deepStrictEqual(
      scripted.calls
        .filter(call => call.argv[0] === 'image' || call.argv[0] === 'rm')
        .map(call => call.argv.at(-1)),
      [
        'd1',
        'c1',
        'remote-oss-acceptance-host:77-2',
        'remote-oss-acceptance-host:77-2-ubuntu-26.04',
        'remote-oss-acceptance-host:77-2-ubuntu-18.04',
        'remote-oss-acceptance-host:77-2-debian-12',
        'vsc-gate-image-0123-uid',
        'remote-oss-acceptance-devcontainer:77-2',
      ],
    );
  });
});

describe('cleanJob (#4465)', () => {
  it("#4465: a hostless job's clean-up ends the run's editors and asks no engine, Docker or Podman", () => {
    const scripted = scriptedCommands();
    scripted.passes(); // pkill
    scripted.passes(); // pkill, stale editors

    cleanJob(scripted, RUN_ID, true);

    deepStrictEqual(
      scripted.calls.map(call => call.program),
      ['pkill', 'pkill'],
    );
  });

  it("#4465: another job's clean-up removes the run's Docker objects first, then asks for a working Podman and leaves one that does not run", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted);
    scripted.fails(125, 'spawnSync podman ENOENT'); // podman ps, no working Podman

    cleanJob(scripted, RUN_ID, false);

    deepStrictEqual(
      [scripted.calls[0]?.program, scripted.callsOf('podman')],
      ['docker', [['ps', '--quiet']]],
    );
  });

  it("#4465: another job's clean-up with a working Podman removes what the run left in it, and its vscode volume stays", () => {
    const scripted = scriptedCommands();
    scriptCleanRun(scripted);
    scripted.passes(); // podman ps, a working Podman
    scripted.passes(); // podman ps, the images of the run's containers
    scripted.passes(); // podman ps, their ids
    scripted.passes(); // podman image ls
    scripted.passes('2026-01-01T00:00:00Z\n'); // podman volume inspect vscode
    scripted.passes(); // podman ps, what is left

    cleanJob(scripted, RUN_ID, false);

    deepStrictEqual(
      scripted.callsOf('podman').map(argv => argv.slice(0, 2).join(' ')),
      [
        'ps --quiet',
        'ps --all',
        'ps --all',
        'image ls',
        'volume inspect',
        'ps --all',
      ],
    );
  });
});

describe('the dev container image and its sweep (card containers-09)', () => {
  /** Now, in seconds: 2026-10-14T12:00:00Z. */
  const NOW_SECONDS = Date.parse('2026-10-14T12:00:00Z') / 1000;

  it('containers-09: builds the image from the devcontainer-image folder with the run label, the dev container label and the run tag', () => {
    const scripted = scriptedCommands();
    scripted.passes();

    const imageTag = buildDevContainerImage(scripted, '/repo', RUN_ID);

    deepStrictEqual(
      [imageTag, scripted.calls],
      [
        'remote-oss-acceptance-devcontainer:77-2',
        [
          {
            program: 'docker',
            argv: [
              'build',
              '--load',
              '--progress=plain',
              '--label',
              'remote-oss.acceptance.run=77-2',
              '--label',
              'remote-oss.acceptance.devcontainer=1',
              '--tag',
              'remote-oss-acceptance-devcontainer:77-2',
              path.join('/repo', 'tests', 'acceptance', 'devcontainer-image'),
            ],
          },
        ],
      ],
    );
  });

  it("containers-09, tooling-76: the sweep removes another run's containers of any kind and its dev container images older than two hours, and keeps younger ones and the run's own", () => {
    const scripted = scriptedCommands();
    scripted.passes('mine\nold\nyoung\n'); // docker ps
    scripted.passes(
      [
        'mine 77-2 2026-10-14T08:00:00Z',
        'old 12-1-build 2026-10-14T09:00:00.123456789Z',
        'young 12-2-build 2026-10-14T11:50:00Z',
      ].join('\n'),
    ); // docker inspect
    scripted.passes(); // docker rm --force old
    scripted.passes('sha256:a\nsha256:b\n'); // docker image ls
    scripted.passes(
      [
        'sha256:a 12-1-build 2026-10-14T09:00:00Z',
        'sha256:b 12-2-build 2026-10-14T11:50:00Z',
      ].join('\n'),
    ); // docker image inspect
    scripted.fails(1, 'image is being used'); // docker image rm --force sha256:a
    scripted.passes(''); // docker ps, the clusters' nodes

    sweepStaleRunObjects(scripted, RUN_ID, NOW_SECONDS);

    deepStrictEqual(
      scripted.calls
        .filter(call => call.argv.includes('rm'))
        .map(call => call.argv),
      [
        ['rm', '--force', '--volumes', 'old'],
        ['image', 'rm', '--force', 'sha256:a'],
      ],
    );
  });

  /** The calls of a sweep of a daemon with no labelled container, image or cluster node. */
  function emptySweep(): RecordedCall[] {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker ps
    scripted.passes(''); // docker image ls
    scripted.passes(''); // docker ps, the clusters' nodes
    sweepStaleRunObjects(scripted, RUN_ID, NOW_SECONDS);
    return scripted.calls;
  }

  it("tooling-76: the sweep lists every container with a run label, a plain one too, the images by the dev container label, and every cluster's nodes (#3773)", () => {
    deepStrictEqual(
      emptySweep().map(call => call.argv),
      [
        [
          'ps',
          '--all',
          '--quiet',
          '--filter',
          'label=remote-oss.acceptance.run',
        ],
        [
          'image',
          'ls',
          '--quiet',
          '--no-trunc',
          '--filter',
          'label=remote-oss.acceptance.devcontainer=1',
        ],
        ['ps', '--all', '--quiet', '--filter', 'label=io.x-k8s.kind.cluster'],
      ],
    );
  });

  it('containers-09: a sweep with no labelled container, image or cluster node inspects nothing', () => {
    deepStrictEqual(
      emptySweep().map(call => call.argv.slice(0, 2)),
      [
        ['ps', '--all'],
        ['image', 'ls'],
        ['ps', '--all'],
      ],
    );
  });

  it("#3773: the sweep removes the nodes of another run's cluster older than two hours, and keeps a younger one, the run's own and a cluster the runs did not make", () => {
    const scripted = scriptedCommands();
    scripted.passes(''); // docker ps
    scripted.passes(''); // docker image ls
    scripted.passes('own\nold\nyoung\nforeign\n'); // docker ps, the clusters' nodes
    scripted.passes(
      [
        `own ${clusterNameOf(RUN_ID)} 2026-10-14T08:00:00Z`,
        `old ${clusterNameOf('12-1-build')} 2026-10-14T09:00:00.123456789Z`,
        `young ${clusterNameOf('12-2-build')} 2026-10-14T11:50:00Z`,
        'foreign kind 2026-10-14T08:00:00Z',
      ].join('\n'),
    ); // docker inspect
    scripted.passes(); // docker rm --force old

    sweepStaleRunObjects(scripted, RUN_ID, NOW_SECONDS);

    deepStrictEqual(scripted.calls.slice(3), [
      {
        program: 'docker',
        argv: [
          'inspect',
          '--type',
          'container',
          '--format',
          '{{.Id}} {{index .Config.Labels "io.x-k8s.kind.cluster"}} {{.Created}}',
          'own',
          'old',
          'young',
          'foreign',
        ],
      },
      {program: 'docker', argv: ['rm', '--force', '--volumes', 'old']},
    ]);
  });

  it('#3773: a cluster is named for its run in the letters a cluster name takes, the same for one run and apart for two', () => {
    deepStrictEqual(
      [
        clusterNameOf('77-2'),
        clusterNameOf('local-4242_Build'),
        clusterNameOf('77-2') === clusterNameOf('77-3'),
      ],
      ['remote-oss-4dbb8a0c849f', 'remote-oss-6753e7620d2a', false],
    );
  });
});

describe('the Podman of a containers-podman run (card containers-101)', () => {
  const RUN_FILTER = 'label=remote-oss.acceptance.run=77-2';
  const LOADED = 'docker.io/library/remote-oss-acceptance-devcontainer:77-2';

  it('containers-101: a program that does not start answers with status 1 and its error, not with a failure of the caller', () => {
    const result = runCommand(
      'podman-that-is-not-installed-containers-101',
      [],
    );
    deepStrictEqual(
      [result.status, result.stdout, result.stderr.includes('ENOENT')],
      [1, '', true],
    );
  });

  it('containers-101: Podman 5 and later is accepted, asked for its client version', () => {
    const scripted = scriptedCommands();
    scripted.passes('5.8.9\n');
    scripted.passes('6.0.0\n');

    requirePodman(scripted);
    requirePodman(scripted);

    deepStrictEqual(scripted.callsOf('podman'), [
      ['version', '--format', '{{.Client.Version}}'],
      ['version', '--format', '{{.Client.Version}}'],
    ]);
  });

  it('containers-101: an older Podman, an answer that is no version and a Podman that does not run refuse the launch, naming what was printed', () => {
    const messages: string[] = [];
    for (const answer of [
      (scripted: ScriptedCommands) => {
        scripted.passes('4.9.3\n');
      },
      (scripted: ScriptedCommands) => {
        scripted.passes('\n');
      },
      (scripted: ScriptedCommands) => {
        scripted.fails(1, 'spawnSync podman ENOENT\n');
      },
    ]) {
      const scripted = scriptedCommands();
      answer(scripted);
      try {
        requirePodman(scripted);
      } catch (error) {
        messages.push(error instanceof Error ? error.message : String(error));
      }
    }
    deepStrictEqual(messages, [
      'the containers-podman launch needs Podman 5 or later: 4.9.3',
      'the containers-podman launch needs Podman 5 or later: ',
      'the containers-podman launch needs Podman 5 or later: spawnSync podman ENOENT',
    ]);
  });

  it('containers-101: the run’s dev container image goes from Docker’s storage to Podman’s through a file of the run’s folder, which is gone after, and the name Podman lists is given', () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'podman-load-'));
    try {
      const scripted = scriptedCommands();
      scripted.passes(''); // docker save
      scripted.passes(`Loaded image: ${LOADED}\n`); // podman load
      scripted.passes(`alpine:3\n${LOADED}\n`); // podman image ls
      const archive = path.join(runFolder, 'engine-image.tar');
      // The archive `docker save` wrote, which the scripted call cannot write.
      writeFileSync(archive, 'image');

      const listed = loadImageIntoPodman(scripted, RUN_ID, runFolder);

      deepStrictEqual(
        [listed, scripted.calls, existsSync(archive)],
        [
          LOADED,
          [
            {
              program: 'docker',
              argv: [
                'save',
                '--output',
                archive,
                'remote-oss-acceptance-devcontainer:77-2',
              ],
            },
            {program: 'podman', argv: ['load', '--input', archive]},
            {
              program: 'podman',
              argv: ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'],
            },
          ],
          false,
        ],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('containers-101: a load that fails, and an image Podman does not list after it, throw', () => {
    const runFolder = mkdtempSync(path.join(tmpdir(), 'podman-load-'));
    try {
      const failing = scriptedCommands();
      failing.passes('');
      failing.fails(125, 'no space left');
      const unlisted = scriptedCommands();
      unlisted.passes('');
      unlisted.passes('');
      unlisted.passes('alpine:3\n');
      const messages = [failing, unlisted].map(scripted => {
        try {
          loadImageIntoPodman(scripted, RUN_ID, runFolder);
          return '';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      deepStrictEqual(
        [
          /podman load --input .* failed \(125\): no space left/.test(
            messages[0] ?? '',
          ),
          messages[1],
        ],
        [
          true,
          'podman lists no image remote-oss-acceptance-devcontainer:77-2 after loading it',
        ],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  const CREATED = '2026-10-31 15:23:46.294023453 +0000 UTC';
  const CREATED_SECONDS = Date.parse(CREATED) / 1000;

  /** Queues the answers of a clean-up of two containers, one of whose image is not the run's own tag. */
  function scriptedPodmanRun(
    scripted: ScriptedCommands,
    options: {
      volume: 'created' | 'missing';
      removed?: true;
      remaining?: string;
    },
  ): void {
    scripted.passes('other:1\nother:1\n'); // ps: the images of the containers
    scripted.passes('c1\nc2\n'); // ps: their ids
    scripted.passes(''); // rm c1
    scripted.passes(''); // rm c2
    scripted.passes(`alpine:3\n${LOADED}\n`); // image ls
    scripted.passes(''); // image rm other:1
    scripted.passes(''); // image rm the run's tag
    if (options.volume === 'created') {
      scripted.passes(`${CREATED}\n`); // volume inspect
    } else {
      scripted.fails(125, 'no such volume');
    }
    if (options.removed === true) {
      scripted.passes(''); // volume rm
    }
    scripted.passes(options.remaining ?? ''); // ps: what is left
  }

  it('containers-101: the clean-up removes the run’s containers, their images and the run’s loaded image, and a vscode volume made after the run began', () => {
    const scripted = scriptedCommands();
    scriptedPodmanRun(scripted, {volume: 'created', removed: true});

    cleanPodmanRun(scripted, RUN_ID, CREATED_SECONDS - 1);

    deepStrictEqual(scripted.callsOf('podman'), [
      ['ps', '--all', '--filter', RUN_FILTER, '--format', '{{.Image}}'],
      ['ps', '--all', '--quiet', '--filter', RUN_FILTER],
      ['rm', '--force', 'c1'],
      ['rm', '--force', 'c2'],
      ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'],
      ['image', 'rm', '--force', 'other:1'],
      ['image', 'rm', '--force', LOADED],
      ['volume', 'inspect', 'vscode', '--format', '{{.CreatedAt}}'],
      ['volume', 'rm', 'vscode'],
      ['ps', '--all', '--quiet', '--filter', RUN_FILTER],
    ]);
  });

  it('containers-101: a vscode volume made in the very second the run began is the run’s, and goes', () => {
    const scripted = scriptedCommands();
    scriptedPodmanRun(scripted, {volume: 'created', removed: true});

    cleanPodmanRun(scripted, RUN_ID, CREATED_SECONDS);

    deepStrictEqual(
      scripted
        .callsOf('podman')
        .filter(argv => argv[0] === 'volume' && argv[1] === 'rm'),
      [['volume', 'rm', 'vscode']],
    );
  });

  it('containers-101: a vscode volume that was there before the run, or none, stays', () => {
    const before = scriptedCommands();
    scriptedPodmanRun(before, {volume: 'created'});
    const none = scriptedCommands();
    scriptedPodmanRun(none, {volume: 'missing'});

    cleanPodmanRun(before, RUN_ID, CREATED_SECONDS + 1);
    cleanPodmanRun(none, RUN_ID, 0);

    deepStrictEqual(
      [before, none].map(
        scripted =>
          scripted
            .callsOf('podman')
            .filter(argv => argv[0] === 'volume' && argv[1] === 'rm').length,
      ),
      [0, 0],
    );
  });

  it('containers-101: a container that still carries the run’s label after the clean-up makes it throw, naming the ids', () => {
    const scripted = scriptedCommands();
    scriptedPodmanRun(scripted, {volume: 'missing', remaining: 'c9\n'});

    throws(() => {
      cleanPodmanRun(scripted, RUN_ID, 0);
    }, /the run 77-2 still owns podman containers after the clean-up: c9/);
  });
});
