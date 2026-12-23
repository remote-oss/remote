import {deepStrictEqual, throws} from 'node:assert';
import {
  type ChildProcess,
  execFile,
  spawn,
  spawnSync,
} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {createServer, type Server} from 'node:http';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  copyFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {
  type BootstrapRequest,
  parseResult,
  type ResultBlock,
  scriptFor,
  type ScriptParameters,
  type ScriptStep,
} from '../../src/index.ts';
import {powershellQuote, windowsArgument} from 'lib-host';
import {POWERSHELL_FUNCTIONS} from '../../src/scripts/powershell-functions.ts';
import {
  powershellParts,
  powershellScript,
} from '../../src/scripts/powershell-script.ts';
import {
  describePlayedWindowsHost,
  describeWindowsClientRuns,
} from '../../../../tools/platform-scope.ts';
import {parametersFor} from './fake-host.ts';
import {
  agePastFloor,
  bareStage,
  deadStage,
  liveStage,
} from './cli-bin-sweep.ts';
import {
  downloadPercents,
  downloadShape,
  downloadsBeforeUnpack,
  failureOf,
} from './progress-rows.ts';

/** A Windows host as pwsh on Linux plays it: a home, a folder of stand-in programs, and the Windows variables. */
interface PowershellHost {
  root: string;
  home: string;
  programs: string;
}

const hosts: string[] = [];

afterEach(() => {
  for (const root of hosts.splice(0)) {
    rmSync(root, {recursive: true, force: true});
  }
});

function powershellHost(programNames: readonly string[] = []): PowershellHost {
  const root = mkdtempSync(path.join(tmpdir(), 'powershell-host-'));
  hosts.push(root);
  const home = path.join(root, 'home');
  const programs = path.join(root, 'programs');
  mkdirSync(home);
  mkdirSync(programs);
  for (const name of programNames) {
    const file = path.join(programs, name);
    writeFileSync(file, '');
    chmodSync(file, 0o755);
  }
  return {root, home, programs};
}

/** The variable that names Windows' family. */
const SYSTEM_VARIABLE = 'OS';

const WINDOWS_VARIABLES = {
  [SYSTEM_VARIABLE]: 'Windows_NT',
  PROCESSOR_ARCHITECTURE: 'AMD64',
};

/**
 * The script file and the environment of one run of the request's PowerShell script on the host; a `stub` stands in
 * for Windows-only functions, defined between the script's head and its body.
 */
function scriptRun(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
  variables: Readonly<Record<string, string | undefined>>,
  stub = '',
): {file: string; environment: Record<string, string | undefined>} {
  const file = path.join(host.root, 'step.ps1');
  const {head, body} = powershellParts(request, parameters);
  writeFileSync(
    file,
    stub === '' ? `${head}\n${body}` : `${head}\n${stub}\n${body}`,
  );
  return {
    file,
    environment: {
      PATH: `${host.programs}:${process.env.PATH ?? ''}`,
      HOME: host.home,
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      ...variables,
    },
  };
}

const PWSH_ARGUMENTS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File'];

function blockOf(output: string): ResultBlock | 'none' {
  const read = parseResult(output.split('\n'));
  return 'block' in read ? read.block : 'none';
}

/** Runs the request's PowerShell script under pwsh on the host and keeps both output streams. */
function streamsOf(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
  variables: Readonly<Record<string, string | undefined>> = WINDOWS_VARIABLES,
  stub = '',
): {stdout: string; stderr: string} {
  const {file, environment} = scriptRun(
    host,
    request,
    parameters,
    variables,
    stub,
  );
  const pwshRun = spawnSync('pwsh', [...PWSH_ARGUMENTS, file], {
    encoding: 'utf8',
    env: environment,
  });
  if (pwshRun.error !== undefined) {
    throw new Error(
      `pwsh did not run (${pwshRun.error.message}): install it with tools/install-pwsh`,
    );
  }
  return {stdout: pwshRun.stdout, stderr: pwshRun.stderr};
}

/** Runs the request's PowerShell script under pwsh on the host and reads its result block. */
function runOn(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
  variables: Readonly<Record<string, string | undefined>> = WINDOWS_VARIABLES,
  stub = '',
): ResultBlock | 'none' {
  return blockOf(streamsOf(host, request, parameters, variables, stub).stdout);
}

/** Like `runOn`, but leaves the event loop free while pwsh runs, for a row that serves the download itself. */
function runOnWhileServing(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
): Promise<ResultBlock | 'none'> {
  return runServing(host, request, parameters).then(stdout => blockOf(stdout));
}

/** Like `runOnWhileServing`, but returns every output line, for a row that reads the progress lines. */
function outputWhileServing(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
): Promise<string[]> {
  return runServing(host, request, parameters).then(stdout =>
    stdout.split('\n'),
  );
}

/** Runs the script on the host while the server serves, and gives its whole output. */
function runServing(
  host: PowershellHost,
  request: BootstrapRequest,
  parameters: ScriptParameters,
): Promise<string> {
  const {file, environment} = scriptRun(
    host,
    request,
    parameters,
    WINDOWS_VARIABLES,
  );
  return promisify(execFile)('pwsh', [...PWSH_ARGUMENTS, file], {
    encoding: 'utf8',
    env: environment,
  }).then(({stdout}) => stdout);
}

function single(step: ScriptStep): BootstrapRequest {
  return {installMode: 'singleScript', step};
}

/** The status and the named facts of a run. */
function factsOf(
  block: ResultBlock | 'none',
  names: readonly string[],
): unknown {
  if (block === 'none') {
    return 'none';
  }
  const facts: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(block.hostFacts).map(([key, value]) => [
        `host.${key}`,
        value,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(block.serverFacts).map(([key, value]) => [
        `server.${key}`,
        value,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(block.cliFacts).map(([key, value]) => [
        `cli.${key}`,
        value,
      ]),
    ),
  };
  return {
    status: block.status,
    ...Object.fromEntries(names.map(name => [name, facts[name]])),
  };
}

describePlayedWindowsHost(
  'the PowerShell bootstrap script, run under pwsh',
  function () {
    this.timeout(30000);

    describe('probe', () => {
      it('F-2701: a Windows host is win32, with its programs as tools', () => {
        const host = powershellHost(['tar.exe', 'curl.exe']);
        deepStrictEqual(
          factsOf(runOn(host, single('probe'), parametersFor()), [
            'host.os',
            'host.arch',
            'host.libc',
            'host.release',
            'host.prettyName',
            'host.tool.tar',
            'host.tool.curl',
            'host.tool.wget',
            'host.wgetBusybox',
            'host.home',
            'server.installed',
          ]),
          {
            status: 'Ok',
            'host.os': 'win32',
            'host.arch': 'x64',
            'host.libc': 'unknown',
            'host.release': 'windows',
            'host.prettyName': '',
            'host.tool.tar': 'yes',
            'host.tool.curl': 'yes',
            'host.tool.wget': 'no',
            'host.wgetBusybox': 'no',
            'host.home': host.home,
            'server.installed': 'no',
          },
        );
      });

      it('F-2701: a 32-bit PowerShell on 64-bit Windows reports the machine, not itself', () => {
        deepStrictEqual(
          factsOf(
            runOn(powershellHost(), single('probe'), parametersFor(), {
              [SYSTEM_VARIABLE]: 'Windows_NT',
              PROCESSOR_ARCHITECTURE: 'x86',
              PROCESSOR_ARCHITEW6432: 'ARM64',
            }),
            ['host.arch'],
          ),
          {status: 'Ok', 'host.arch': 'arm64'},
        );
      });

      it('F-2401: a 32-bit Windows is an unsupported architecture, named', () => {
        deepStrictEqual(
          factsOf(
            runOn(powershellHost(), single('probe'), parametersFor(), {
              [SYSTEM_VARIABLE]: 'Windows_NT',
              PROCESSOR_ARCHITECTURE: 'x86',
            }),
            ['host.arch'],
          ),
          {status: 'UnsupportedArch', 'host.arch': 'x86'},
        );
      });

      it('F-2401: a host that is not Windows is an unsupported platform', () => {
        deepStrictEqual(
          factsOf(
            runOn(powershellHost(), single('probe'), parametersFor(), {}),
            [],
          ),
          {status: 'UnsupportedPlatform'},
        );
      });

      it('F-2403: an installed server is found by its launcher in the data folder', () => {
        const host = powershellHost();
        const parameters = parametersFor();
        const launcher = path.join(
          host.home,
          parameters.dataFolderName,
          'bin',
          parameters.commit,
          parameters.launcher,
        );
        mkdirSync(path.dirname(launcher), {recursive: true});
        writeFileSync(launcher, '');
        deepStrictEqual(
          factsOf(runOn(host, single('probe'), parameters), [
            'server.installed',
            'server.installDir',
          ]),
          {
            status: 'Ok',
            'server.installed': 'yes',
            'server.installDir': path.dirname(path.dirname(launcher)),
          },
        );
      });

      it('F-2407: an install root under ~ is under the home folder', () => {
        const host = powershellHost();
        const parameters = {...parametersFor(), installRoot: '~/srv'};
        deepStrictEqual(
          factsOf(runOn(host, single('probe'), parameters), [
            'server.installDir',
          ]),
          {
            status: 'Ok',
            'server.installDir': path.join(
              host.home,
              'srv',
              parameters.dataFolderName,
              'bin',
              parameters.commit,
            ),
          },
        );
      });

      it('ADR-0013: a value holding any of PowerShell’s single-quote characters stays one string, and no code it carries runs', () => {
        const host = powershellHost();
        const seen = ["'", '\u2018', '\u2019', '\u201A', '\u201B'].map(
          quote => {
            const root = `srv${quote}; Add-Fact 'host.injected' 'yes'; ${quote}x`;
            const parameters = {...parametersFor(), installRoot: `~/${root}`};
            return [
              factsOf(runOn(host, single('probe'), parameters), [
                'server.installDir',
                'host.injected',
              ]),
              path.join(
                host.home,
                root,
                parameters.dataFolderName,
                'bin',
                parameters.commit,
              ),
            ];
          },
        );
        deepStrictEqual(
          seen.map(([facts]) => facts),
          seen.map(([, expected]) => ({
            status: 'Ok',
            'server.installDir': expected,
            'host.injected': undefined,
          })),
        );
      });

      it('V9: a complete server tree is reported', () => {
        const host = powershellHost();
        const tree = path.join(host.root, 'tree');
        const parameters = {...parametersFor(), installTree: tree};
        mkdirSync(path.join(tree, path.dirname(parameters.launcher)), {
          recursive: true,
        });
        writeFileSync(path.join(tree, parameters.launcher), '');
        deepStrictEqual(
          factsOf(runOn(host, single('probe'), parameters), [
            'server.treeComplete',
          ]),
          {status: 'Ok', 'server.treeComplete': 'yes'},
        );
      });

      it('V2: a fact holding a line break is one line in the block', () => {
        deepStrictEqual(
          factsOf(
            runOn(powershellHost(), single('probe'), parametersFor(), {
              ...WINDOWS_VARIABLES,
              SSH_AUTH_SOCK: 'one\ntwo',
            }),
            ['host.sshAuthSock'],
          ),
          {status: 'Ok', 'host.sshAuthSock': 'one two'},
        );
      });
    });

    describe('discard', () => {
      it('F-2405: an archive the step was told to remove is removed', () => {
        const host = powershellHost();
        const archive = path.join(host.root, 'server.zip');
        writeFileSync(archive, 'zip');
        const outcome = factsOf(
          runOn(host, single('discard'), {
            ...parametersFor(),
            archivePath: archive,
            removeArchive: true,
          }),
          [],
        );
        deepStrictEqual(
          [outcome, existsSync(archive)],
          [{status: 'Ok'}, false],
        );
      });

      it('F-2405: an archive the step was not told to remove stays', () => {
        const host = powershellHost();
        const archive = path.join(host.root, 'server.zip');
        writeFileSync(archive, 'zip');
        runOn(host, single('discard'), {
          ...parametersFor(),
          archivePath: archive,
        });
        deepStrictEqual(existsSync(archive), true);
      });
    });
  },
);

/** Zips `folder` into `archive` with .NET's own writer, as a server archive is packed. */
function zipOf(folder: string, archive: string): void {
  spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${folder}', '${archive}')`,
    ],
    {env: {...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1'}},
  );
}

/** The time of the archive's product.json, which an untouched file keeps. */
const OLD_TIME = new Date('2001-02-03T04:05:06Z');

/** A server archive whose single top folder holds the launcher and a `product.json` (none with `null`), as the server builds are packed. */
function serverArchive(
  host: PowershellHost,
  launcher: string,
  product: string | null = `{"commit": "${parametersFor().commit}"}\n`,
  filler: number | null = null,
): string {
  const source = path.join(host.root, 'source');
  mkdirSync(path.join(source, 'server-top', path.dirname(launcher)), {
    recursive: true,
  });
  writeFileSync(path.join(source, 'server-top', launcher), 'launcher');
  if (product !== null) {
    const file = path.join(source, 'server-top', 'product.json');
    writeFileSync(file, product);
    utimesSync(file, OLD_TIME, OLD_TIME);
  }
  if (filler !== null) {
    writeFileSync(
      path.join(source, 'server-top', 'filler.bin'),
      randomBytes(filler),
    );
  }
  const archive = path.join(host.root, 'server.zip');
  zipOf(source, archive);
  return archive;
}

/** The parameters of an install from an archive already on the host. */
function installFrom(archive: string): ScriptParameters {
  return {...parametersFor(), archiveFormat: 'zip', archivePath: archive};
}

/** Where the install puts the server of the parameters on the host. */
function installFolder(
  host: PowershellHost,
  parameters: ScriptParameters,
): string {
  return path.join(
    host.home,
    parameters.dataFolderName,
    'bin',
    parameters.commit,
  );
}

/** The lock file the install of the parameters takes in its folder. */
function lockFile(host: PowershellHost, parameters: ScriptParameters): string {
  return path.join(
    installFolder(host, parameters),
    `${parameters.lock.filePrefix}.${parameters.commit}`,
  );
}

/** A pwsh process that holds the lock file with no sharing, as another install would, once it says so. */
async function holdingLock(lock: string): Promise<ChildProcess> {
  const holder = spawn(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$held = [System.IO.File]::Open('${lock}', 'OpenOrCreate', 'ReadWrite', 'None'); 'held'; Start-Sleep 30`,
    ],
    {env: {...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1'}},
  );
  await new Promise<void>(resolve => {
    holder.stdout.once('data', () => {
      resolve();
    });
  });
  return holder;
}

/**
 * Ends a {@link holdingLock} process and waits for it to exit: Windows removes no folder that holds a file the
 * process still has open.
 */
async function released(holder: ChildProcess): Promise<void> {
  const exited = once(holder, 'exit');
  holder.kill();
  await exited;
}

/** The facts `keys` of a run of `step` while another process holds the lock of `parameters`. */
async function factsWhileLocked(
  host: PowershellHost,
  parameters: ScriptParameters,
  step: ScriptStep,
  keys: readonly string[],
): Promise<unknown> {
  const lock = lockFile(host, parameters);
  mkdirSync(path.dirname(lock), {recursive: true});
  const holder = await holdingLock(lock);
  try {
    return factsOf(
      await runOnWhileServing(host, single(step), parameters),
      keys,
    );
  } finally {
    await released(holder);
  }
}

/** Serves `body` at every address with `status`, and gives the server's address once it listens. */
function serving(
  status: number,
  body: Buffer,
): Promise<{server: Server; address: string}> {
  const server = createServer((incoming, response) => {
    incoming.resume();
    response.writeHead(status);
    response.end(body);
  });
  return listenOnFreePort(server, '/server.zip');
}

/** Puts `server` on a free loopback port and gives its address under `urlPath`. */
function listenOnFreePort(
  server: Server,
  urlPath: string,
): Promise<{server: Server; address: string}> {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const bound = server.address();
      const port = typeof bound === 'object' && bound !== null ? bound.port : 0;
      resolve({server, address: `http://127.0.0.1:${String(port)}${urlPath}`});
    });
  });
}

