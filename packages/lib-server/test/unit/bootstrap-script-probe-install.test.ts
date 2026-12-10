/**
 * @fileoverview The POSIX bootstrap script's probe, install and stepwise install rows, run for real over stand-in tools.
 */

import {deepStrictEqual} from 'node:assert';
import {spawn, spawnSync} from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  symlinkSync,
  unlinkSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  statSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {NOISE_LINES} from 'lib-host/testing/noise';
import {
  type BootstrapRequest,
  scriptFor,
  type ScriptParameters,
} from '../../src/index.ts';
import {
  blockOf,
  callsOf,
  type FakeHost,
  installFolder,
  parametersFor,
  runScript,
  type RunOptions,
  single,
  type Stub,
} from './fake-host.ts';
import {downloadPercents, unpackPercents} from './progress-rows.ts';
import {
  holdLinkLock,
  installHostHooks,
  lockInTemporaryFolder,
  serverFactsOf,
  statusAndFacts,
  statusOf,
} from './bootstrap-script.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

/** The names of the downloaders the stand-ins recorded, in call order. */
function downloadersCalled(host: FakeHost): string[] {
  return callsOf(host)
    .filter(call => !call.startsWith('proxy='))
    .map(call => call.split(' ')[0] ?? '');
}

/** The `.response` files the fetch left in the install folder. */
function leftoverResponses(host: FakeHost): string[] {
  return readdirSync(installFolder(host)).filter(file =>
    file.endsWith('.response'),
  );
}

/** A fresh TMPDIR under the host's call-file folder, made and returned for a row's response files. */
function fetchTmpFolder(host: FakeHost): string {
  const tmpFolder = path.join(path.dirname(host.callsFile), 'fetch-tmp');
  mkdirSync(tmpFolder);
  return tmpFolder;
}

/**
 * The run of a fetch the host answers with a 404 while its response is watched: the status and the download-status
 * fact, with the watched response under `tmpDir` and, given, a run timeout for a row that proves a fetch cannot
 * block.
 */
function fetch404Facts(
  host: FakeHost,
  tmpDir: string,
  timeoutMs?: number,
): unknown {
  const options: RunOptions = {
    environment: {
      TMPDIR: tmpDir,
      STUB_OBSERVE_RESPONSE: 'yes',
      STUB_FETCH_ERROR: '  HTTP/1.1 404 Not Found',
    },
  };
  if (timeoutMs !== undefined) {
    options.timeoutMs = timeoutMs;
  }
  return statusAndFacts(
    host,
    single('install'),
    parametersFor(),
    ['server.downloadStatus'],
    options,
  );
}

/** The calls that stand for the response files a watched fetch wrote: the install folder's count and TMPDIR's. */
function responseWatchCalls(host: FakeHost): string[] {
  return callsOf(host).filter(
    call =>
      call.startsWith('install-folder-responses=') ||
      call.startsWith('tmp-responses='),
  );
}

/** The calls that stand for the response files a fetch wrote beside the archive. */
function installFolderResponseCalls(host: FakeHost): string[] {
  return callsOf(host).filter(call =>
    call.startsWith('install-folder-responses='),
  );
}

/** The names of the response files a watched fetch wrote under TMPDIR, in call order. */
function tmpResponseNames(host: FakeHost): string[] {
  return callsOf(host)
    .filter(call => call.startsWith('tmp-response='))
    .map(call => path.basename(call.slice('tmp-response='.length)));
}

/** Whether a path is still a FIFO, by its mode bits, which every host reads the same. */
function isFifo(file: string): boolean {
  return (statSync(file).mode & 0o170000) === 0o010000;
}

/** The smallest step between consecutive percents, ignoring the closing 100. */
function smallestStep(percents: readonly number[]): number {
  const steps = percents
    .slice(0, -1)
    .map((percent, index) => (percents[index + 1] ?? percent) - percent);
  return Math.min(...steps.slice(0, -1));
}

/**
 * Replaces the host's `ln` with one whose first call plays a window that released the lock between this window's
 * `ln` and its check: it removes both names and fails with "File exists". The second call does what `mode` says:
 * `real` links for real, `taken` creates the target as another window would and fails, `refused` fails without a target.
 */
function stubLink(host: FakeHost, mode: 'real' | 'taken' | 'refused'): void {
  const link = path.join(host.tools, 'ln');
  const realLink = readlinkSync(link);
  unlinkSync(link);
  const count = `${host.callsFile}.ln`;
  writeFileSync(
    link,
    [
      '#!/bin/sh',
      `COUNT=$(cat "${count}" 2>/dev/null || echo 0)`,
      `echo $((COUNT + 1)) >"${count}"`,
      'if [ "$COUNT" = 0 ]; then',
      '  rm -f "$1" "$2"',
      '  echo "ln: File exists" >&2',
      '  exit 1',
      'fi',
      mode === 'real' ? `exec "${realLink}" "$@"` : '',
      mode === 'taken' ? 'touch "$2"; echo "ln: File exists" >&2; exit 1' : '',
      mode === 'refused'
        ? 'echo "ln: Operation not permitted" >&2; exit 1'
        : '',
    ].join('\n'),
  );
  chmodSync(link, 0o755);
}

/**
 * Replaces the host's `mktemp` with a stand-in that prints the given path instead of making a fresh file, so the
 * fetch's response file becomes the item the row plants there and the guard's refusal of it is what the row tests.
 */
function stubMktemp(host: FakeHost, answer: string): void {
  const mktemp = path.join(host.tools, 'mktemp');
  unlinkSync(mktemp);
  writeFileSync(mktemp, ['#!/bin/sh', `printf '%s\\n' '${answer}'`].join('\n'));
  chmodSync(mktemp, 0o755);
}

describe('the POSIX bootstrap script', () => {
  it('transport contracts 5.0: the parameter block holds the umask', () => {
    const script = scriptFor(single('probe'), 'posixShell', {
      ...parametersFor(),
      installUmask: '022',
    });
    deepStrictEqual(
      [
        script.includes("INSTALL_UMASK='022'"),
        script.includes(
          '[ "$INSTALL_UMASK" = inherit ] || umask "$INSTALL_UMASK"',
        ),
      ],
      [true, true],
    );
  });
});