/**
 * Serves the downloads the progress rows need, at one address: `parts.zip` answers HEAD with the archive's length and
 * writes the archive in eight parts a second apart, `plain.zip` answers without a length and writes the archive at
 * once, and every other address answers 404. `hold.zip` answers HEAD with the archive's length and writes the archive
 * in four steps a second apart — a quarter, a half, three quarters, then 98 percent — holding three seconds at that
 * percent before the rest, so the monitor's one-second sample sits inside the hold.
 */
function servingProgress(
  archive: Buffer,
): Promise<{server: Server; address: string}> {
  const server = createServer((incoming, response) => {
    const address = incoming.url ?? '';
    if (address.includes('404')) {
      response.writeHead(404);
      response.end('missing');
      return;
    }
    if (incoming.method === 'HEAD') {
      if (address.includes('parts') || address.includes('hold')) {
        response.writeHead(200, {'Content-Length': String(archive.length)});
      } else {
        response.writeHead(200);
      }
      response.end();
      return;
    }
    if (address.includes('parts')) {
      response.writeHead(200, {'Content-Length': String(archive.length)});
      const partSize = Math.ceil(archive.length / 8);
      let offset = 0;
      function writeNext() {
        if (offset >= archive.length) {
          response.end();
          return;
        }
        const end = Math.min(offset + partSize, archive.length);
        response.write(archive.subarray(offset, end));
        offset = end;
        if (offset < archive.length) {
          setTimeout(writeNext, 1000);
        } else {
          response.end();
        }
      }
      writeNext();
      return;
    }
    if (address.includes('hold')) {
      response.writeHead(200, {'Content-Length': String(archive.length)});
      const shares = [0.25, 0.5, 0.75, 0.98];
      let written = 0;
      let step = 0;
      function writeShare() {
        const end = Math.floor(archive.length * (shares[step] ?? 1));
        if (end > written) {
          response.write(archive.subarray(written, end));
          written = end;
        }
        step += 1;
        if (step < shares.length) {
          setTimeout(writeShare, 1000);
        } else {
          setTimeout(() => {
            response.write(archive.subarray(written));
            response.end();
          }, 3000);
        }
      }
      writeShare();
      return;
    }
    incoming.resume();
    response.writeHead(200);
    response.end(archive);
  });
  return listenOnFreePort(server, '/');
}

describePlayedWindowsHost(
  'the PowerShell install, run under pwsh',
  function () {
    this.timeout(60000);

    /** The commit of an earlier release's server, 40 lowercase hex digits. */
    const EARLIER = '1234567890abcdef1234567890abcdef12345678';

    for (const [name, make] of [
      [
        'pretty-printed',
        (commit: string) =>
          `{\r\n  "nameShort": "Server",\r\n  "commit": "${commit}",\r\n  "date": "2026-01-01"\r\n}\r\n`,
      ],
      [
        'minified',
        (commit: string) =>
          `{"nameShort":"Server","commit":"${commit}","date":"2026-01-01"}`,
      ],
    ] as const) {
      it(`F-3902 AC-16: a ${name} product.json whose commit differs comes out with only the 40 characters changed, both facts are reported and no temporary file is left`, () => {
        const host = powershellHost();
        const parameters = installFrom(
          serverArchive(host, 'bin/launcher', make(EARLIER)),
        );
        const outcome = factsOf(runOn(host, single('install'), parameters), [
          'server.identityFrom',
          'server.identityTo',
        ]);
        const folder = installFolder(host, parameters);
        deepStrictEqual(
          [
            outcome,
            readFileSync(path.join(folder, 'product.json'), 'utf8'),
            readdirSync(folder).filter(each => each.includes('.identity.')),
          ],
          [
            {
              status: 'Ok',
              'server.identityFrom': EARLIER,
              'server.identityTo': parameters.commit,
            },
            make(parameters.commit),
            [],
          ],
        );
      });
    }

    it('F-3902 AC-16: a product.json that already names the client’s commit is left as it is, with no identity fact', () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      const outcome = factsOf(runOn(host, single('install'), parameters), [
        'server.identityFrom',
        'server.identityTo',
      ]);
      deepStrictEqual(
        [
          outcome,
          readFileSync(
            path.join(installFolder(host, parameters), 'product.json'),
            'utf8',
          ),
          statSync(
            path.join(installFolder(host, parameters), 'product.json'),
          ).mtime.getFullYear(),
        ],
        [
          {
            status: 'Ok',
            'server.identityFrom': undefined,
            'server.identityTo': undefined,
          },
          `{"commit": "${parameters.commit}"}\n`,
          2001,
        ],
      );
    });

    for (const [name, product] of [
      ['is absent', null],
      ['has no commit member', '{"nameShort": "Server"}\n'],
      [
        'holds a commit that is not 40 lowercase hex digits',
        '{"commit": "abc123"}\n',
      ],
    ] as const) {
      it(`F-3902 AC-16: a server whose product.json ${name} is UnpackFailed`, () => {
        const host = powershellHost();
        const parameters = installFrom(
          serverArchive(host, 'bin/launcher', product),
        );
        deepStrictEqual(
          factsOf(runOn(host, single('install'), parameters), []),
          {
            status: 'UnpackFailed',
          },
        );
      });
    }

    it('F-3902 AC-16: a move that is refused is UnpackFailed and leaves no temporary file', () => {
      const host = powershellHost();
      const parameters = installFrom(
        serverArchive(host, 'bin/launcher', `{"commit": "${EARLIER}"}\n`),
      );
      // Moving onto product.json fails, as it does when the folder cannot be written; every other move goes through.
      const refusal =
        "function Move-Item { param($LiteralPath, $Destination, $Force, $ErrorAction) if ($Destination -like '*product.json') { throw 'denied' }; Microsoft.PowerShell.Management\\Move-Item -LiteralPath $LiteralPath -Destination $Destination -Force:$Force }";
      const outcome = factsOf(
        runOn(host, single('install'), parameters, WINDOWS_VARIABLES, refusal),
        [],
      );
      const folder = installFolder(host, parameters);
      deepStrictEqual(
        [
          outcome,
          existsSync(folder)
            ? readdirSync(folder).filter(each => each.includes('.identity.'))
            : [],
        ],
        [{status: 'UnpackFailed'}, []],
      );
    });

    it('F-2403: the archive is unpacked into the data folder, its top folder lifted', () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      const outcome = factsOf(runOn(host, single('install'), parameters), [
        'server.installDir',
      ]);
      deepStrictEqual(
        [
          outcome,
          readFileSync(
            path.join(installFolder(host, parameters), 'bin', 'launcher'),
            'utf8',
          ),
        ],
        [
          {status: 'Ok', 'server.installDir': installFolder(host, parameters)},
          'launcher',
        ],
      );
    });

    it('F-2408: the lock file is gone when the install ends', () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      runOn(host, single('install'), parameters);
      deepStrictEqual(existsSync(lockFile(host, parameters)), false);
    });

    it('F-2403: a server already installed is kept, and nothing is unpacked', () => {
      const host = powershellHost();
      const parameters = installFrom(path.join(host.root, 'absent.zip'));
      const launcher = path.join(
        installFolder(host, parameters),
        'bin',
        'launcher',
      );
      mkdirSync(path.dirname(launcher), {recursive: true});
      writeFileSync(launcher, 'kept');
      deepStrictEqual(
        [
          factsOf(runOn(host, single('install'), parameters), []),
          readFileSync(launcher, 'utf8'),
        ],
        [{status: 'Ok'}, 'kept'],
      );
    });

    it('F-2403: an archive that is no zip fails to unpack', () => {
      const host = powershellHost();
      const archive = path.join(host.root, 'broken.zip');
      writeFileSync(archive, 'not a zip');
      deepStrictEqual(
        factsOf(runOn(host, single('install'), installFrom(archive)), []),
        {status: 'UnpackFailed'},
      );
    });

    it('F-2403: an archive without the launcher fails to unpack', () => {
      const host = powershellHost();
      deepStrictEqual(
        factsOf(
          runOn(
            host,
            single('install'),
            installFrom(serverArchive(host, 'bin/other')),
          ),
          [],
        ),
        {status: 'UnpackFailed'},
      );
    });

    it('F-2405: an archive the step was told to remove is removed after the install', () => {
      const host = powershellHost();
      const archive = serverArchive(host, 'bin/launcher');
      runOn(host, single('install'), {
        ...installFrom(archive),
        removeArchive: true,
      });
      deepStrictEqual(existsSync(archive), false);
    });

    it('F-2408: a lock another install holds gives LockBusy, with the lock named', async () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      deepStrictEqual(
        await factsWhileLocked(host, parameters, 'install', [
          'server.lockPath',
        ]),
        {status: 'LockBusy', 'server.lockPath': lockFile(host, parameters)},
      );
    });

    it('F-2408: a lock that cannot be opened is a write failure, named', () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      const lock = lockFile(host, parameters);
      mkdirSync(lock, {recursive: true});
      deepStrictEqual(
        factsOf(runOn(host, single('install'), parameters), [
          'server.lockPath',
          'server.writeFailedPath',
        ]),
        {
          status: 'CreateInstallDirFailed',
          'server.lockPath': lock,
          'server.writeFailedPath': lock,
        },
      );
    });

    it('F-2407: an install folder that cannot be made is a write failure, named', () => {
      const host = powershellHost();
      const parameters = installFrom(serverArchive(host, 'bin/launcher'));
      writeFileSync(path.join(host.home, parameters.dataFolderName), 'a file');
      deepStrictEqual(
        factsOf(runOn(host, single('install'), parameters), [
          'server.writeFailedPath',
        ]),
        {
          status: 'CreateInstallDirFailed',
          'server.writeFailedPath': installFolder(host, parameters),
        },
      );
    });

    it('F-2404: the environment setup runs before the download', () => {
      const host = powershellHost();
      const marker = path.join(host.root, 'setup-ran');
      const setup = path.join(host.root, 'setup.ps1');
      writeFileSync(
        setup,
        `Set-Content -LiteralPath '${marker}' -Value 'yes'\n`,
      );
      runOn(host, single('install'), {
        ...installFrom(serverArchive(host, 'bin/launcher')),
        environmentSetup: setup,
      });
      deepStrictEqual(existsSync(marker), true);
    });

    it('F-2403: the archive is downloaded, unpacked, and the download removed', async () => {
      const host = powershellHost();
      const archive = readFileSync(serverArchive(host, 'bin/launcher'));
      const {server, address} = await serving(200, archive);
      try {
        const parameters = {
          ...parametersFor(),
          archiveFormat: 'zip' as const,
          archiveUrl: address,
        };
        deepStrictEqual(
          factsOf(
            await runOnWhileServing(host, single('install'), parameters),
            ['server.installDir'],
          ),
          {status: 'Ok', 'server.installDir': installFolder(host, parameters)},
        );
      } finally {
        server.close();
      }
    });

    it('F-2403: a download answered 404 fails, and says so', async () => {
      const {server, address} = await serving(404, Buffer.from('missing'));
      try {
        const host = powershellHost();
        deepStrictEqual(
          factsOf(
            await runOnWhileServing(host, single('install'), {
              ...parametersFor(),
              archiveFormat: 'zip',
              archiveUrl: address,
            }),
            ['server.downloadStatus'],
          ),
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
        );
      } finally {
        server.close();
      }
    });

    it('#4012: a CLI download reports its progress from 0 to 100', async () => {
      const host = powershellHost();
      const archive = readFileSync(
        serverArchive(host, 'codium', undefined, 20000),
      );
      const {server, address} = await servingProgress(archive);
      try {
        const parameters = cliParameters(host, {
          archiveUrl: `${address}parts.zip`,
        });
        const lines = await outputWhileServing(
          host,
          single('installCli'),
          parameters,
        );
        const percents = downloadPercents(lines);
        deepStrictEqual(
          [...downloadShape(percents), downloadsBeforeUnpack(lines)],
          [0, 100, true, true, true, true],
        );
      } finally {
        server.close();
      }
    });

    it('#4012: a download that holds at 98 percent reports every step five points or more, the closing 100 included', async () => {
      const host = powershellHost();
      const archive = readFileSync(
        serverArchive(host, 'codium', undefined, 500000),
      );
      const {server, address} = await servingProgress(archive);
      try {
        const parameters = cliParameters(host, {
          archiveUrl: `${address}hold.zip`,
        });
        const lines = await outputWhileServing(
          host,
          single('installCli'),
          parameters,
        );
        const percents = downloadPercents(lines);
        deepStrictEqual(
          downloadShape(percents),
          [0, 100, true, true, true],
          `percents: ${percents.join(' ')}`,
        );
      } finally {
        server.close();
      }
    });

    it('#4012: a CLI download with no Content-Length header reports only 0 and 100', async () => {
      const host = powershellHost();
      const archive = readFileSync(serverArchive(host, 'codium'));
      const {server, address} = await servingProgress(archive);
      try {
        const parameters = cliParameters(host, {
          archiveUrl: `${address}plain.zip`,
        });
        const lines = await outputWhileServing(
          host,
          single('installCli'),
          parameters,
        );
        deepStrictEqual(downloadPercents(lines), [0, 100]);
      } finally {
        server.close();
      }
    });

    it('#4012: a CLI download that answers 404 reports 0 and no 100, and still fails with the fact', async () => {
      const host = powershellHost();
      const {server, address} = await servingProgress(Buffer.from('missing'));
      try {
        const parameters = cliParameters(host, {
          archiveUrl: `${address}404.zip`,
        });
        const lines = await outputWhileServing(
          host,
          single('installCli'),
          parameters,
        );
        deepStrictEqual(
          [downloadPercents(lines), ...failureOf(lines)],
          [[0], 'ServerDownloadFailed', '404'],
        );
      } finally {
        server.close();
      }
    });

    it('V9: an install into a server tree is not built yet, and says so', () => {
      deepStrictEqual(
        factsOf(
          runOn(powershellHost(), single('install'), {
            ...parametersFor(),
            installTree: '/srv/tree',
          }),
          ['host.note'],
        ),
        {
          status: 'ServerFailedToStart',
          'host.note':
            'the Windows bootstrap script has no server tree install yet',
        },
      );
    });
  },
);

/** The current user's SID the stand-ins report. */
const USER_SID = 'S-1-5-21-100-200-300-1001';

/** A token ACL entry the stand-in `Get-Acl` reports: its principal's SID, its rights, its type and its account name. */
interface StandInEntry {
  principal: string;
  rights: number;
  type: 'Allow' | 'Deny';
  name?: string;
}

/** The three principals a token may have, with full control. */
const THREE_PRINCIPALS: readonly StandInEntry[] = [
  {principal: USER_SID, rights: 2032127, type: 'Allow'},
  {principal: 'S-1-5-18', rights: 2032127, type: 'Allow'},
  {principal: 'S-1-5-32-544', rights: 2032127, type: 'Allow'},
];

/** The record the stand-in `Set-Acl` writes on the host: whether inheritance is off, the file's length, and the rules. */
function aclRecordOf(host: PowershellHost): string {
  return path.join(host.root, 'acl-record');
}

/**
 * Stand-ins for the token's Windows-only calls, so that the script's own checks and writes run: the user's SID, a
 * `Get-Acl` that reports `entries` until `Set-Acl` recorded an ACL (then that one), the three security types of
 * `New-Object` (every other type passes through), and a `Set-Acl` that records what it is given.
 */
function tokenStub(
  host: PowershellHost,
  entries: readonly StandInEntry[] = THREE_PRINCIPALS,
): string {
  const record = aclRecordOf(host);
  const entryLines = entries.map(
    entry =>
      `(New-StandInEntry '${entry.principal}' ${String(entry.rights)} '${entry.type}' '${entry.name ?? ''}')`,
  );
  return [
    `function Get-CurrentUserSid { return '${USER_SID}' }`,
    'function New-StandInEntry([string]$Principal, [long]$Rights, [string]$Type, [string]$Name) {',
    '  $Identity = [pscustomobject]@{Value = $Name; Principal = $Principal}',
    '  $Identity | Add-Member -MemberType ScriptMethod -Name Translate -Value { param($Target) return [pscustomobject]@{Value = $this.Principal} }',
    '  return [pscustomobject]@{AccessControlType = $Type; FileSystemRights = $Rights; IdentityReference = $Identity}',
    '}',
    'function Get-Acl([string]$LiteralPath) {',
    `  if (Test-Path -LiteralPath '${record}') {`,
    `    return [pscustomobject]@{Access = @(Get-Content -LiteralPath '${record}' | Where-Object { $_ -like 'rule *' } | ForEach-Object { $Fields = $_ -split ' '; New-StandInEntry $Fields[1] 2032127 $Fields[3] '' })}`,
    '  }',
    `  return [pscustomobject]@{Access = @(${entryLines.join(', ')})}`,
    '}',
    'function New-Object {',
    '  param([string]$TypeName, [object[]]$ArgumentList)',
    '  switch ($TypeName) {',
    "    'System.Security.AccessControl.FileSecurity' {",
    '      $Security = [pscustomobject]@{Protected = $false; Rules = @()}',
    '      $Security | Add-Member -MemberType ScriptMethod -Name SetAccessRuleProtection -Value { param($On, $Keep) $this.Protected = $On }',
    '      $Security | Add-Member -MemberType ScriptMethod -Name AddAccessRule -Value { param($Rule) $this.Rules += $Rule }',
    '      return $Security',
    '    }',
    "    'System.Security.AccessControl.FileSystemAccessRule' {",
    '      return [pscustomobject]@{Principal = $ArgumentList[0].Value; Rights = $ArgumentList[1]; Type = $ArgumentList[2]}',
    '    }',
    "    'System.Security.Principal.SecurityIdentifier' {",
    '      return [pscustomobject]@{Value = [string]$ArgumentList[0]}',
    '    }',
    '    default {',
    '      if ($null -eq $ArgumentList) {',
    '        return Microsoft.PowerShell.Utility\\New-Object -TypeName $TypeName',
    '      }',
    '      return Microsoft.PowerShell.Utility\\New-Object -TypeName $TypeName -ArgumentList $ArgumentList',
    '    }',
    '  }',
    '}',
    'function Set-Acl([string]$LiteralPath, $AclObject) {',
    "  $Lines = @(('protected ' + $AclObject.Protected), ('length ' + (Get-Item -LiteralPath $LiteralPath).Length))",
    "  $Lines += @($AclObject.Rules | ForEach-Object { 'rule ' + $_.Principal + ' ' + $_.Rights + ' ' + $_.Type })",
    `  Set-Content -LiteralPath '${record}' -Value $Lines`,
    '}',
  ].join('\n');
}