describeHostScriptRuns('the POSIX bootstrap script', () => {
  let host: FakeHost;
  const useHost = installHostHooks(made => {
    host = made;
  });

  function copiedParameters(removeArchive: boolean): ScriptParameters {
    const parameters = parametersFor();
    parameters.archivePath = path.join(host.home, 'copied.tar.gz');
    copyFileSync(host.archive, parameters.archivePath);
    parameters.removeArchive = removeArchive;
    return parameters;
  }

  describe('probe', () => {
    it('F-2401.BR-2: a Linux x86_64 host is Ok with its platform and architecture', () => {
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parametersFor(), [
          'host.os',
          'host.arch',
        ]),
        {status: 'Ok', 'host.os': 'linux', 'host.arch': 'x64'},
      );
    });

    it('ADR-0010: the probe: noise around and inside its stream changes nothing', () => {
      const noise = NOISE_LINES.map(line => `printf '%s\\n' '${line}'`);
      function loud(script: string): string {
        return [...noise, ...noise.map(line => `${line} >&2`), script].join(
          '\n',
        );
      }
      deepStrictEqual(
        blockOf(host, single('probe'), parametersFor(), {
          rewriteScript: loud,
        }),
        blockOf(host, single('probe'), parametersFor()),
      );
    });

    const ARCHITECTURES = [
      ['aarch64', 'arm64'],
      ['arm64', 'arm64'],
      ['armv7l', 'armhf'],
      ['armv8l', 'armhf'],
      ['x86_64', 'x64'],
      ['ppc64le', 'ppc64le'],
      ['riscv64', 'riscv64'],
      ['loongarch64', 'loong64'],
      ['s390x', 's390x'],
    ] as const;
    for (const [machine, expected] of ARCHITECTURES) {
      it(`F-2401.BR-2: ${machine} is the architecture ${expected}`, () => {
        deepStrictEqual(
          statusAndFacts(
            host,
            single('probe'),
            parametersFor(),
            ['host.arch'],
            {environment: {STUB_UNAME_M: machine}},
          ),
          {status: 'Ok', 'host.arch': expected},
        );
      });
    }

    for (const name of ['FreeBSD', 'OpenBSD', 'SunOS']) {
      it(`F-2401.7.E5: ${name} is UnsupportedPlatform`, () => {
        deepStrictEqual(
          statusOf(host, single('probe'), parametersFor(), {
            environment: {STUB_UNAME_S: name},
          }),
          'UnsupportedPlatform',
        );
      });
    }

    for (const machine of ['i686', 'armv6l', 'aarch64_be', 'ppc64']) {
      it(`#670 R1: ${machine} is UnsupportedArch and is reported as written`, () => {
        deepStrictEqual(
          statusAndFacts(
            host,
            single('probe'),
            parametersFor(),
            ['host.arch'],
            {environment: {STUB_UNAME_M: machine}},
          ),
          {status: 'UnsupportedArch', 'host.arch': machine},
        );
      });
    }

    /** Runs the probe with the loader folders `/lib` and `/usr/lib` pointed into a root that holds `loaders`. */
    function libcWithLoaders(loaders: readonly string[]): unknown {
      const root = path.join(host.home, 'loader-root');
      for (const loader of loaders) {
        mkdirSync(path.join(root, path.dirname(loader)), {recursive: true});
        writeFileSync(path.join(root, loader), '');
      }
      return statusAndFacts(
        host,
        single('probe'),
        parametersFor(),
        ['host.libc'],
        {
          rewriteScript: script =>
            script
              .replaceAll('/usr/lib/ld-musl-', `${root}/usr/lib/ld-musl-`)
              .replaceAll(' /lib/ld-musl-', ` ${root}/lib/ld-musl-`),
        },
      );
    }

    it('F-2401: a musl loader in /lib alone makes the host musl', () => {
      deepStrictEqual(libcWithLoaders(['lib/ld-musl-x86_64.so.1']), {
        status: 'Ok',
        'host.libc': 'musl',
      });
    });

    it('F-2401: a musl loader in /usr/lib alone makes the host musl', () => {
      deepStrictEqual(libcWithLoaders(['usr/lib/ld-musl-aarch64.so.1']), {
        status: 'Ok',
        'host.libc': 'musl',
      });
    });

    it('F-2401: a musl loader beats getconf on a host that has both', () => {
      useHost(['wget', 'getconf']);
      deepStrictEqual(libcWithLoaders(['lib/ld-musl-x86_64.so.1']), {
        status: 'Ok',
        'host.libc': 'musl',
      });
    });

    it('F-2703.7.E2: a host with getconf and no musl loader is glibc', () => {
      useHost(['wget', 'getconf']);
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parametersFor(), ['host.libc']),
        {status: 'Ok', 'host.libc': 'glibc'},
      );
    });

    it('F-2403.6.6: a BusyBox wget is reported as such', () => {
      deepStrictEqual(
        statusAndFacts(
          host,
          single('probe'),
          parametersFor(),
          ['host.wgetBusybox'],
          {environment: {STUB_WGET_HELP: 'BusyBox v1.36 multi-call binary'}},
        ),
        {status: 'Ok', 'host.wgetBusybox': 'yes'},
      );
    });

    it('F-2401: the probe reports which downloaders the host has', () => {
      useHost(['wget', 'curl']);
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parametersFor(), [
          'host.tool.wget',
          'host.tool.curl',
          'host.tool.flock',
        ]),
        {
          status: 'Ok',
          'host.tool.wget': 'yes',
          'host.tool.curl': 'yes',
          'host.tool.flock': 'no',
        },
      );
    });

    it('F-3902.10: the probe reports a server that is not installed yet', () => {
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parametersFor(), [
          'server.installed',
        ]),
        {status: 'Ok', 'server.installed': 'no'},
      );
    });

    it('F-3902.10: the probe reports an installed server', () => {
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parametersFor(), [
          'server.installed',
        ]),
        {status: 'Ok', 'server.installed': 'yes'},
      );
    });

    for (const [root, folder] of [
      [
        '~/srv',
        [
          'srv',
          '.server-data',
          'bin',
          'abc1230000000000000000000000000000000000',
        ],
      ],
      [
        '~',
        ['.server-data', 'bin', 'abc1230000000000000000000000000000000000'],
      ],
    ] as const) {
      it(`F-2407 AC-24 (ruling-1277-tilde): the install root ${root} stands for the host's home folder`, () => {
        deepStrictEqual(
          statusAndFacts(
            host,
            single('probe'),
            {...parametersFor(), installRoot: root},
            ['server.installDir'],
          ),
          {
            status: 'Ok',
            'server.installDir': path.join(host.home, ...folder),
          },
        );
      });
    }

    it('F-2407 AC-24 (ruling-1277-tilde): a ~ that is not the start of the install root stays as written', () => {
      deepStrictEqual(
        statusAndFacts(
          host,
          single('probe'),
          {...parametersFor(), installRoot: '/a/~/b'},
          ['server.installDir'],
        ),
        {
          status: 'Ok',
          'server.installDir':
            '/a/~/b/.server-data/bin/abc1230000000000000000000000000000000000',
        },
      );
    });
  });

  describe('install', () => {
    it('F-2403: the host downloads and unpacks the server; its launcher is in place', () => {
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(
        existsSync(path.join(installFolder(host), 'bin', 'launcher')),
        true,
      );
    });

    it('F-0419 AC-37: with installUmask 022, an install given umask 000 makes its folder 0755', () => {
      runScript(
        host,
        single('install'),
        {...parametersFor(), installUmask: '022'},
        {
          rewriteScript: text => `umask 000\n${text}`,
        },
      );
      deepStrictEqual(statSync(installFolder(host)).mode & 0o777, 0o755);
    });

    it('transport contracts 5.0: with installUmask inherit, the install keeps the umask it is given', () => {
      runScript(
        host,
        single('install'),
        {...parametersFor(), installUmask: 'inherit'},
        {
          rewriteScript: text => `umask 000\n${text}`,
        },
      );
      deepStrictEqual(statSync(installFolder(host)).mode & 0o777, 0o777);
    });

    it('F-2403: a successful install is Ok', () => {
      deepStrictEqual(statusOf(host, single('install'), parametersFor()), 'Ok');
    });

    it('F-2408.5.1: an installed server is reused, and nothing is downloaded again', () => {
      runScript(host, single('install'), parametersFor());
      writeFileSync(host.callsFile, '');
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(callsOf(host), []);
    });

    it('F-2403.BR-12: wget is used before curl', () => {
      useHost(['wget', 'curl']);
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(downloadersCalled(host), ['wget']);
    });

    it('F-2403.BR-12: curl is used when the host has no wget', () => {
      useHost(['curl']);
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(downloadersCalled(host), ['curl']);
    });

    it('F-6301 BR-4 (con3-wget-only): with wget only the downloader, curl is never called though the host has it, and a host with curl alone is NoDownloaderAvailable', () => {
      function wgetOnly(): ReturnType<typeof parametersFor> {
        const parameters = parametersFor();
        parameters.downloader.wgetOnly = true;
        return parameters;
      }
      useHost(['wget', 'curl']);
      runScript(host, single('install'), wgetOnly());
      const withBoth = downloadersCalled(host);
      useHost(['curl']);
      deepStrictEqual(
        [
          withBoth,
          statusOf(host, single('install'), wgetOnly()),
          downloadersCalled(host),
        ],
        [['wget'], 'NoDownloaderAvailable', []],
      );
    });

    it('F-6301 BR-4 (con3-download-error): a failed download carries the downloader’s error text, the last 500 characters of it, with no Location line and no query string, in server.downloadError', () => {
      useHost(['wget']);
      const text = `${'x'.repeat(700)}\n  Location: https://cdn.example/a.tgz?token=SECRET123\nwget: unable to resolve https://h.example/a.tgz?token=SECRET456 now`;
      const block = blockOf(host, single('install'), parametersFor(), {
        environment: {STUB_FETCH_ERROR: text},
      });
      const error =
        block === 'none' ? '' : (block.serverFacts.downloadError ?? '');
      deepStrictEqual(
        [
          error.length <= 500,
          error.includes('unable to resolve https://h.example/a.tgz now'),
          error.includes('SECRET'),
          error.includes('Location'),
        ],
        [true, true, false, false],
      );
    });

    it('F-2402: a host with neither downloader is NoDownloaderAvailable', () => {
      useHost([]);
      deepStrictEqual(
        statusOf(host, single('install'), parametersFor()),
        'NoDownloaderAvailable',
      );
    });

    it('F-2402 AC-26: a host with neither downloader is left with an empty data folder: no install folder and no lock', () => {
      useHost([]);
      runScript(host, single('install'), parametersFor());
      const dataFolder = path.dirname(path.dirname(installFolder(host)));
      deepStrictEqual(
        [
          existsSync(dataFolder),
          existsSync(dataFolder) ? readdirSync(dataFolder) : undefined,
        ],
        [true, []],
      );
    });

    it('F-2402: a host with neither downloader still reuses an installed server', () => {
      runScript(host, single('install'), parametersFor());
      rmSync(path.join(host.tools, 'wget'));
      deepStrictEqual(statusOf(host, single('install'), parametersFor()), 'Ok');
    });

    it('F-2402: a host with neither downloader unpacks an archive the client copied', () => {
      useHost([]);
      deepStrictEqual(
        statusOf(host, single('install'), copiedParameters(false)),
        'Ok',
      );
    });

    const DOWNLOAD_ERRORS: Array<[string, Stub, string, string | undefined]> = [
      ['GNU wget', 'wget', '  HTTP/1.0 404 File not found', '404'],
      [
        'GNU wget after a redirect',
        'wget',
        '  HTTP/1.1 302 Found\n  HTTP/1.1 404 Not Found',
        '404',
      ],
      [
        'BusyBox wget',
        'wget',
        'wget: server returned error: HTTP/1.0 404 File not found',
        '404',
      ],
      [
        'curl',
        'curl',
        'curl: (22) The requested URL returned error: 404',
        '404',
      ],
      [
        'GNU wget on a 503',
        'wget',
        '  HTTP/1.1 503 Service Unavailable',
        undefined,
      ],
      [
        'GNU wget on a 404 after a redirect that ended in a 503',
        'wget',
        '  HTTP/1.1 404 Not Found\n  HTTP/1.1 503 Service Unavailable',
        undefined,
      ],
      [
        'curl on a 503',
        'curl',
        'curl: (22) The requested URL returned error: 503',
        undefined,
      ],
      [
        'curl on a refused connection',
        'curl',
        'curl: (7) Failed to connect',
        undefined,
      ],
    ];
    for (const [name, stub, text, status] of DOWNLOAD_ERRORS) {
      it(`#670 R3: ${name} gives the download status ${status ?? 'nothing'}`, () => {
        useHost([stub]);
        deepStrictEqual(
          statusAndFacts(
            host,
            single('install'),
            parametersFor(),
            ['server.downloadStatus'],
            {environment: {STUB_FETCH_ERROR: text}},
          ),
          {status: 'ServerDownloadFailed', 'server.downloadStatus': status},
        );
      });
    }

    it('R-26: the headers a failed fetch printed, a redirect location with a query included, are in no fact', () => {
      useHost(['wget']);
      const block = blockOf(host, single('install'), parametersFor(), {
        environment: {
          STUB_FETCH_ERROR:
            '  HTTP/1.1 302 Found\n  Location: https://cdn.example/a.tgz?token=SECRET123\n  HTTP/1.1 404 Not Found',
        },
      });
      deepStrictEqual(
        block === 'none'
          ? block
          : JSON.stringify([
              block.hostFacts,
              block.serverFacts,
              block.cliFacts,
            ]).includes('SECRET123'),
        false,
      );
    });

    it("#4012: the install step's own fetch reports no download progress", () => {
      const lines = runScript(host, single('install'), parametersFor(), {
        environment: {
          STUB_CONTENT_LENGTH: String(statSync(host.archive).size),
          STUB_FETCH_STEPS: '4',
        },
      });
      deepStrictEqual(
        [
          downloadPercents(lines),
          unpackPercents(lines).length > 0,
          leftoverResponses(host),
        ],
        [[], true, []],
      );
    });

    it('#4012: while the fetch runs, its response file is in TMPDIR and not in the install folder', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const environment = {TMPDIR: tmpFolder, STUB_OBSERVE_RESPONSE: 'yes'};
      deepStrictEqual(
        [
          statusOf(host, single('install'), parametersFor(), {environment}),
          responseWatchCalls(host),
          readdirSync(tmpFolder),
          leftoverResponses(host),
        ],
        ['Ok', ['install-folder-responses=0', 'tmp-responses=1'], [], []],
      );
    });

    it('#4012: while the fetch runs, its response file is a mode-0600 regular file under a fresh six-character name in TMPDIR, and it is gone afterwards', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      runScript(host, single('install'), parametersFor(), {
        environment: {TMPDIR: tmpFolder, STUB_OBSERVE_RESPONSE: 'yes'},
      });
      const names = tmpResponseNames(host);
      deepStrictEqual(
        [
          names.length,
          names.length === 1 &&
            /^remote-oss-fetch-response\.[A-Za-z0-9]{6}$/.test(names[0] ?? ''),
          readdirSync(tmpFolder),
          leftoverResponses(host),
        ],
        [1, true, [], []],
      );
    });

    it('#4012: when TMPDIR is unusable, the response file falls back beside the archive and the 404 fact still comes', () => {
      useHost(['wget']);
      deepStrictEqual(
        [
          fetch404Facts(
            host,
            path.join(path.dirname(host.callsFile), 'no-such-folder'),
          ),
          installFolderResponseCalls(host),
        ],
        [
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          ['install-folder-responses=1'],
        ],
      );
    });

    it('#4012: with mktemp absent from the path, the response goes beside the archive and the 404 fact still comes', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      unlinkSync(path.join(host.tools, 'mktemp'));
      deepStrictEqual(
        [
          fetch404Facts(host, tmpFolder),
          installFolderResponseCalls(host),
          readdirSync(tmpFolder),
        ],
        [
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          ['install-folder-responses=1'],
          [],
        ],
      );
    });

    it('#4012: a symlink at the old response name is left alone, the response goes to a fresh file in TMPDIR and the 404 fact still comes', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const victim = path.join(path.dirname(host.callsFile), 'victim');
      writeFileSync(victim, 'victim content');
      const planted = path.join(tmpFolder, 'remote-oss-fetch-response');
      symlinkSync(victim, planted);
      deepStrictEqual(
        [
          fetch404Facts(host, tmpFolder),
          readFileSync(victim, 'utf8'),
          readlinkSync(planted),
          responseWatchCalls(host),
          leftoverResponses(host),
        ],
        [
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          'victim content',
          victim,
          ['install-folder-responses=0', 'tmp-responses=1'],
          [],
        ],
      );
    });

    it('#4012: a foreign file at the old response name is left alone, the response goes to a fresh file in TMPDIR and the 404 fact still comes', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const planted = path.join(tmpFolder, 'remote-oss-fetch-response');
      writeFileSync(planted, 'planted by another user');
      deepStrictEqual(
        [
          fetch404Facts(host, tmpFolder),
          readFileSync(planted, 'utf8'),
          existsSync(planted),
          responseWatchCalls(host),
          leftoverResponses(host),
        ],
        [
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          'planted by another user',
          true,
          ['install-folder-responses=0', 'tmp-responses=1'],
          [],
        ],
      );
    });

    it('#4012: a FIFO at the old response name is left alone, the fetch does not block on it and the 404 fact still comes', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const planted = path.join(tmpFolder, 'remote-oss-fetch-response');
      const fifoStatus = spawnSync('mkfifo', [planted]).status;
      deepStrictEqual(
        [
          fifoStatus,
          fetch404Facts(host, tmpFolder, 30000),
          isFifo(planted),
          responseWatchCalls(host),
          leftoverResponses(host),
        ],
        [
          0,
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          true,
          ['install-folder-responses=0', 'tmp-responses=1'],
          [],
        ],
      );
    });

    it("#4012: a reader waiting on a FIFO at the old response name receives none of the fetch's headers", () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const planted = path.join(tmpFolder, 'remote-oss-fetch-response');
      const captured = path.join(path.dirname(host.callsFile), 'fifo-capture');
      writeFileSync(captured, '');
      const fifoStatus = spawnSync('mkfifo', [planted]).status;
      const reader = spawn(
        'sh',
        [
          '-c',
          'while :; do cat "$1" >>"$2" 2>/dev/null || sleep 1; done',
          'sh',
          planted,
          captured,
        ],
        {detached: true, stdio: 'ignore'},
      );
      try {
        deepStrictEqual(
          [
            fifoStatus,
            fetch404Facts(host, tmpFolder, 30000),
            readFileSync(captured, 'utf8'),
            isFifo(planted),
            responseWatchCalls(host),
          ],
          [
            0,
            {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
            '',
            true,
            ['install-folder-responses=0', 'tmp-responses=1'],
          ],
        );
      } finally {
        if (reader.pid !== undefined) {
          process.kill(-reader.pid, 'SIGKILL');
        }
      }
    });

    it("#4012: a stand-in mktemp handing out a planted FIFO's name is refused by the guard, the response goes beside the archive, the FIFO stays unopened and the 404 fact still comes", () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const planted = path.join(tmpFolder, 'planted-fifo');
      const fifoStatus = spawnSync('mkfifo', [planted]).status;
      stubMktemp(host, planted);
      deepStrictEqual(
        [
          fifoStatus,
          fetch404Facts(host, tmpFolder, 30000),
          isFifo(planted),
          readdirSync(tmpFolder),
          installFolderResponseCalls(host),
          leftoverResponses(host),
        ],
        [
          0,
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          true,
          ['planted-fifo'],
          ['install-folder-responses=1'],
          [],
        ],
      );
    });

    it('#4012: a stand-in mktemp handing out a symlink to /dev/null is refused by the guard, the response goes beside the archive, the device is untouched and the 404 fact still comes', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const planted = path.join(tmpFolder, 'planted-link');
      symlinkSync('/dev/null', planted);
      const deviceBefore = statSync('/dev/null');
      stubMktemp(host, planted);
      deepStrictEqual(
        [
          fetch404Facts(host, tmpFolder),
          installFolderResponseCalls(host),
          existsSync(planted),
          existsSync(planted) ? readlinkSync(planted) : '<gone>',
          statSync('/dev/null').isCharacterDevice(),
          statSync('/dev/null').rdev,
          leftoverResponses(host),
        ],
        [
          {status: 'ServerDownloadFailed', 'server.downloadStatus': '404'},
          ['install-folder-responses=1'],
          true,
          '/dev/null',
          true,
          deviceBefore.rdev,
          [],
        ],
      );
    });

    it('#4012: two fetches in a row make their response files under different fresh names, and neither is left behind', () => {
      useHost(['wget']);
      const tmpFolder = fetchTmpFolder(host);
      const environment = {TMPDIR: tmpFolder, STUB_OBSERVE_RESPONSE: 'yes'};
      runScript(host, single('install'), parametersFor(), {
        environment: {...environment, STUB_FETCH_FAILS: 'yes'},
      });
      runScript(host, single('install'), parametersFor(), {environment});
      const names = tmpResponseNames(host);
      deepStrictEqual(
        [
          names.length,
          names.every(name =>
            /^remote-oss-fetch-response\.[A-Za-z0-9]{6}$/.test(name),
          ),
          names[0] !== names[1],
          readdirSync(tmpFolder),
          leftoverResponses(host),
        ],
        [2, true, true, [], []],
      );
    });

    it('F-2403.BR-7: a failed download is ServerDownloadFailed', () => {
      deepStrictEqual(
        statusOf(host, single('install'), parametersFor(), {
          environment: {STUB_FETCH_FAILS: 'yes'},
        }),
        'ServerDownloadFailed',
      );
    });

    it('F-2403.BR-7: a complete body that is not an archive is UnpackFailed', () => {
      writeFileSync(
        path.join(path.dirname(host.callsFile), 'junk.txt'),
        'not an archive',
      );
      deepStrictEqual(
        statusOf(host, single('install'), parametersFor(), {
          environment: {
            STUB_ARCHIVE: path.join(path.dirname(host.callsFile), 'junk.txt'),
          },
        }),
        'UnpackFailed',
      );
    });

    for (const [missing, absent] of [
      ['tar', ['tar']],
      ['gzip', ['gzip']],
      ['tar', ['tar', 'gzip']],
    ] as const) {
      it(`F-2402 7.E3: an install on a host without ${absent.join(' and ')} leaves CommandMissing and names ${missing}`, () => {
        for (const tool of absent) {
          unlinkSync(path.join(host.tools, tool));
        }
        const block = blockOf(host, single('install'), parametersFor());
        deepStrictEqual(
          block === 'none' ? block : [block.status, block.installFacts.missing],
          ['CommandMissing', missing],
        );
      });
    }

    it('F-2402 7.E3: a zip archive is not checked for tar or gzip', () => {
      unlinkSync(path.join(host.tools, 'tar'));
      unlinkSync(path.join(host.tools, 'gzip'));
      const block = blockOf(host, single('install'), {
        ...parametersFor(),
        archiveFormat: 'zip',
      });
      deepStrictEqual(
        block === 'none' ? block : [block.status, block.installFacts.missing],
        ['UnpackFailed', undefined],
      );
    });

    it('F-2403.BR-8: GNU wget skips its configuration files by default', () => {
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(callsOf(host)[0]?.startsWith('wget --no-config'), true);
    });

    it('F-2403.BR-8: GNU wget reads its configuration files when asked', () => {
      const parameters = parametersFor();
      parameters.downloader.useConfigurationFiles = true;
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host)[0]?.startsWith('wget -q'), true);
    });

    it('F-2403.BR-8: BusyBox wget is called without a configuration option', () => {
      runScript(host, single('install'), parametersFor(), {
        environment: {STUB_WGET_HELP: 'BusyBox v1.36'},
      });
      deepStrictEqual(callsOf(host)[0]?.startsWith('wget -q'), true);
    });

    it('F-2403.BR-8: curl skips its configuration files with -q first', () => {
      useHost(['curl']);
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(callsOf(host)[0]?.startsWith('curl -q -fsSL'), true);
    });

    it('F-2403.BR-8: curl reads its configuration files when asked', () => {
      useHost(['curl']);
      const parameters = parametersFor();
      parameters.downloader.useConfigurationFiles = true;
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host)[0]?.startsWith('curl -fsSL'), true);
    });

    it('F-2404.BR-5: the proxy setting is exported to the downloader', () => {
      const parameters = parametersFor();
      parameters.proxy = {http: 'http://proxy.invalid:3128/', https: ''};
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host)[1], 'proxy=http://proxy.invalid:3128/');
    });

    it("F-2404.BR-10: the host's own proxy variable wins over the setting", () => {
      const parameters = parametersFor();
      parameters.proxy = {http: 'http://setting.invalid:1/', https: ''};
      runScript(host, single('install'), parameters, {
        environment: {http_proxy: 'http://host.invalid:2/'},
      });
      deepStrictEqual(callsOf(host)[1], 'proxy=http://host.invalid:2/');
    });

    it('F-2408.BR-4: a link lock held by another window is LockBusy', () => {
      holdLinkLock(host);
      deepStrictEqual(
        statusOf(host, single('install'), parametersFor()),
        'LockBusy',
      );
    });

    it("F-2408.BR-4: a busy lock leaves the other window's lock files alone", () => {
      const lock = holdLinkLock(host);
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(existsSync(`${lock}.target`), true);
    });

    it('#701: a lock released between ln and the holder check is taken on the second try', () => {
      stubLink(host, 'real');
      deepStrictEqual(statusOf(host, single('install'), parametersFor()), 'Ok');
    });

    it('#701: a lock taken by another window during the second try is LockBusy', () => {
      stubLink(host, 'taken');
      deepStrictEqual(
        statusOf(host, single('install'), parametersFor()),
        'LockBusy',
      );
    });

    it('#701: a second ln refused without a holder reports the second error', () => {
      stubLink(host, 'refused');
      deepStrictEqual(
        serverFactsOf(host, single('install'), parametersFor())
          .writeFailedError,
        'ln: Operation not permitted',
      );
    });

    it('F-2408.6.3: the link lock is removed when the install ends', () => {
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(
        existsSync(
          path.join(
            installFolder(host),
            'boot-lock.user.abc1230000000000000000000000000000000000.target',
          ),
        ),
        false,
      );
    });

    it('F-2408.BR-3: a busy flock is LockBusy', () => {
      useHost(['wget', 'flock']);
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      deepStrictEqual(
        statusOf(host, single('install'), parameters, {
          environment: {STUB_FLOCK_BUSY: 'yes'},
        }),
        'LockBusy',
      );
    });

    it('#668 R4: a busy flock reports the lock file', () => {
      useHost(['wget', 'flock']);
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      deepStrictEqual(
        serverFactsOf(host, single('install'), parameters, {
          environment: {STUB_FLOCK_BUSY: 'yes'},
        }).lockPath,
        path.join(
          installFolder(host),
          'boot-lock.user.abc1230000000000000000000000000000000000',
        ),
      );
    });

    it('F-2408.BR-3: a free flock lets the install through', () => {
      useHost(['wget', 'flock']);
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      deepStrictEqual(statusOf(host, single('install'), parameters), 'Ok');
    });

    it('F-2408.7.E3: a host without flock falls back to the link lock', () => {
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      deepStrictEqual(statusOf(host, single('install'), parameters), 'Ok');
    });

    it('F-2408.BR-2: the lock file can be placed in the temporary folder', () => {
      const parameters = parametersFor();
      const lock = lockInTemporaryFolder(host, parameters);
      runScript(host, single('install'), parameters);
      const targetLeft = existsSync(`${lock}.target`);
      rmSync(lock, {force: true});
      deepStrictEqual(targetLeft, false);
    });

    it('V4: an archive already on the host is used without a download', () => {
      const parameters = parametersFor();
      parameters.archivePath = host.environment.STUB_ARCHIVE ?? '';
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host), []);
    });

    it('V4: an archive already on the host is kept', () => {
      const parameters = parametersFor();
      parameters.archivePath = host.environment.STUB_ARCHIVE ?? '';
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), true);
    });

    /** An archive whose entries start with `./`, as the VSCodium server archives are packed: no folder around them. */
    function rootedArchive(): string {
      const source = path.join(host.home, 'rooted-source');
      mkdirSync(path.join(source, 'bin'), {recursive: true});
      mkdirSync(path.join(source, 'extensions', 'one'), {recursive: true});
      mkdirSync(path.join(source, 'out'));
      writeFileSync(path.join(source, 'bin', 'launcher'), '#!/bin/sh\n');
      chmodSync(path.join(source, 'bin', 'launcher'), 0o755);
      writeFileSync(path.join(source, 'extensions', 'one', 'index.js'), '');
      writeFileSync(path.join(source, 'out', 'main.js'), '');
      writeFileSync(path.join(source, 'product.json'), '{}\n');
      const archive = path.join(host.home, 'rooted.tar.gz');
      spawnSync('tar', ['-czf', archive, '-C', source, '.']);
      return archive;
    }

    it('F-2407: an archive with its entries at the root is unpacked as it is, not flattened', () => {
      const parameters = parametersFor();
      parameters.archivePath = rootedArchive();
      runScript(host, single('install'), parameters);
      deepStrictEqual(
        [
          'bin/launcher',
          'extensions/one/index.js',
          'out/main.js',
          'product.json',
        ].map(file => existsSync(path.join(installFolder(host), file))),
        [true, true, true, true],
      );
    });

    /** An archive of the given entries, each a file named by its path, packed from the folder they are made in. */
    function archiveOf(
      files: readonly string[],
      links: Readonly<Record<string, string>> = {},
    ): string {
      const source = path.join(host.home, 'custom-source');
      rmSync(source, {recursive: true, force: true});
      mkdirSync(source, {recursive: true});
      for (const file of files) {
        mkdirSync(path.dirname(path.join(source, file)), {recursive: true});
        writeFileSync(path.join(source, file), '');
      }
      for (const [name, target] of Object.entries(links)) {
        symlinkSync(target, path.join(source, name));
      }
      const archive = path.join(host.home, 'custom.tar.gz');
      spawnSync('tar', ['-czf', archive, '-C', source, '.']);
      return archive;
    }

    function installedPaths(): string[] {
      return readdirSync(installFolder(host)).filter(
        name => !name.startsWith('boot-lock'),
      );
    }

    it('F-2407: one top folder and a file beside it are not a wrapper, so the entries keep their paths', () => {
      const parameters = parametersFor();
      parameters.archivePath = archiveOf(['top/inside', 'beside']);
      runScript(host, single('install'), parameters);
      deepStrictEqual(installedPaths().sort(), ['beside', 'top']);
    });

    it('F-2407: one top folder that holds everything is a wrapper, and is stripped', () => {
      const parameters = parametersFor();
      parameters.archivePath = archiveOf(['top/inside', 'top/deeper/file']);
      runScript(host, single('install'), parameters);
      deepStrictEqual(installedPaths().sort(), ['deeper', 'inside']);
    });

    it('F-2407: a link to a folder as the only entry is not a wrapper, and the folder it names is left alone', () => {
      const outside = path.join(host.home, 'outside');
      mkdirSync(outside);
      writeFileSync(path.join(outside, 'secret'), '');
      const parameters = parametersFor();
      parameters.archivePath = archiveOf([], {'only-link': outside});
      runScript(host, single('install'), parameters);
      deepStrictEqual(
        [installedPaths(), existsSync(path.join(outside, 'secret'))],
        [['only-link'], true],
      );
    });

    it('F-2407: an archive with its entries at the root has its launcher run as the install, so a second install finds it', () => {
      const parameters = parametersFor();
      parameters.archivePath = rootedArchive();
      runScript(host, single('install'), parameters);
      deepStrictEqual(
        statusAndFacts(host, single('probe'), parameters, ['server.installed']),
        {status: 'Ok', 'server.installed': 'yes'},
      );
    });

    it('V4: an archive already on the host is removed when the parameters say so', () => {
      const parameters = copiedParameters(true);
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), false);
    });

    /** The install folder of the fixture's commit, where a bootstrap archive goes. */
    function bootstrapFolder(): string {
      return path.join(
        host.home,
        '.server-data',
        'bin',
        'abc1230000000000000000000000000000000000',
      );
    }

    it('F-2406 BR-8 (ruling-2878-manual-bootstrap): a manual bootstrap moves the copy into the install folder under the lock and removes it and its marker once unpacked', () => {
      const parameters = {
        ...copiedParameters(true),
        archiveIntoInstall: true,
      };
      const status = statusOf(host, single('install'), parameters);
      deepStrictEqual(
        {
          status,
          copyLeft: existsSync(parameters.archivePath),
          archive: existsSync(
            path.join(bootstrapFolder(), 'vscode-server.tar.gz'),
          ),
          marker: existsSync(
            path.join(bootstrapFolder(), 'vscode-server.tar.gz.done'),
          ),
        },
        {status: 'Ok', copyLeft: false, archive: false, marker: false},
      );
    });

    it('F-2406 7.E3, AC-24 (ruling-2878-manual-bootstrap): a bootstrap archive that does not unpack stays in the install folder, its marker gone', () => {
      const parameters = {
        ...copiedParameters(true),
        archiveIntoInstall: true,
      };
      writeFileSync(parameters.archivePath, 'not a server archive.\n');
      const status = statusOf(host, single('install'), parameters);
      const archive = path.join(bootstrapFolder(), 'vscode-server.tar.gz');
      deepStrictEqual(
        {
          status,
          archive: existsSync(archive) ? readFileSync(archive, 'utf8') : '',
          marker: existsSync(`${archive}.done`),
        },
        {
          status: 'UnpackFailed',
          archive: 'not a server archive.\n',
          marker: false,
        },
      );
    });

    it('ruling-2878-manual-bootstrap: an archive the host reads in place is copied into the install folder, never moved', () => {
      const parameters = {
        ...copiedParameters(false),
        archiveIntoInstall: true,
      };
      const status = statusOf(host, single('install'), parameters);
      deepStrictEqual(
        {status, source: existsSync(parameters.archivePath)},
        {status: 'Ok', source: true},
      );
    });

    it('V4: a copied archive is removed when the unpack fails', () => {
      const parameters = copiedParameters(true);
      writeFileSync(parameters.archivePath, 'not an archive');
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), false);
    });

    it('F-2402 7.E3: a copied archive is removed when the host has no tar, and the block names the program', () => {
      unlinkSync(path.join(host.tools, 'tar'));
      const parameters = copiedParameters(true);
      const block = blockOf(host, single('install'), parameters);
      deepStrictEqual(
        [
          existsSync(parameters.archivePath),
          block === 'none' ? block : block.installFacts.missing,
        ],
        [false, 'tar'],
      );
    });

    it('V4: a copied archive is removed when the install folder cannot be created', () => {
      const parameters = copiedParameters(true);
      writeFileSync(path.join(host.home, '.server-data'), '');
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), false);
    });

    it('V4: a copied archive is removed when the server is already installed', () => {
      runScript(host, single('install'), parametersFor());
      const parameters = copiedParameters(true);
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), false);
    });

    it('V4: a copied archive stays while the host lock is busy, because the step is tried again', () => {
      holdLinkLock(host);
      const parameters = copiedParameters(true);
      runScript(host, single('install'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), true);
    });

    it('V4: the discard step removes a copied archive', () => {
      const parameters = copiedParameters(true);
      runScript(host, single('discard'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), false);
    });

    it('V4: the discard step keeps an archive the parameters do not mark', () => {
      const parameters = copiedParameters(false);
      runScript(host, single('discard'), parameters);
      deepStrictEqual(existsSync(parameters.archivePath), true);
    });

    it('V4: the discard step reports Ok', () => {
      deepStrictEqual(
        statusOf(host, single('discard'), copiedParameters(true)),
        'Ok',
      );
    });

    it('F-2508: the environment setup is sourced before a fresh install', () => {
      const setup = path.join(path.dirname(host.callsFile), 'setup.sh');
      writeFileSync(setup, `echo sourced >>${host.callsFile}\n`);
      const parameters = parametersFor();
      parameters.environmentSetup = setup;
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host)[0], 'sourced');
    });

    it('(con2-setup-once) the environment setup is not sourced when the archive is on the host and nothing is downloaded', () => {
      const setup = path.join(path.dirname(host.callsFile), 'setup.sh');
      writeFileSync(setup, `echo sourced >>${host.callsFile}\n`);
      const parameters = copiedParameters(true);
      parameters.environmentSetup = setup;
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host), []);
    });

    it('F-2508: the environment setup is not sourced when the server is reused', () => {
      runScript(host, single('install'), parametersFor());
      const setup = path.join(path.dirname(host.callsFile), 'setup.sh');
      writeFileSync(host.callsFile, '');
      writeFileSync(setup, `echo sourced >>${host.callsFile}\n`);
      const parameters = parametersFor();
      parameters.environmentSetup = setup;
      runScript(host, single('install'), parameters);
      deepStrictEqual(callsOf(host), []);
    });

    it('F-2704.7.E1: a downloader that reads standard input does not swallow the script', () => {
      deepStrictEqual(statusOf(host, single('install'), parametersFor()), 'Ok');
    });

    it('F-2407.Q1: a data folder name with a quote and a space installs', () => {
      const parameters = parametersFor();
      parameters.dataFolderName = "it's a folder";
      deepStrictEqual(statusOf(host, single('install'), parameters), 'Ok');
    });

    it('V1: the unpack starts at 0 and ends at 100', () => {
      const percents = unpackPercents(
        runScript(host, single('install'), parametersFor()),
      );
      deepStrictEqual([percents.at(0), percents.at(-1)], [0, 100]);
    });

    it('V1: the unpack percents never go down', () => {
      const percents = unpackPercents(
        runScript(host, single('install'), parametersFor()),
      );
      deepStrictEqual(
        percents,
        [...percents].sort((first, second) => first - second),
      );
    });

    it('V1: the unpack prints a percent at most once per 5 points', () => {
      const percents = unpackPercents(
        runScript(host, single('install'), parametersFor()),
      );
      deepStrictEqual(smallestStep(percents) >= 5, true);
    });

    it('V1: the progress lines come before the result block', () => {
      const lines = runScript(host, single('install'), parametersFor());
      const begin = lines.indexOf('remote-oss-server-result-begin');
      deepStrictEqual(
        lines
          .slice(begin)
          .some(line => line.startsWith('remote-oss-server-progress')),
        false,
      );
    });

    it('V1: a run that prints progress lines still has its result block', () => {
      deepStrictEqual(statusOf(host, single('install'), parametersFor()), 'Ok');
    });

    it('V1: the install reports its timings as whole milliseconds', () => {
      const block = blockOf(host, single('install'), parametersFor());
      deepStrictEqual(block === 'none' ? [] : Object.keys(block.timings), [
        'download',
        'install',
      ]);
    });
  });

  describe('the Alpine libstdc++ probe (F-6302 AC-5, card #5223)', () => {
    const LIBRARY = 'usr/lib/libstdc++.so.6';

    /** The script with the loader and library folders pointed into a root that holds `files`. */
    function rootedWith(files: readonly string[]): (script: string) => string {
      const root = path.join(host.home, 'alpine-root');
      for (const file of files) {
        mkdirSync(path.join(root, path.dirname(file)), {recursive: true});
        writeFileSync(path.join(root, file), '');
      }
      return script =>
        script
          .replaceAll('/usr/lib/ld-musl-', `${root}/usr/lib/ld-musl-`)
          .replaceAll(' /lib/ld-musl-', ` ${root}/lib/ld-musl-`)
          .replaceAll('/usr/lib/libstdc++', `${root}/usr/lib/libstdc++`)
          .replaceAll(' /lib/libstdc++', ` ${root}/lib/libstdc++`);
    }

    function probed(
      files: readonly string[],
      probe: boolean,
    ): {status: string; text: string | undefined; installed: boolean} {
      rmSync(installFolder(host), {recursive: true, force: true});
      const parameters = {...parametersFor(), alpineProbe: probe};
      const block = blockOf(host, single('install'), parameters, {
        rewriteScript: rootedWith(files),
      });
      return {
        status: block === 'none' ? 'none' : block.status,
        text:
          block === 'none' ? undefined : block.serverFacts['prerequisites.1'],
        installed: existsSync(
          path.join(installFolder(host), 'bin', 'launcher'),
        ),
      };
    }

    it('con3-alpine-install: on a musl host without libstdc++ the install stops before the unpack with LinuxPrereqs and the command that installs it', () => {
      const result = probed(['lib/ld-musl-x86_64.so.1'], true);
      deepStrictEqual(
        [
          result.status,
          result.text?.includes('apk add libstdc++'),
          result.installed,
        ],
        ['LinuxPrereqs', true, false],
      );
    });

    it('con3-alpine-install: with libstdc++ in /usr/lib or in /lib, with a glibc host, or with the probe off, the install goes on', () => {
      deepStrictEqual(
        [
          probed(['lib/ld-musl-x86_64.so.1', LIBRARY], true).status,
          probed(['usr/lib/ld-musl-x86_64.so.1', 'lib/libstdc++.so.6'], true)
            .status,
          probed([], true).status,
          probed(['lib/ld-musl-x86_64.so.1'], false).status,
        ],
        ['Ok', 'Ok', 'Ok', 'Ok'],
      );
    });

    it('con3-alpine-stepwise: the stepwise unpack stops the same way, leaving no archive and no unpacked tree, with requirementsCheck none making no difference', () => {
      runScript(
        host,
        {installMode: 'stepwise', step: 'prepare'},
        parametersFor(),
      );
      const block = blockOf(
        host,
        {installMode: 'stepwise', step: 'unpack'},
        {...parametersFor(), alpineProbe: true},
        {
          input: readFileSync(host.environment.STUB_ARCHIVE ?? ''),
          rewriteScript: rootedWith(['lib/ld-musl-x86_64.so.1']),
        },
      );
      const staging = path.join(
        host.home,
        '.server-data',
        'bin',
        'abc1230000000000000000000000000000000000-1700000000000',
      );
      deepStrictEqual(
        [
          block === 'none' ? block : block.status,
          existsSync(`${staging}.archive`),
          existsSync(path.join(staging, 'bin', 'launcher')),
        ],
        ['LinuxPrereqs', false, false],
      );
    });
  });

  describe('stepwise install', () => {
    function stepwise(
      step: 'prepare' | 'unpack' | 'activate',
    ): BootstrapRequest {
      return {installMode: 'stepwise', step};
    }

    it('F-6304.6.1: prepare creates the staging folder named by commit and epoch', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      deepStrictEqual(
        existsSync(
          path.join(
            host.home,
            '.server-data',
            'bin',
            'abc1230000000000000000000000000000000000-1700000000000',
          ),
        ),
        true,
      );
    });

    it('F-6304.6.1: unpack reads the archive from standard input and strips its top folder', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      runScript(host, stepwise('unpack'), parametersFor(), {
        input: readFileSync(host.environment.STUB_ARCHIVE ?? ''),
      });
      deepStrictEqual(
        existsSync(
          path.join(
            host.home,
            '.server-data',
            'bin',
            'abc1230000000000000000000000000000000000-1700000000000',
            'bin',
            'launcher',
          ),
        ),
        true,
      );
    });

    it('F-6304.6.1: an input that is not an archive is UnpackFailed', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      deepStrictEqual(
        statusOf(host, stepwise('unpack'), parametersFor(), {
          input: Buffer.from('not an archive'),
        }),
        'UnpackFailed',
      );
    });

    it('F-2402 7.E3: the unpack step on a host without gzip leaves CommandMissing and names gzip', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      unlinkSync(path.join(host.tools, 'gzip'));
      const block = blockOf(host, stepwise('unpack'), parametersFor(), {
        input: Buffer.from('an archive'),
      });
      deepStrictEqual(
        block === 'none' ? block : [block.status, block.installFacts.missing],
        ['CommandMissing', 'gzip'],
      );
    });

    it('F-6304.6.1: activate renames the staging folder to the commit', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      runScript(host, stepwise('unpack'), parametersFor(), {
        input: readFileSync(host.environment.STUB_ARCHIVE ?? ''),
      });
      runScript(host, stepwise('activate'), parametersFor());
      deepStrictEqual(
        existsSync(path.join(installFolder(host), 'bin', 'launcher')),
        true,
      );
    });

    it('F-6304.6.1: activate with a server already installed drops the staging folder', () => {
      runScript(host, single('install'), parametersFor());
      runScript(host, stepwise('prepare'), parametersFor());
      runScript(host, stepwise('activate'), parametersFor());
      deepStrictEqual(
        existsSync(
          path.join(
            host.home,
            '.server-data',
            'bin',
            'abc1230000000000000000000000000000000000-1700000000000',
          ),
        ),
        false,
      );
    });

    it('F-6304.6.1: activate without an unpacked server is UnpackFailed', () => {
      runScript(host, stepwise('prepare'), parametersFor());
      deepStrictEqual(
        statusOf(host, stepwise('activate'), parametersFor()),
        'UnpackFailed',
      );
    });
  });
});