/** Runs the start on the host with the token's stand-ins for `entries`. */
function startOn(
  host: PowershellHost,
  parameters: ScriptParameters,
  entries: readonly StandInEntry[] = THREE_PRINCIPALS,
): ResultBlock | 'none' {
  return runOn(
    host,
    single('start'),
    parameters,
    WINDOWS_VARIABLES,
    tokenStub(host, entries),
  );
}

/** Puts a stand-in launcher with the shell `body` where the parameters' server is installed, and gives its folder. */
function standInServer(
  host: PowershellHost,
  parameters: ScriptParameters,
  body: string,
): string {
  const launcher = path.join(
    installFolder(host, parameters),
    parameters.launcher,
  );
  mkdirSync(path.dirname(launcher), {recursive: true});
  writeFileSync(launcher, `#!/bin/sh\n${body}\n`);
  chmodSync(launcher, 0o755);
  return installFolder(host, parameters);
}

/** A launcher that names its arguments, says it is ready on port 4242, and stays up a while. */
const READY_SERVER = [
  'echo "words: $#"',
  'echo "Extension host agent listening on 4242"',
  'sleep 5',
].join('\n');

/** The parameters of a start that waits at most one second for the ready line. */
function quickStart(): ScriptParameters {
  const parameters = parametersFor();
  return {...parameters, start: {...parameters.start, readySeconds: 1}};
}

describePlayedWindowsHost('the PowerShell start, run under pwsh', function () {
  this.timeout(60000);

  it('F-2409: a launched server that says it is ready gives its port, its process and a new token', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, READY_SERVER);
    const block = startOn(host, parameters);
    const outcome = factsOf(block, [
      'server.port',
      'server.reused',
      'server.launching',
    ]);
    deepStrictEqual(
      [
        outcome,
        /^[A-Za-z0-9]{32}$/.test(
          block === 'none' ? '' : (block.serverFacts.token ?? ''),
        ),
      ],
      [
        {
          status: 'Ok',
          'server.port': '4242',
          'server.reused': 'no',
          'server.launching': 'yes',
        },
        true,
      ],
    );
  });

  it('#3333: where the host has no CIM cmdlets the server starts as before, the fact says why, and the pid file holds the pair', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, READY_SERVER);
    const block = startOn(host, parameters);
    const reason =
      block === 'none' ? undefined : block.serverFacts.startDetached;
    deepStrictEqual(
      [
        factsOf(block, ['server.port']),
        typeof reason === 'string' && reason !== '',
        /^[0-9]+ [0-9]+$/.test(
          readFileSync(
            path.join(
              host.home,
              parameters.dataFolderName,
              `.${parameters.commit}.pid`,
            ),
            'utf8',
          ),
        ),
      ],
      [{status: 'Ok', 'server.port': '4242'}, true, true],
    );
  });

  it('F-2409: the server keeps running after the start, and the next start reuses it', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, READY_SERVER);
    startOn(host, parameters);
    deepStrictEqual(
      factsOf(startOn(host, parameters), ['server.reused', 'server.launching']),
      {status: 'Ok', 'server.reused': 'yes', 'server.launching': undefined},
    );
  });

  it('F-2409: each start word stays one word, a home with a space included', () => {
    const host = powershellHost();
    const home = path.join(host.root, 'with space');
    mkdirSync(home);
    const spaced = {...host, home};
    const parameters = quickStart();
    standInServer(spaced, parameters, READY_SERVER);
    startOn(spaced, parameters);
    deepStrictEqual(
      readFileSync(
        path.join(home, parameters.dataFolderName, `.${parameters.commit}.log`),
        'utf8',
      ).split('\n')[0],
      'words: 10',
    );
  });

  it('F-2701 7.E4: socket mode does not apply, and the server listens on a port', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, READY_SERVER);
    deepStrictEqual(
      factsOf(
        startOn(host, {
          ...parameters,
          start: {...parameters.start, socketMode: true},
        }),
        ['server.port'],
      ),
      {status: 'Ok', 'server.port': '4242'},
    );
  });

  it('F-2409: a server that ends before it is ready fails to start', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, 'echo starting');
    deepStrictEqual(factsOf(startOn(host, parameters), []), {
      status: 'ServerFailedToStart',
    });
  });

  for (const [name, body] of [
    [
      'exits at once with Access denied on its standard error',
      'echo "Access denied" >&2\nexit 1',
    ],
    ['exits at once with no output', 'exit 1'],
  ] as const) {
    it(`F-2701 AC-24: a server that ${name} and says nothing ready fails the start within its bound, not after`, () => {
      const host = powershellHost();
      const parameters = quickStart();
      standInServer(host, parameters, body);
      const startedAt = Date.now();
      const outcome = factsOf(startOn(host, parameters), []);
      deepStrictEqual(
        [outcome, Date.now() - startedAt < 20_000],
        [{status: 'ServerFailedToStart'}, true],
      );
    });
  }

  it('F-2409: a port range with no free port is named', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(
      host,
      parameters,
      'echo "--port: Could not find free port in range: 8000-8001"',
    );
    deepStrictEqual(factsOf(startOn(host, parameters), ['server.failure']), {
      status: 'ServerFailedToStart',
      'server.failure': 'noFreePort',
    });
  });

  it('F-2409: the CVE stop is named', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(
      host,
      parameters,
      "echo '* !!!! Server terminated due to presence of CVE-2020-1416 !!!!'",
    );
    deepStrictEqual(factsOf(startOn(host, parameters), ['server.failure']), {
      status: 'ServerFailedToStart',
      'server.failure': 'cveTerminated',
    });
  });

  it('F-2409: a server that never says it is ready fails when the wait ends', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, 'sleep 3');
    deepStrictEqual(factsOf(startOn(host, parameters), []), {
      status: 'ServerFailedToStart',
    });
  });

  it('F-2409: a server that is not installed fails to start', () => {
    deepStrictEqual(factsOf(startOn(powershellHost(), quickStart()), []), {
      status: 'ServerFailedToStart',
    });
  });

  it('F-2407: a token file that cannot be written is a write failure, named', () => {
    const host = powershellHost();
    const parameters = quickStart();
    standInServer(host, parameters, READY_SERVER);
    const token = path.join(
      host.home,
      parameters.dataFolderName,
      `.${parameters.commit}.token`,
    );
    mkdirSync(path.join(token, 'blocked'), {recursive: true});
    deepStrictEqual(
      factsOf(startOn(host, parameters), ['server.writeFailedPath']),
      {status: 'CreateInstallDirFailed', 'server.writeFailedPath': token},
    );
  });
});

/** The server's token file for the parameters on the host. */
function serverTokenOf(
  host: PowershellHost,
  parameters: ScriptParameters,
): string {
  return path.join(
    host.home,
    parameters.dataFolderName,
    `.${parameters.commit}.token`,
  );
}

/** A start on a new host whose token file holds `token` beforehand, with the ACL `entries`; gives the token after it. */
function tokenAfterStart(
  token: string,
  entries: readonly StandInEntry[],
): {host: PowershellHost; token: string} {
  const host = powershellHost();
  const parameters = quickStart();
  standInServer(host, parameters, READY_SERVER);
  mkdirSync(path.dirname(serverTokenOf(host, parameters)), {recursive: true});
  writeFileSync(serverTokenOf(host, parameters), token);
  startOn(host, parameters, entries);
  return {host, token: readFileSync(serverTokenOf(host, parameters), 'utf8')};
}

describePlayedWindowsHost(
  "the PowerShell start's connection token, run under pwsh",
  function () {
    this.timeout(60000);

    it('F-2409: a token only the user, SYSTEM and Administrators may read is reused, a deny and a non-reading entry ignored', () => {
      deepStrictEqual(
        tokenAfterStart('kept-token', [
          ...THREE_PRINCIPALS,
          {principal: 'S-1-5-32-545', rights: 2032127, type: 'Deny'},
          {principal: 'S-1-5-32-545', rights: 0x100000, type: 'Allow'},
        ]).token,
        'kept-token',
      );
    });

    it('F-2409: Administrators named in another language are still recognized by their SID', () => {
      deepStrictEqual(
        tokenAfterStart('kept-token', [
          {principal: USER_SID, rights: 2032127, type: 'Allow'},
          {
            principal: 'S-1-5-18',
            rights: 2032127,
            type: 'Allow',
            name: 'NT-AUTORITÄT\\SYSTEM',
          },
          {
            principal: 'S-1-5-32-544',
            rights: 2032127,
            type: 'Allow',
            name: 'VORDEFINIERT\\Administratoren',
          },
        ]).token,
        'kept-token',
      );
    });

    it('F-2409: a token Users may read is rewritten', () => {
      deepStrictEqual(
        /^[A-Za-z0-9]{32}$/.test(
          tokenAfterStart('loose-token', [
            ...THREE_PRINCIPALS,
            {principal: 'S-1-5-32-545', rights: 0x1, type: 'Allow'},
          ]).token,
        ),
        true,
      );
    });

    it('F-2409: a token that is a link is rewritten, and its target left', () => {
      const host = powershellHost();
      const parameters = quickStart();
      standInServer(host, parameters, READY_SERVER);
      const token = serverTokenOf(host, parameters);
      mkdirSync(path.dirname(token), {recursive: true});
      writeFileSync(path.join(host.root, 'elsewhere'), 'linked-token');
      symlinkSync(path.join(host.root, 'elsewhere'), token);
      startOn(host, parameters);
      deepStrictEqual(
        [
          lstatSync(token).isSymbolicLink(),
          readFileSync(path.join(host.root, 'elsewhere'), 'utf8'),
        ],
        [false, 'linked-token'],
      );
    });

    it('F-2409: after a write, the token has only the three principals, inheritance off, set while the file was empty', () => {
      const {host} = tokenAfterStart('loose-token', [
        {principal: 'S-1-5-32-545', rights: 0x1, type: 'Allow'},
      ]);
      deepStrictEqual(
        readFileSync(aclRecordOf(host), 'utf8').trim().split('\n'),
        [
          'protected True',
          'length 0',
          `rule ${USER_SID} FullControl Allow`,
          'rule S-1-5-18 FullControl Allow',
          'rule S-1-5-32-544 FullControl Allow',
        ],
      );
    });

    it('F-2409: a running server whose token Users may read is not reused, and a new one starts', () => {
      const host = powershellHost();
      const parameters = quickStart();
      standInServer(host, parameters, READY_SERVER);
      startOn(host, parameters);
      rmSync(aclRecordOf(host), {force: true});
      deepStrictEqual(
        factsOf(
          startOn(host, parameters, [
            ...THREE_PRINCIPALS,
            {principal: 'S-1-5-32-545', rights: 0x1, type: 'Allow'},
          ]),
          ['server.reused'],
        ),
        {status: 'Ok', 'server.reused': 'no'},
      );
    });
  },
);

describePlayedWindowsHost(
  'the PowerShell extension install, run under pwsh',
  function () {
    this.timeout(60000);

    it('F-2506: each extension gets its status and the last line it printed, in order', () => {
      const host = powershellHost();
      const parameters = parametersFor();
      standInServer(
        host,
        parameters,
        [
          'echo "installing $2"',
          'if [ "$2" = good.one ]; then echo "Extension good.one installed"; exit 0; fi',
          'echo "Extension $2 not found"',
          'exit 1',
        ].join('\n'),
      );
      deepStrictEqual(
        factsOf(
          runOn(host, single('installExtensions'), {
            ...parameters,
            start: {...parameters.start, extensions: ['good.one', 'bad.one']},
          }),
          [
            'server.extension.0.status',
            'server.extension.0.message',
            'server.extension.1.status',
            'server.extension.1.message',
          ],
        ),
        {
          status: 'Ok',
          'server.extension.0.status': 'installed',
          'server.extension.0.message': 'Extension good.one installed',
          'server.extension.1.status': 'failed',
          'server.extension.1.message': 'Extension bad.one not found',
        },
      );
    });

    it('F-2506: no extension to install is done at once', () => {
      const host = powershellHost();
      const parameters = parametersFor();
      standInServer(host, parameters, 'exit 1');
      deepStrictEqual(
        factsOf(runOn(host, single('installExtensions'), parameters), [
          'server.extension.0.status',
        ]),
        {status: 'Ok', 'server.extension.0.status': undefined},
      );
    });

    it('F-2506: a server that is not installed installs nothing', () => {
      deepStrictEqual(
        factsOf(
          runOn(powershellHost(), single('installExtensions'), parametersFor()),
          [],
        ),
        {status: 'ServerFailedToStart'},
      );
    });
  },
);

/** Whether a process with the id is still running. */
function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts a copy of `sleep` at `program` for 30 seconds, detached, and gives its process. The copy is run under the name
 * `sleep`: a coreutils that is one multi-call program (uutils, as on Ubuntu 26.04) picks the utility by that name, and
 * under the copy's own file name it would be none and exit at once. The process's program is still the copy.
 */
function sleepCopyAt(program: string): ChildProcess {
  mkdirSync(path.dirname(program), {recursive: true});
  copyFileSync('/bin/sleep', program);
  chmodSync(program, 0o755);
  const child = spawn(program, ['30'], {
    argv0: 'sleep',
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child;
}

/** Starts a copy of `sleep` from inside `folder`, so its program lies there, and gives its process id. */
function sleeperIn(folder: string): number {
  return sleepCopyAt(path.join(folder, 'sleep')).pid ?? 0;
}

/** Waits until the process ends, for at most two seconds; gives whether it ended. */
async function endedSoon(processId: number): Promise<boolean> {
  for (let tries = 0; tries < 20 && isRunning(processId); tries += 1) {
    await new Promise(resolve => {
      setTimeout(resolve, 100);
    });
  }
  return !isRunning(processId);
}

describePlayedWindowsHost(
  'the PowerShell kill and uninstall, run under pwsh',
  function () {
    this.timeout(60000);

    it('F-2411: Kill ends a recorded server, and removes its PID file and the installs', async () => {
      const host = powershellHost();
      const parameters = quickStart();
      standInServer(host, parameters, READY_SERVER);
      const started = startOn(host, parameters);
      const serverId = Number(
        started === 'none' ? 0 : (started.serverFacts.pid ?? 0),
      );
      const dataFolder = path.join(host.home, parameters.dataFolderName);
      const outcome = factsOf(runOn(host, single('kill'), parameters), []);
      deepStrictEqual(
        [
          outcome,
          await endedSoon(serverId),
          existsSync(path.join(dataFolder, 'bin')),
          readdirSync(dataFolder).filter(name => name.endsWith('.pid')),
        ],
        [{status: 'Ok'}, true, false, []],
      );
    });

    it('F-2411: Kill ends a process that runs from the installs without a PID file', async () => {
      const host = powershellHost();
      const parameters = parametersFor();
      const sleeper = sleeperIn(
        path.join(host.home, parameters.dataFolderName, 'bin', 'old', 'bin'),
      );
      runOn(host, single('kill'), parameters);
      deepStrictEqual(await endedSoon(sleeper), true);
    });

    it('F-2411: Kill leaves a process that runs from elsewhere', async () => {
      const host = powershellHost();
      const parameters = parametersFor();
      const sleeper = sleeperIn(path.join(host.root, 'elsewhere'));
      try {
        runOn(host, single('kill'), parameters);
        deepStrictEqual(await endedSoon(sleeper), false);
      } finally {
        process.kill(sleeper);
      }
    });

    it('F-2701 AC-22: Uninstall on a home with no data folder completes Ok and leaves the home as it was', () => {
      const host = powershellHost();
      // pwsh keeps a cache and a profile folder of its own in the home it runs in; they are not the script's.
      const ownFolders = ['.cache', '.local'];
      deepStrictEqual(
        [
          factsOf(runOn(host, single('uninstall'), parametersFor()), []),
          readdirSync(host.home).filter(each => !ownFolders.includes(each)),
        ],
        [{status: 'Ok'}, []],
      );
    });

    it('F-2412: Uninstall ends the servers and removes the data folder', async () => {
      const host = powershellHost();
      const parameters = parametersFor();
      const dataFolder = path.join(host.home, parameters.dataFolderName);
      const sleeper = sleeperIn(path.join(dataFolder, 'bin', 'old'));
      deepStrictEqual(
        [
          factsOf(runOn(host, single('uninstall'), parameters), []),
          await endedSoon(sleeper),
          existsSync(dataFolder),
        ],
        [{status: 'Ok'}, true, false],
      );
    });

    it("F-2407: with an install root, Uninstall also ends the home folder's servers and removes that data folder", async () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        installRoot: path.join(host.root, 'root'),
      };
      const homeData = path.join(host.home, parameters.dataFolderName);
      const sleeper = sleeperIn(path.join(homeData, 'bin', 'old'));
      runOn(host, single('uninstall'), parameters);
      deepStrictEqual(
        [await endedSoon(sleeper), existsSync(homeData)],
        [true, false],
      );
    });

    it('F-2411: no data folder name touches nothing', () => {
      const host = powershellHost();
      const parameters = {...parametersFor(), dataFolderName: ''};
      writeFileSync(path.join(host.home, 'kept'), 'kept');
      deepStrictEqual(
        [
          factsOf(runOn(host, single('kill'), parameters), []),
          existsSync(path.join(host.home, 'kept')),
        ],
        [{status: 'Ok'}, true],
      );
    });
  },
);

/** Makes the folders under `bin/`, each with the age in seconds it is given, oldest last. */
function installsAged(
  host: PowershellHost,
  parameters: ScriptParameters,
  ages: Readonly<Record<string, number>>,
): string {
  const installs = path.join(host.home, parameters.dataFolderName, 'bin');
  const now = Date.now() / 1000;
  for (const [name, seconds] of Object.entries(ages)) {
    mkdirSync(path.join(installs, name), {recursive: true});
    utimesSync(path.join(installs, name), now - seconds, now - seconds);
  }
  return installs;
}

const COMMIT_A = 'a'.repeat(40);
const COMMIT_B = 'b'.repeat(40);
const COMMIT_C = 'c'.repeat(40);

describePlayedWindowsHost(
  'the PowerShell cleanup, run under pwsh',
  function () {
    this.timeout(60000);

    it('F-2413, F-2413 AC-30: keepNewest keeps the current install, which counts as one of the installs kept, and the newest old ones, whether the current one is the oldest, the newest or in between', () => {
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'keepNewest' as const, count: 3},
      };
      deepStrictEqual(
        [
          {
            [parameters.commit]: 400,
            [COMMIT_A]: 10,
            [COMMIT_B]: 20,
            [COMMIT_C]: 30,
          },
          {
            [parameters.commit]: 5,
            [COMMIT_A]: 10,
            [COMMIT_B]: 20,
            [COMMIT_C]: 30,
          },
          {
            [parameters.commit]: 15,
            [COMMIT_A]: 10,
            [COMMIT_B]: 20,
            [COMMIT_C]: 30,
          },
        ].map(ages => {
          const host = powershellHost();
          const installs = installsAged(host, parameters, ages);
          runOn(host, single('cleanup'), parameters);
          return readdirSync(installs).sort();
        }),
        [
          [COMMIT_A, COMMIT_B, parameters.commit].sort(),
          [COMMIT_A, COMMIT_B, parameters.commit].sort(),
          [COMMIT_A, COMMIT_B, parameters.commit].sort(),
        ],
      );
    });

    it('F-2413 AC-30: keepNewest of a data folder with no install of the current commit keeps the newest installs up to the count', () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'keepNewest' as const, count: 2},
      };
      const installs = installsAged(host, parameters, {
        [COMMIT_A]: 10,
        [COMMIT_B]: 20,
        [COMMIT_C]: 30,
      });
      runOn(host, single('cleanup'), parameters);
      deepStrictEqual(
        readdirSync(installs).sort(),
        [COMMIT_A, COMMIT_B].sort(),
      );
    });

    it('F-2413: keepNewest removes a leftover that was modified two hours ago, and one modified a minute ago stays, as does another folder', () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'keepNewest' as const, count: 5},
      };
      const installs = installsAged(host, parameters, {
        [parameters.commit]: 10,
        [`${COMMIT_A}-1700000000000`]: 7200,
        [`${COMMIT_B}-1700000000000`]: 60,
        notes: 40,
      });
      runOn(host, single('cleanup'), parameters);
      deepStrictEqual(
        readdirSync(installs).sort(),
        [`${COMMIT_B}-1700000000000`, 'notes', parameters.commit].sort(),
      );
    });

    it('F-2413: onlyCurrentRemoveLeftovers removes other commits and leftovers, and keeps the rest', () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'onlyCurrentRemoveLeftovers' as const},
      };
      const installs = installsAged(host, parameters, {
        [parameters.commit]: 10,
        [COMMIT_A]: 20,
        [`${COMMIT_B}-1700000000000`]: 30,
        notes: 40,
      });
      runOn(host, single('cleanup'), parameters);
      deepStrictEqual(
        readdirSync(installs).sort(),
        ['notes', parameters.commit].sort(),
      );
    });

    it('F-2413: onlyCurrentKeepLeftovers removes only other commits', () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'onlyCurrentKeepLeftovers' as const},
      };
      const installs = installsAged(host, parameters, {
        [parameters.commit]: 10,
        [COMMIT_A]: 20,
        [`${COMMIT_B}-1700000000000`]: 30,
      });
      runOn(host, single('cleanup'), parameters);
      deepStrictEqual(
        readdirSync(installs).sort(),
        [`${COMMIT_B}-1700000000000`, parameters.commit].sort(),
      );
    });

    it('F-2408: an install whose lock another step holds is left', async () => {
      const host = powershellHost();
      const parameters = {
        ...parametersFor(),
        cleanup: {kind: 'onlyCurrentKeepLeftovers' as const},
      };
      const installs = installsAged(host, parameters, {[COMMIT_A]: 20});
      const lock = path.join(
        installs,
        COMMIT_A,
        `${parameters.lock.filePrefix}.${COMMIT_A}`,
      );
      const holder = await holdingLock(lock);
      try {
        await runOnWhileServing(host, single('cleanup'), parameters);
        deepStrictEqual(existsSync(path.join(installs, COMMIT_A)), true);
      } finally {
        await released(holder);
      }
    });

    describe('the cli-bin stages of killed runs (card #2886)', () => {
      /** The host's cli-bin, with bin/ present so the cleanup reaches it. */
      function cliBin(
        host: PowershellHost,
        parameters: ScriptParameters,
      ): string {
        const data = path.join(host.home, parameters.dataFolderName);
        mkdirSync(path.join(data, 'bin'), {recursive: true});
        return path.join(data, 'cli-bin');
      }

      /** A host with its cli-bin present, the cleanup's parameters, and the per-run name prefix. */
      function sweepHost(): {
        host: PowershellHost;
        parameters: ScriptParameters;
        cliBinFolder: string;
        prefix: string;
      } {
        const host = powershellHost();
        const parameters = {
          ...parametersFor(),
          cleanup: {kind: 'onlyCurrentKeepLeftovers' as const},
        };
        return {
          host,
          parameters,
          cliBinFolder: cliBin(host, parameters),
          prefix: `${parameters.commit}.1700000000000`,
        };
      }

      it('removes a stage of a dead pid with its .stage. and .archive. entries, and keeps the stage of a live pid', () => {
        const {host, parameters, cliBinFolder, prefix} = sweepHost();
        deadStage(cliBinFolder, prefix);
        const liveStageName = liveStage(cliBinFolder, prefix, false);
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(readdirSync(cliBinFolder).sort(), [liveStageName]);
      });

      it('keeps the .stage. and .archive. entries of a live pid', () => {
        const {host, parameters, cliBinFolder, prefix} = sweepHost();
        const liveStageName = liveStage(cliBinFolder, prefix, true);
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(
          readdirSync(cliBinFolder).sort(),
          [
            liveStageName,
            `${liveStageName}.archive.${String(process.pid)}`,
            `${liveStageName}.stage.${String(process.pid)}`,
          ].sort(),
        );
      });

      it('removes an empty cli-bin', () => {
        const {host, parameters, cliBinFolder} = sweepHost();
        mkdirSync(cliBinFolder, {recursive: true});
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(existsSync(cliBinFolder), false);
      });

      it('leaves a name that is not the per-run form', () => {
        const {host, parameters, cliBinFolder} = sweepHost();
        for (const name of ['notes', 'two.fields']) {
          mkdirSync(path.join(cliBinFolder, name), {recursive: true});
        }
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(readdirSync(cliBinFolder).sort(), [
          'notes',
          'two.fields',
        ]);
      });

      it('keeps a per-run name whose third field is not a pid', () => {
        const {host, parameters, cliBinFolder} = sweepHost();
        for (const name of ['a.b.c', 'x.y.']) {
          mkdirSync(path.join(cliBinFolder, name), {recursive: true});
        }
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(readdirSync(cliBinFolder).sort(), ['a.b.c', 'x.y.']);
      });

      it('keeps a dead stage younger than the sweep floor of ten minutes', () => {
        const {host, parameters, cliBinFolder, prefix} = sweepHost();
        const deadStageName = bareStage(cliBinFolder, prefix);
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(readdirSync(cliBinFolder).sort(), [deadStageName]);
      });

      it('keeps a dead stage whose mtime is in the future', () => {
        const {host, parameters, cliBinFolder, prefix} = sweepHost();
        const deadStageName = bareStage(cliBinFolder, prefix);
        const future = new Date(Date.now() + 2 * 60_000);
        utimesSync(path.join(cliBinFolder, deadStageName), future, future);
        runOn(host, single('cleanup'), parameters);
        deepStrictEqual(readdirSync(cliBinFolder).sort(), [deadStageName]);
      });

      it('keeps a non-empty cli-bin without asking for confirmation', () => {
        const {host, parameters, cliBinFolder, prefix} = sweepHost();
        const liveStageName = liveStage(cliBinFolder, prefix, false);
        // A file inside the stage, so cli-bin stays non-empty after the sweep.
        writeFileSync(path.join(cliBinFolder, liveStageName, 'partial'), '');
        // The file moves the stage's own mtime: age it again, so only the pid check can keep it.
        agePastFloor(cliBinFolder, [liveStageName]);
        const {stdout, stderr} = streamsOf(host, single('cleanup'), parameters);
        deepStrictEqual(
          [
            factsOf(blockOf(stdout), []),
            readdirSync(cliBinFolder).sort(),
            stderr,
          ],
          [{status: 'Ok'}, [liveStageName], ''],
        );
      });
    });
  },
);

/** The key of the CLI's place in the parameters. */
const CLI_PARAMETERS = 'cli';

/** The parameters of a CLI step: the CLI's name and data folder, and its archive. */
function cliParameters(
  host: PowershellHost,
  overrides: Partial<ScriptParameters> = {},
): ScriptParameters {
  return {
    ...parametersFor(),
    launcher: 'codium',
    archiveFormat: 'zip',
    [CLI_PARAMETERS]: {
      name: 'codium-abc123',
      dataFolder: path.join(host.root, 'cli-data'),
    },
    ...overrides,
  };
}

/** Where the CLI is installed for the parameters on the host. */
function cliFileOf(host: PowershellHost, parameters: ScriptParameters): string {
  return path.join(
    host.home,
    parameters.dataFolderName,
    parameters.cli?.name ?? '',
  );
}

describePlayedWindowsHost(
  'the PowerShell CLI install, run under pwsh',
  function () {
    this.timeout(60000);

    it('F-2403: the CLI is unpacked into a stage and its program moved into the data folder', () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: serverArchive(host, 'codium'),
      });
      const outcome = factsOf(runOn(host, single('installCli'), parameters), [
        'cli.path',
      ]);
      deepStrictEqual(
        [
          outcome,
          readFileSync(cliFileOf(host, parameters), 'utf8'),
          existsSync(
            path.join(host.home, parameters.dataFolderName, 'cli-bin'),
          ),
        ],
        [
          {status: 'Ok', 'cli.path': cliFileOf(host, parameters)},
          'launcher',
          false,
        ],
      );
    });

    it('F-2103 AC-2 (ruling-3082-cli-data-dir): the CLI install makes no bin folder, and a data folder that cannot be made is a write failure, named', () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: serverArchive(host, 'codium'),
      });
      const installed = factsOf(runOn(host, single('installCli'), parameters), [
        'cli.path',
      ]);
      const dataFolder = path.join(host.home, parameters.dataFolderName);
      const blocked = powershellHost();
      const blockedParameters = cliParameters(blocked, {
        archivePath: serverArchive(blocked, 'codium'),
      });
      writeFileSync(
        path.join(blocked.home, blockedParameters.dataFolderName),
        'a file',
      );
      deepStrictEqual(
        [
          installed,
          existsSync(path.join(dataFolder, 'bin')),
          factsOf(runOn(blocked, single('installCli'), blockedParameters), [
            'server.writeFailedPath',
          ]),
        ],
        [
          {status: 'Ok', 'cli.path': cliFileOf(host, parameters)},
          false,
          {
            status: 'CreateInstallDirFailed',
            'server.writeFailedPath': path.join(
              blocked.home,
              blockedParameters.dataFolderName,
            ),
          },
        ],
      );
    });

    it('F-2403: an installed CLI is kept', () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: path.join(host.root, 'absent.zip'),
      });
      mkdirSync(path.dirname(cliFileOf(host, parameters)), {recursive: true});
      writeFileSync(cliFileOf(host, parameters), 'kept');
      deepStrictEqual(
        [
          factsOf(runOn(host, single('installCli'), parameters), []),
          readFileSync(cliFileOf(host, parameters), 'utf8'),
        ],
        [{status: 'Ok'}, 'kept'],
      );
    });

    it('F-2403: an archive without the CLI fails to unpack, and the stage is cleared', () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: serverArchive(host, 'other'),
      });
      deepStrictEqual(
        [
          factsOf(runOn(host, single('installCli'), parameters), []),
          existsSync(
            path.join(host.home, parameters.dataFolderName, 'cli-bin'),
          ),
        ],
        [{status: 'UnpackFailed'}, false],
      );
    });

    it('F-2408 BR-9 (ruling-2818-cli-no-host-lock): a lock another install holds does not stop the CLI install', async () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: serverArchive(host, 'codium'),
      });
      deepStrictEqual(
        await factsWhileLocked(host, parameters, 'installCli', []),
        {status: 'Ok'},
      );
    });

    it('ruling-2818-cli-no-host-lock: each run stages in its own folder and clears only that one', () => {
      const host = powershellHost();
      const parameters = cliParameters(host, {
        archivePath: serverArchive(host, 'codium'),
      });
      const cliBin = path.join(host.home, parameters.dataFolderName, 'cli-bin');
      mkdirSync(path.join(cliBin, `${parameters.commit}.1.1`), {
        recursive: true,
      });
      deepStrictEqual(
        [
          factsOf(runOn(host, single('installCli'), parameters), []),
          readdirSync(cliBin),
        ],
        [{status: 'Ok'}, [`${parameters.commit}.1.1`]],
      );
    });

    it('F-2403: a CLI download answered 404 fails, and says so', async () => {
      const {server, address} = await serving(404, Buffer.from('missing'));
      try {
        const host = powershellHost();
        deepStrictEqual(
          factsOf(
            await runOnWhileServing(
              host,
              single('installCli'),
              cliParameters(host, {archiveUrl: address}),
            ),
            ['server.downloadStatus'],
          ),
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
        );
      } finally {
        server.close();
      }
    });
  },
);

/** The token's stand-ins for `entries`, and the parent `parent` unless the native query is to run. */
function cliStub(
  host: PowershellHost,
  entries: readonly StandInEntry[],
  parent: number | 'native',
): string {
  return [
    tokenStub(host, entries),
    ...(parent === 'native'
      ? []
      : [`function Get-ParentProcessId { return ${String(parent)} }`]),
  ].join('\n');
}

/** A stand-in CLI that names its arguments in its log, says it listens on 4243, and stays up a while. */
function standInCli(
  host: PowershellHost,
  parameters: ScriptParameters,
  body: string,
): void {
  const cliFile = cliFileOf(host, parameters);
  mkdirSync(path.dirname(cliFile), {recursive: true});
  writeFileSync(cliFile, `#!/bin/sh\n${body}\n`);
  chmodSync(cliFile, 0o755);
}

const READY_CLI = [
  'echo "args: $*"',
  'echo "Listening on 127.0.0.1:4243"',
  'sleep 5',
].join('\n');

/** The Windows variables with the CLI's token requirement set. */
const CLI_VARIABLES = {...WINDOWS_VARIABLES, VSCODE_CLI_REQUIRE_TOKEN: '1'};

/** The CLI's token file for the parameters. */
function tokenOf(parameters: ScriptParameters): string {
  return path.join(parameters.cli?.dataFolder ?? '', 'connection-token');
}

/** The CLI's own log for the parameters on the host. */
function cliLogOf(host: PowershellHost, parameters: ScriptParameters): string {
  return readFileSync(
    path.join(
      host.home,
      parameters.dataFolderName,
      `.cli.${parameters.commit}.log`,
    ),
    'utf8',
  );
}

/**
 * A CLI start on a new host with a ready stand-in CLI, a token file holding `token` beforehand (or none), the token ACL
 * `entries` and the parent `parent`; gives the host, the parameters and the result block.
 */
function startedCli(
  token: string | undefined,
  entries: Parameters<typeof cliStub>[1],
  parent: Parameters<typeof cliStub>[2],
): {
  host: PowershellHost;
  parameters: ScriptParameters;
  block: ResultBlock | 'none';
} {
  const host = powershellHost();
  const parameters = cliParameters(host);
  standInCli(host, parameters, READY_CLI);
  if (token !== undefined) {
    mkdirSync(path.dirname(tokenOf(parameters)), {recursive: true});
    writeFileSync(tokenOf(parameters), token);
  }
  return {
    host,
    parameters,
    block: runOn(
      host,
      single('startCli'),
      parameters,
      CLI_VARIABLES,
      cliStub(host, entries, parent),
    ),
  };
}

/** Whether the token file holds a new 32-character secret. */
function isNewToken(parameters: ScriptParameters): boolean {
  return /^[A-Za-z0-9]{32}$/.test(readFileSync(tokenOf(parameters), 'utf8'));
}

/** Stand-ins for the CIM cmdlets of the CLI's start: Create names process 999999, and `child` is what its children are. */
function cliCimStub(
  child: 'present' | 'absent' | 'shortPath',
  record = '',
): string {
  return [
    'function New-CimInstance {',
    '  param($ClassName, [switch]$ClientOnly, $Property)',
    '  return [pscustomobject]@{Property = $Property}',
    '}',
    'function Invoke-CimMethod {',
    '  param($ClassName, $MethodName, $Arguments, $ErrorAction)',
    "  Set-Content -LiteralPath $CliLog -Value 'Listening on 127.0.0.1:4243'",
    '  return [pscustomobject]@{ReturnValue = 0; ProcessId = 999999}',
    '}',
    'function Get-CimInstance {',
    '  param($ClassName, $Filter, $ErrorAction)',
    child === 'absent'
      ? '  return $null'
      : `  return [pscustomobject]@{ProcessId = $PID; Name = [System.IO.Path]::GetFileName($CLI_FILE); ExecutablePath = ${
          child === 'shortPath' ? "'C:\\\\RUNNER~1\\\\cli.exe'" : '$CLI_FILE'
        }}`,
    '}',
    ...(record === ''
      ? []
      : [
          'function Stop-ServerTree([int]$ServerId) {',
          `  Add-Content -LiteralPath '${record}' -Value ('tree ' + $ServerId)`,
          '}',
        ]),
  ].join('\n');
}

/** The CLI's start on a host whose CIM calls are stood in (or not, with `stub` empty), and its result block. */
function cliStartedWith(stub: string): ResultBlock | 'none' {
  const host = powershellHost();
  const parameters = cliParameters(host);
  standInCli(host, parameters, READY_CLI);
  return runOn(
    host,
    single('startCli'),
    parameters,
    {...CLI_VARIABLES, ComSpec: 'C:\\Windows\\System32\\cmd.exe'},
    `${cliStub(host, THREE_PRINCIPALS, 4242)}\n${stub}`,
  );
}

/** The CLI's start with the CIM calls of `child` stood in, the block it gave and the process trees it ended. */
function cliStartedRecording(child: 'present' | 'absent' | 'shortPath'): {
  block: ResultBlock | 'none';
  trees: string[];
} {
  const host = powershellHost();
  const parameters = cliParameters(host);
  standInCli(host, parameters, READY_CLI);
  const record = path.join(host.root, 'trees.txt');
  const block = runOn(
    host,
    single('startCli'),
    parameters,
    {...CLI_VARIABLES, ComSpec: 'C:\\Windows\\System32\\cmd.exe'},
    `${cliStub(host, THREE_PRINCIPALS, 4242)}\n${cliCimStub(child, record)}`,
  );
  return {
    block,
    trees: existsSync(record)
      ? readFileSync(record, 'utf8').split('\n').filter(Boolean)
      : [],
  };
}

describePlayedWindowsHost(
  'the PowerShell CLI start, run under pwsh',
  function () {
    this.timeout(60000);

    it('#3333: a CLI that does not show ends the whole tree of the process Create returned, not only that process', () => {
      deepStrictEqual(cliStartedRecording('absent').trees, ['tree 999999']);
    });

    it('#3333: a CLI that shows under the wrapper is found by its name when the host lists its path with 8.3 short names, and no tree is ended', () => {
      const {block, trees} = cliStartedRecording('shortPath');
      deepStrictEqual(
        [
          factsOf(block, ['cli.startDetached']),
          block !== 'none' && block.cliFacts.pid !== '999999',
          trees,
        ],
        [{status: 'Ok', 'cli.startDetached': undefined}, true, []],
      );
    });

    it('#3333: the CLI log is emptied and the server and CLI PID writes are made by Set-Content, which a constrained language mode allows', () => {
      const parameters = parametersFor();
      const startCli = scriptFor(
        single('startCli'),
        'powershell',
        cliParameters(powershellHost()),
      );
      const start = scriptFor(single('start'), 'powershell', parameters);
      deepStrictEqual(
        [
          startCli.includes(
            "Set-Content -LiteralPath $CliLog -Value '' -NoNewline",
          ),
          startCli.includes('WriteAllText($CliLog'),
          start.includes(
            "Set-Content -LiteralPath $PID_FILE -Value ([string]$ServerProcess.Id + ' ' + [string]$ServerProcess.StartTime.Ticks) -NoNewline -Encoding ascii",
          ),
          start.includes('WriteAllText($PID_FILE'),
        ],
        [true, false, true, false],
      );
    });

    it('#3333: the CLI created through cmd is recorded by its own process, the child of the one Create returned', () => {
      const block = cliStartedWith(cliCimStub('present'));
      deepStrictEqual(
        [
          factsOf(block, ['cli.port', 'cli.startDetached']),
          block !== 'none' &&
            block.cliFacts.pid !== undefined &&
            block.cliFacts.pid !== '999999',
        ],
        [
          {status: 'Ok', 'cli.port': '4243', 'cli.startDetached': undefined},
          true,
        ],
      );
    });

    it('#3333: a CLI that does not show under the process Create returned within 5 s ends that process and starts as before, and the fact names it', () => {
      deepStrictEqual(
        factsOf(cliStartedWith(cliCimStub('absent')), [
          'cli.port',
          'cli.startDetached',
        ]),
        {
          status: 'Ok',
          'cli.port': '4243',
          'cli.startDetached':
            'the CLI did not start under process 999999 within 5 s',
        },
      );
    });

    it('#3333: where the host has no CIM cmdlets the CLI starts as before and the fact says why', () => {
      const block = cliStartedWith('');
      const reason =
        block === 'none' ? undefined : block.cliFacts.startDetached;
      deepStrictEqual(
        [
          factsOf(block, ['cli.port']),
          typeof reason === 'string' && reason !== '',
        ],
        [{status: 'Ok', 'cli.port': '4243'}, true],
      );
    });

    it('F-2403: the CLI starts with a new token whose ACL is set before the secret, and with its native parent', () => {
      const {host, parameters, block} = startedCli(
        undefined,
        THREE_PRINCIPALS,
        4242,
      );
      deepStrictEqual(
        [
          factsOf(block, ['cli.port', 'cli.parent']),
          isNewToken(parameters),
          readFileSync(aclRecordOf(host), 'utf8').trim().split('\n'),
          cliLogOf(host, parameters).includes('--parent-process-id 4242'),
        ],
        [
          {status: 'Ok', 'cli.port': '4243', 'cli.parent': 'native'},
          true,
          [
            'protected True',
            'length 0',
            `rule ${USER_SID} FullControl Allow`,
            'rule S-1-5-18 FullControl Allow',
            'rule S-1-5-32-544 FullControl Allow',
          ],
          true,
        ],
      );
    });

    it('F-2403: where the native parent query fails, the CLI starts without the flag, and says so', () => {
      const {host, parameters, block} = startedCli(
        undefined,
        THREE_PRINCIPALS,
        'native',
      );
      deepStrictEqual(
        [
          factsOf(block, ['cli.parent']),
          cliLogOf(host, parameters).includes('--parent-process-id'),
        ],
        [{status: 'Ok', 'cli.parent': 'none'}, false],
      );
    });

    it('F-2403: a token only the user, SYSTEM and Administrators may read is kept, a deny entry and a non-reading right ignored', () => {
      const {parameters} = startedCli(
        'kept-token',
        [
          ...THREE_PRINCIPALS,
          {principal: 'S-1-5-32-545', rights: 2032127, type: 'Deny'},
          {principal: 'S-1-5-32-545', rights: 0x100000, type: 'Allow'},
        ],
        0,
      );
      deepStrictEqual(readFileSync(tokenOf(parameters), 'utf8'), 'kept-token');
    });

    it('F-2403: a token another principal may read is rewritten, compared by SID', () => {
      const {parameters} = startedCli(
        'loose-token',
        [
          ...THREE_PRINCIPALS,
          {principal: 'S-1-5-32-545', rights: 0x1, type: 'Allow'},
        ],
        0,
      );
      deepStrictEqual(isNewToken(parameters), true);
    });

    it('F-2403: no token required, no CLI, or a CLI that ends early fails the start', () => {
      const host = powershellHost();
      const parameters = cliParameters(host);
      const stub = cliStub(host, THREE_PRINCIPALS, 0);
      const missing = factsOf(
        runOn(host, single('startCli'), parameters, CLI_VARIABLES, stub),
        [],
      );
      standInCli(host, parameters, 'exit 1');
      deepStrictEqual(
        [
          missing,
          factsOf(
            runOn(
              host,
              single('startCli'),
              parameters,
              WINDOWS_VARIABLES,
              stub,
            ),
            ['cli.tokenMissing'],
          ),
          factsOf(
            runOn(host, single('startCli'), parameters, CLI_VARIABLES, stub),
            [],
          ),
        ],
        [
          {status: 'ServerFailedToStart'},
          {status: 'ServerFailedToStart', 'cli.tokenMissing': 'yes'},
          {status: 'ServerFailedToStart'},
        ],
      );
    });
  },
);

describePlayedWindowsHost(
  'the PowerShell CLI stop, run under pwsh',
  function () {
    this.timeout(60000);

    it('F-2403: the recorded CLI is ended while it is still the CLI, and nothing else is', async () => {
      const host = powershellHost();
      const base = cliParameters(host);
      const cliProgram = sleepCopyAt(cliFileOf(host, base));
      const other = sleeperIn(path.join(host.root, 'other'));
      try {
        const outcomes = [cliProgram.pid ?? 0, other, 'x1'].map(processId =>
          factsOf(
            runOn(host, single('stopCli'), {
              ...base,
              [CLI_PARAMETERS]: {
                ...(base.cli ?? {name: '', dataFolder: ''}),
                stopProcessId: processId as number,
              },
            }),
            ['cli.stopped'],
          ),
        );
        deepStrictEqual(
          [outcomes, await endedSoon(cliProgram.pid ?? 0), isRunning(other)],
          [
            [
              {status: 'Ok', 'cli.stopped': 'yes'},
              {status: 'Ok', 'cli.stopped': 'no'},
              {status: 'Ok', 'cli.stopped': 'no'},
            ],
            true,
            true,
          ],
        );
      } finally {
        process.kill(other);
      }
    });
  },
);

describe('the PowerShell bootstrap script, as text', () => {
  it('F-2701: a step it does not have yet still answers with a failure', () => {
    deepStrictEqual(
      scriptFor(
        {installMode: 'stepwise', step: 'prepare'},
        'powershell',
        parametersFor(),
      ).includes('status=ServerFailedToStart'),
      true,
    );
  });

  it('F-2701: rendering a step it does not have is a programming error', () => {
    throws(
      () =>
        powershellScript(
          {installMode: 'stepwise', step: 'prepare'},
          parametersFor(),
        ),
      /no prepare step/,
    );
  });

  it('F-2701 AC-18: the start words go bare, so the batch launcher reads its first word, and a word that needs quotes is quoted', () => {
    const parameters = parametersFor();
    const line = scriptFor(single('start'), 'powershell', {
      ...parameters,
      start: {...parameters.start, extensions: ['pub.name@1.0.0']},
    })
      .split('\n')
      .find(each => each.includes('$SERVER_ARGUMENTS = '));
    deepStrictEqual(
      [
        line?.includes("@('--start-server', "),
        line?.includes(`'--install-extension', '"pub.name@1.0.0"'`),
      ],
      [true, true],
    );
  });

  it('F-2701: the probe stays below the Windows command-line limit', () => {
    deepStrictEqual(
      scriptFor(single('probe'), 'powershell', parametersFor()).length < 8192,
      true,
    );
  });
});

/** Stand-ins for the CIM cmdlets: the Create call records what it was given, writes the ready line, and names this process. */
function cimStub(record: string, result: {value: number}): string {
  return [
    'function New-CimInstance {',
    '  param($ClassName, [switch]$ClientOnly, $Property)',
    '  return [pscustomobject]@{Class = $ClassName; Property = $Property}',
    '}',
    'function Invoke-CimMethod {',
    '  param($ClassName, $MethodName, $Arguments, $ErrorAction)',
    '  $Startup = $Arguments.ProcessStartupInformation.Property',
    `  Set-Content -LiteralPath '${record}' -Value @(`,
    "    ('line ' + $Arguments.CommandLine),",
    "    ('folder ' + $Arguments.CurrentDirectory),",
    "    ('show ' + $Startup.ShowWindow + ' ' + $Startup.ShowWindow.GetType().Name),",
    "    ('environment ' + (@($Startup.EnvironmentVariables) -contains ('REMOTE_OSS_PROBE=' + $env:REMOTE_OSS_PROBE))),",
    "    ('entries ' + (@($Startup.EnvironmentVariables).Count -eq @(Get-ChildItem Env:).Count)))",
    "  Set-Content -LiteralPath $LOG_FILE -Value 'Extension host agent listening on 4242'",
    `  return [pscustomobject]@{ReturnValue = ${String(result.value)}; ProcessId = $PID}`,
    '}',
  ].join('\n');
}

describePlayedWindowsHost(
  'the PowerShell start outside the session, run under pwsh with the CIM cmdlets stood in',
  function () {
    this.timeout(60000);

    /** A start on a host whose CIM calls are the stand-ins, with the launcher `launcher`; the record of the Create call. */
    function createdOn(
      launcher: string,
      value = 0,
    ): {block: ResultBlock | 'none'; record: string[]; host: PowershellHost} {
      const host = powershellHost();
      const parameters = quickStart();
      const named = {...parameters, launcher};
      standInServer(host, named, READY_SERVER);
      const record = path.join(host.root, 'create.txt');
      const block = runOn(
        host,
        single('start'),
        named,
        {
          ...WINDOWS_VARIABLES,
          ComSpec: 'C:\\Windows\\System32\\cmd.exe',
          REMOTE_OSS_PROBE: 'probe-value',
        },
        `${tokenStub(host, THREE_PRINCIPALS)}\n${cimStub(record, {value})}`,
      );
      return {
        block,
        record: existsSync(record)
          ? readFileSync(record, 'utf8').split('\n').filter(Boolean)
          : [],
        host,
      };
    }

    it('#3333: the server is created through cmd with its output files, the session’s whole environment and no window, and its pid file holds the process created', () => {
      const {block, record, host} = createdOn('bin/launcher.exe');
      const parameters = quickStart();
      const prefix = path.join(
        host.home,
        parameters.dataFolderName,
        `.${parameters.commit}`,
      );
      const launcher = path.join(
        installFolder(host, parameters),
        'bin/launcher.exe',
      );
      deepStrictEqual(
        [
          factsOf(block, ['server.port', 'server.startDetached']),
          record[0]?.startsWith(
            `line "C:\\Windows\\System32\\cmd.exe" /d /s /c ""${launcher}" `,
          ),
          record[0]?.endsWith(` > "${prefix}.log" 2> "${prefix}.err.log""`),
          record.slice(1),
          /^[0-9]+ [0-9]+$/.test(readFileSync(`${prefix}.pid`, 'utf8')),
        ],
        [
          {
            status: 'Ok',
            'server.port': '4242',
            'server.startDetached': undefined,
          },
          true,
          true,
          [
            `folder ${process.cwd()}`,
            'show 0 UInt16',
            'environment True',
            'entries True',
          ],
          true,
        ],
      );
    });

    it('#3333: a batch launcher is created through the same cmd line, its path quoted once', () => {
      const {record, host} = createdOn('bin/launcher.cmd');
      const parameters = quickStart();
      const launcher = path.join(
        installFolder(host, parameters),
        'bin/launcher.cmd',
      );
      deepStrictEqual(
        record[0]?.startsWith(
          `line "C:\\Windows\\System32\\cmd.exe" /d /s /c ""${launcher}" `,
        ),
        true,
      );
    });

    it('#3333: a Create that returns a non-zero value falls back to Start-Process and says why', () => {
      const {block} = createdOn('bin/launcher.exe', 9);
      deepStrictEqual(factsOf(block, ['server.port', 'server.startDetached']), {
        status: 'Ok',
        'server.port': '4242',
        'server.startDetached': 'Win32_Process.Create returned 9',
      });
    });
  },
);

describePlayedWindowsHost(
  'the Windows arguments of the PowerShell script, under pwsh',
  function () {
    this.timeout(30000);

    /** Values a command line splits wrongly unless they are quoted as the C runtime reads them. */
    const VALUES = [
      'plain',
      'a b',
      'say "hi"',
      'a\\"b',
      'C:\\dir\\',
      'C:\\dir\\file',
      '',
    ];

    it('ADR-0013: ConvertTo-WindowsArgument quotes as windowsArgument does, and .NET splits the joined line back into the values', () => {
      const script = [
        ...POWERSHELL_FUNCTIONS.common,
        `$Values = @(${VALUES.map(value => powershellQuote(value)).join(', ')})`,
        '$Quoted = @($Values | ForEach-Object { ConvertTo-WindowsArgument $_ })',
        '$Quoted | ForEach-Object { [Console]::Out.Write(\'quoted \' + $_ + "`n") }',
        "$Start = New-Object System.Diagnostics.ProcessStartInfo 'printf'",
        "$Start.Arguments = (ConvertTo-WindowsArgument '%s|') + ' ' + ($Quoted -join ' ')",
        '$Start.UseShellExecute = $false',
        '$Start.RedirectStandardOutput = $true',
        '$Child = [System.Diagnostics.Process]::Start($Start)',
        '[Console]::Out.Write(\'split \' + $Child.StandardOutput.ReadToEnd() + "`n")',
        '$Child.WaitForExit()',
      ].join('\n');
      const host = powershellHost();
      const file = path.join(host.root, 'arguments.ps1');
      writeFileSync(file, script);
      const pwshRun = spawnSync(
        'pwsh',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', file],
        {encoding: 'utf8'},
      );
      const lines = pwshRun.stdout.split('\n');
      deepStrictEqual(
        [
          lines.filter(line => line.startsWith('quoted ')),
          lines.find(line => line.startsWith('split ')),
        ],
        [
          VALUES.map(value => `quoted ${windowsArgument(value)}`),
          `split ${VALUES.map(value => `${value}|`).join('')}`,
        ],
      );
    });
  },
);

/** Runs `script` under pwsh with this client's own environment, and gives its standard output's lines. */
function realOutputOf(script: readonly string[]): string[] {
  const host = powershellHost();
  const file = path.join(host.root, 'real.ps1');
  writeFileSync(file, script.join('\n'));
  const pwshRun = spawnSync('pwsh', [...PWSH_ARGUMENTS, file], {
    encoding: 'utf8',
    env: {...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1'},
  });
  return pwshRun.stdout.split(/\r?\n/u);
}

/** The values of the lines of `lines` that start with `name` and a space, in order. */
function valuesNamed(lines: readonly string[], name: string): string[] {
  return lines
    .filter(line => line.startsWith(`${name} `))
    .map(line => line.slice(name.length + 1));
}

describeWindowsClientRuns(
  'the PowerShell script on this Windows client, under its real pwsh',
  function () {
    this.timeout(60000);

    it('F-2701: the probe of this client reports it as win32, with its own profile folder as the home', () => {
      const {head, body} = powershellParts(single('probe'), parametersFor());
      const lines = realOutputOf([head, body]);
      deepStrictEqual(
        factsOf(blockOf(lines.join('\n')), ['host.os', 'host.home']),
        {status: 'Ok', 'host.os': 'win32', 'host.home': homedir()},
      );
    });

    it('F-2409: a written token carries only the user, SYSTEM and Administrators, inheritance off, and reads as a valid token', () => {
      const host = powershellHost();
      const token = powershellQuote(path.join(host.root, 'token'));
      const lines = realOutputOf([
        ...POWERSHELL_FUNCTIONS.common,
        ...POWERSHELL_FUNCTIONS.secretToken,
        `Write-ConnectionToken ${token}`,
        `$Acl = Get-Acl -LiteralPath ${token}`,
        '[Console]::Out.Write(\'protected \' + $Acl.AreAccessRulesProtected + "`n")',
        "foreach ($Entry in @($Acl.Access)) { [Console]::Out.Write('entry ' + $Entry.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value + ' ' + $Entry.AccessControlType + \"`n\") }",
        '[Console]::Out.Write(\'user \' + (Get-CurrentUserSid) + "`n")',
        `[Console]::Out.Write('valid ' + (Test-ConnectionToken ${token}) + "\`n")`,
      ]);
      const [user = ''] = valuesNamed(lines, 'user');
      deepStrictEqual(
        [
          valuesNamed(lines, 'protected'),
          valuesNamed(lines, 'entry').sort(),
          valuesNamed(lines, 'valid'),
        ],
        [
          ['True'],
          [`${user} Allow`, 'S-1-5-18 Allow', 'S-1-5-32-544 Allow'].sort(),
          ['True'],
        ],
      );
    });

    it('F-2409: the parent process the CLI start reads is the process that started pwsh', () => {
      const lines = realOutputOf([
        ...POWERSHELL_FUNCTIONS.cliStart,
        '[Console]::Out.Write(\'parent \' + (Get-ParentProcessId) + "`n")',
      ]);
      deepStrictEqual(valuesNamed(lines, 'parent'), [String(process.pid)]);
    });
  },
);
