import {
  deepStrictEqual,
  ok,
  partialDeepStrictEqual,
  rejects,
  strictEqual,
} from 'node:assert';
import {execFile, execFileSync, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash, X509Certificate} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {connect, createSecureContext} from 'node:tls';
import {FIXTURE_LICENCE_LINES} from './acceptance-cli-editor.ts';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  bridgeGateway,
  brokenCliArchiveOf,
  CLI_MODE_PATH,
  BROKEN_INDEX_TEXT,
  clientReachOf,
  CLI_ARCHIVES,
  cliArchiveName,
  cliArchiveOf,
  DOWNLOAD_HOST_NAMES,
  type DownloadHost,
  downloadHostArguments,
  downloadVariables,
  ENGINE_SYSTEM_FORMAT,
  forwardSlashes,
  EARLIER_SERVER_ARCHIVE,
  DROP_HUNG_PATH,
  clientCacheFolderOf,
  makeCertificate,
  type PinnedCliArchive,
  removeStaleClientArchives,
  requestedPlatform,
  SERVER_ARCHIVE,
  servedPlatforms,
  serverArchiveName,
  serverArchiveOf,
  startDownloadHost,
  startPinnedHost,
  standInCliArchiveOf,
  startRunDownloads,
  DOWNLOADS_LOOPBACK_LINE,
  downloadsNamePinCommand,
  undoneOnFailure,
  updateServicePinCommand,
} from './acceptance-downloads.ts';
import {
  STAND_IN_CLI_NAME,
  STAND_IN_CLI_SCRIPT,
} from './acceptance-cli-editor.ts';
import {type CommandResult, runCommand} from './command-runner.ts';
import {describeHostScriptRuns, KEEPS_MODES} from './platform-scope.ts';

/** What a request got: the status, the declared length, the body received, and whether the connection broke. */
interface Received {
  status: number;
  length: number;
  body: Buffer;
  broken: boolean;
  /** The response's `Access-Control-Allow-Origin` header, or undefined when it has none. */
  allowOrigin: string | undefined;
}

/** Whether `text` parses as JSON. */
function parses(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The body of a plain HTTP GET of `pathName` at `address` and `port`. */
function getFrom(
  address: string,
  port: number,
  pathName: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {host: address, port, path: pathName},
      response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve(Buffer.concat(chunks));
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/** Asks for `pathName` (by GET unless `method` says otherwise) over HTTP or HTTPS, trusting no certificate check. */
function get(
  scheme: 'http' | 'https',
  port: number,
  pathName: string,
  agent = 'unit-row',
  method = 'GET',
): Promise<Received> {
  return new Promise((resolve, reject) => {
    const send = scheme === 'http' ? httpRequest : httpsRequest;
    const outgoing = send(
      {
        host: '127.0.0.1',
        port,
        path: pathName,
        method,
        rejectUnauthorized: false,
        headers: {'user-agent': agent},
      },
      response => {
        const chunks: Buffer[] = [];
        let broken = false;
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('aborted', () => {
          broken = true;
        });
        response.on('error', () => {
          broken = true;
        });
        response.on('close', () => {
          resolve({
            status: response.statusCode ?? 0,
            length: Number(response.headers['content-length'] ?? -1),
            body: Buffer.concat(chunks),
            broken,
            allowOrigin: response.headers['access-control-allow-origin'],
          });
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

/** The folders the download host serves its stand-ins from, all under `folder`. */
function servedFoldersOf(folder: string) {
  return {
    templatesFolder: path.join(folder, 'templates'),
    controlFolder: path.join(folder, 'control'),
    featuresFolder: path.join(folder, 'features'),
    githubFolder: path.join(folder, 'github'),
    gitFolder: path.join(folder, 'git'),
  };
}

describe('the download host', function () {
  this.timeout(30000);
  let folder = '';
  let archive: Buffer;
  let glibcArchive: Buffer;
  let logFile = '';
  let tlsLogFile = '';
  let host: DownloadHost;

  before(async () => {
    folder = mkdtempSync(path.join(tmpdir(), 'downloads-unit-'));
    archive = Buffer.alloc(2 * 1024 * 1024 + 7, 'a');
    glibcArchive = Buffer.alloc(2 * 1024 * 1024 + 11, 'g');
    writeFileSync(path.join(folder, 'archive.tar.gz'), archive);
    writeFileSync(path.join(folder, 'glibc.tar.gz'), glibcArchive);
    writeFileSync(path.join(folder, 'earlier-glibc.tar.gz'), 'earlier glibc');
    writeFileSync(path.join(folder, 'cli-glibc.tar.gz'), 'cli glibc');
    writeFileSync(path.join(folder, 'cli-broken.tar.gz'), 'cli broken');
    logFile = path.join(folder, 'requests.log');
    tlsLogFile = path.join(folder, 'tls.log');
    writeFileSync(logFile, '');
    writeFileSync(tlsLogFile, '');
    const certificate = makeCertificate(folder);
    host = await startDownloadHost({
      addresses: ['127.0.0.1'],
      archiveFiles: {
        'alpine-x64': path.join(folder, 'archive.tar.gz'),
        'linux-x64': path.join(folder, 'glibc.tar.gz'),
      },
      earlierArchiveFiles: {
        'linux-x64': path.join(folder, 'earlier-glibc.tar.gz'),
      },
      cliArchiveFiles: {
        'linux-x64': path.join(folder, 'cli-glibc.tar.gz'),
      },
      brokenCliArchiveFile: path.join(folder, 'cli-broken.tar.gz'),
      defaultPlatform: 'alpine-x64',
      ...certificate,
      logFile,
      tlsLogFile,
      ...servedFoldersOf(folder),
      servedFolder: path.join(folder, 'served'),
    });
  });

  after(async () => {
    await host.stop();
    rmSync(folder, {recursive: true, force: true});
  });

  /** Connects to the HTTPS port asking for `servername`, trusting no certificate check unless `trusting` is false, and ends the connection. */
  function handshake(servername: string, trusting: boolean): Promise<void> {
    return new Promise(resolve => {
      const socket = connect(
        {
          host: '127.0.0.1',
          port: host.httpsPort,
          servername,
          rejectUnauthorized: !trusting,
        },
        () => {
          socket.end();
        },
      );
      socket.on('error', () => undefined);
      socket.on('close', () => {
        resolve();
      });
    });
  }

  it('tooling-51: a TLS handshake asking for github.com is logged with that name, and the request log is unchanged', async () => {
    const before = [
      readFileSync(tlsLogFile, 'utf8').split('\n').filter(Boolean).length,
      readFileSync(logFile, 'utf8'),
    ];
    await handshake('github.com', true);
    const lines = readFileSync(tlsLogFile, 'utf8').split('\n').filter(Boolean);
    deepStrictEqual(
      [
        lines.length - Number(before[0]),
        lines.at(-1)?.endsWith(' github.com'),
        readFileSync(logFile, 'utf8'),
      ],
      [1, true, before[1]],
    );
  });

  it('tooling-51: a handshake that the client refuses is logged too, and no request is logged for it', async () => {
    const before = readFileSync(logFile, 'utf8');
    await handshake('update.code.visualstudio.com', false);
    deepStrictEqual(
      [
        readFileSync(tlsLogFile, 'utf8').includes(
          ' update.code.visualstudio.com\n',
        ),
        readFileSync(logFile, 'utf8'),
      ],
      [true, before],
    );
  });

  it('tooling-27: ok gives the archive with its length', async () => {
    const received = await get('http', host.httpPort, '/ok/linux-x64/abc');
    deepStrictEqual(
      [received.status, received.length, received.body.equals(glibcArchive)],
      [200, glibcArchive.length, true],
    );
  });

  it("tooling-68: each platform's request gets its own archive, by the template's or the update service's name", async () => {
    const answers = await Promise.all(
      [
        '/ok/alpine-x64/abc',
        '/ok/linux-x64/abc',
        '/ok/commit:abc/server-linux-alpine/stable',
        '/ok/commit:abc/server-linux-x64/stable',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        return received.body.equals(archive)
          ? 'alpine'
          : received.body.equals(glibcArchive) && 'glibc';
      }),
    );
    deepStrictEqual(answers, ['alpine', 'glibc', 'alpine', 'glibc']);
  });

  it('tooling-108: under /earlier/, the earlier release’s archive of the platform the path names is served whole, and a platform it has none of, or none named, gives 404', async () => {
    const answers = await Promise.all(
      [
        '/earlier/linux-x64/vscodium-reh-linux-x64-1.140.06729-insider.tar.gz',
        '/earlier/alpine-x64/vscodium-reh-alpine-x64-1.140.06729-insider.tar.gz',
        '/earlier/vscodium-reh.tar.gz',
        '/earlier',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        return [received.status, received.body.toString().slice(0, 13)];
      }),
    );
    deepStrictEqual(answers, [
      [200, 'earlier glibc'],
      [404, ''],
      [404, ''],
      [404, ''],
    ]);
  });

  it('tooling-111: under /cli/, the CLI archive of the platform the path names is served whole, and a platform with none pinned, or none named, gives 404', async () => {
    const answers = await Promise.all(
      [
        '/cli/linux-x64/cli-linux-x64.tar.gz',
        '/cli/alpine-x64/cli-alpine-x64.tar.gz',
        '/cli/cli.tar.gz',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        return [received.status, received.body.toString()];
      }),
    );
    deepStrictEqual(answers, [
      [200, 'cli glibc'],
      [404, ''],
      [404, ''],
    ]);
  });

  it('F-3902 AC-21, AC-22: a request to the CLI mode path sets what /cli/ answers, an empty 404 for `missing` and the broken archive for `broken`, the run’s own for `run`; any other mode is a 404 that changes nothing', async () => {
    async function asked(): Promise<Array<number | string>> {
      const received = await get(
        'http',
        host.httpPort,
        '/cli/linux-x64/cli-linux-x64.tar.gz',
      );
      return [received.status, received.body.toString()];
    }
    async function setTo(mode: string): Promise<number> {
      return (await get('http', host.httpPort, `${CLI_MODE_PATH}${mode}`))
        .status;
    }
    try {
      const outcomes = [await asked()];
      for (const mode of ['missing', 'broken', 'sideways', 'run']) {
        outcomes.push([await setTo(mode), ...(await asked())]);
      }
      deepStrictEqual(outcomes, [
        [200, 'cli glibc'],
        [204, 404, ''],
        [204, 200, 'cli broken'],
        [404, 200, 'cli broken'],
        [204, 200, 'cli glibc'],
      ]);
    } finally {
      await setTo('run');
    }
  });

  it('F-3902 AC-22: the broken CLI archive is a gzipped tar of one file under the CLI’s name whose bytes are every byte value, in the run folder', () => {
    const {runFolder} = temporaryRun();
    try {
      const archive = brokenCliArchiveOf(runCommand, runFolder);
      const listed = runCommand('tar', ['-tzvf', archive]).stdout.trim();
      const content = runCommand('tar', ['-xzOf', archive, STAND_IN_CLI_NAME]);
      deepStrictEqual(
        [
          archive.startsWith(runFolder),
          listed.split('\n').length,
          listed.endsWith(` ${STAND_IN_CLI_NAME}`),
          content.status,
          Buffer.byteLength(content.stdout, 'latin1') >= 256,
        ],
        [true, 1, true, 0, true],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('tooling-68: a path that names no platform gets the Alpine archive, as before', async () => {
    const received = await get('http', host.httpPort, '/ok/size/check');
    strictEqual(received.body.equals(archive), true);
  });

  it('tooling-35: under /machine/, a platform of another architecture gets the run’s archive of its system, and a system the run has none of, or no platform, gives 404', async () => {
    const answers = await Promise.all(
      [
        '/machine/linux-arm64/abc',
        '/machine/linux-armhf/abc',
        '/machine/commit:abc/server-linux-arm64/stable',
        '/machine/alpine-arm64/abc',
        '/machine/darwin-x64/abc',
        '/machine/size/check',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        if (received.status !== 200) {
          return received.status;
        }
        return received.body.equals(archive)
          ? 'alpine'
          : received.body.equals(glibcArchive) && 'glibc';
      }),
    );
    deepStrictEqual(answers, ['glibc', 'glibc', 'glibc', 'alpine', 404, 404]);
  });

  it('card #4207 (serve): under /serve/<name>/, the run’s own archive of that name is served whole with its length, whatever platform follows, and a name with no file, or that is not a plain file name, gives 404', async () => {
    mkdirSync(path.join(folder, 'served'), {recursive: true});
    const own = Buffer.alloc(1234, 'o');
    writeFileSync(path.join(folder, 'served', 'own.tar.gz'), own);
    writeFileSync(path.join(folder, 'secret.txt'), 'secret');
    const answers = await Promise.all(
      [
        '/serve/own.tar.gz/linux-x64/abc',
        '/serve/own.tar.gz/alpine-x64/abc',
        '/serve/absent.tar.gz/linux-x64/abc',
        '/serve/..%2Fsecret.txt/linux-x64/abc',
        '/serve/.hidden/linux-x64/abc',
        '/serve/../linux-x64/abc',
        '/serve',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        return [received.status, received.length, received.body.equals(own)];
      }),
    );
    deepStrictEqual(answers, [
      [200, own.length, true],
      [200, own.length, true],
      [404, 0, false],
      [404, 0, false],
      [404, 0, false],
      [404, 0, false],
      [404, 0, false],
    ]);
  });

  it('tooling-68: a platform the run serves no archive for gives 404, from ok, cut and slow alike', async () => {
    const answers = await Promise.all(
      [
        '/ok/alpine-arm64/abc',
        '/ok/darwin-x64/abc',
        '/ok/commit:abc/server-win32-x64/stable',
        '/cut/linux-arm64/abc',
        '/slow/linux-arm64/abc',
      ].map(async pathName => {
        const received = await get('http', host.httpPort, pathName);
        return [received.status, received.body.length];
      }),
    );
    deepStrictEqual(
      answers,
      Array.from({length: 5}, () => [404, 0]),
    );
  });

  it('tooling-68: slow follows the platform asked', async () => {
    const received = await get('http', host.httpPort, '/slow/linux-x64/abc');
    strictEqual(received.body.equals(glibcArchive), true);
  });

  it('tooling-27: missing gives 404 and busy gives 503, both empty', async () => {
    const answers = await Promise.all(
      ['/missing/x', '/busy/x'].map(pathName =>
        get('http', host.httpPort, pathName),
      ),
    );
    deepStrictEqual(
      answers.map(each => [each.status, each.body.length]),
      [
        [404, 0],
        [503, 0],
      ],
    );
  });

  it('coverage-44: missing-cors gives an empty 404 with an Access-Control-Allow-Origin header, and missing gives none', async () => {
    const answers = await Promise.all(
      ['/missing-cors/x', '/missing/x'].map(pathName =>
        get('http', host.httpPort, pathName),
      ),
    );
    deepStrictEqual(
      answers.map(each => [each.status, each.body.length, each.allowOrigin]),
      [
        [404, 0, '*'],
        [404, 0, undefined],
      ],
    );
  });

  it('coverage-87: hostrefused gives the downloaders of a host an empty 404 and any other client the archive', async () => {
    const answers = await Promise.all(
      ['Wget', 'curl/8.0', 'node'].map(agent =>
        get('http', host.httpPort, '/hostrefused/linux-x64/abc', agent),
      ),
    );
    deepStrictEqual(
      answers.map(each => [each.status, each.body.length === 0]),
      [
        [404, true],
        [404, true],
        [200, false],
      ],
    );
  });

  it('coverage-87: hostjunk gives the downloaders of a host bytes that are not the archive and any other client the archive', async () => {
    const answers = await Promise.all(
      ['Wget', 'node'].map(agent =>
        get('http', host.httpPort, '/hostjunk/linux-x64/abc', agent),
      ),
    );
    deepStrictEqual(
      answers.map(each => [each.status, each.body.equals(glibcArchive)]),
      [
        [200, false],
        [200, true],
      ],
    );
  });

  it('#3902 AC-23: the licence page gives the run’s own placeholder terms as text, and says so', async () => {
    const received = await get('http', host.httpPort, '/licence/terms');
    deepStrictEqual(
      [received.status, received.body.toString('utf8')],
      [200, `${FIXTURE_LICENCE_LINES.join('\n')}\n`],
    );
  });

  it('tooling-27: junk gives 64 KiB that are not the archive', async () => {
    const received = await get('http', host.httpPort, '/junk/x');
    deepStrictEqual(
      [received.status, received.body.length, received.body.equals(archive)],
      [200, 64 * 1024, false],
    );
  });

  it('tooling-27: cut declares the archive and breaks after 1 MiB', async () => {
    const received = await get('http', host.httpPort, '/cut/x');
    deepStrictEqual(
      [received.length, received.body.length <= 1024 * 1024, received.broken],
      [archive.length, true, true],
    );
  });

  it('tooling-27: slow sends the whole archive', async () => {
    const received = await get('http', host.httpPort, '/slow/x');
    strictEqual(received.body.equals(archive), true);
  });

  it('tooling-92: a tarball of the run’s features folder is served whole, and any other name, a missing file and a path outside the folder give 404', async () => {
    mkdirSync(path.join(folder, 'features'), {recursive: true});
    const tarball = Buffer.from('not really a tarball');
    writeFileSync(path.join(folder, 'features', 'known.tgz'), tarball);
    writeFileSync(path.join(folder, 'features', 'known.txt'), 'x');
    const [known, missing, wrongType, outside] = await Promise.all([
      get('https', host.httpsPort, '/features/known.tgz'),
      get('https', host.httpsPort, '/features/absent.tgz'),
      get('https', host.httpsPort, '/features/known.txt'),
      get('https', host.httpsPort, '/features/..%2Frequests.log'),
    ]);
    deepStrictEqual(
      [
        known.status,
        known.body.equals(tarball),
        missing.status,
        wrongType.status,
        outside.status,
      ],
      [200, true, 404, 404, 404],
    );
  });

  it('#1975: the GitHub stand-in answers a pull request by the leading digits of its segment, a repository by its file, and anything else 404', async () => {
    const pulls = path.join(folder, 'github', 'repos', 'o', 'r', 'pulls');
    mkdirSync(pulls, {recursive: true});
    writeFileSync(path.join(pulls, '1.json'), '{"number":1}');
    writeFileSync(
      path.join(folder, 'github', 'repos', 'o', 'r', 'repository.json'),
      '{"full_name":"o/r"}',
    );
    const paths = [
      '/github/repos/o/r/pulls/1',
      '/github/repos/o/r/pulls/1abc',
      '/github/repos/o/r/pulls/1.5',
      '/github/repos/o/r/pulls/abc',
      '/github/repos/o/r/pulls/0',
      '/github/repos/o/r/pulls/-1',
      '/github/repos/o/r/pulls/123456789012345678901234567890',
      '/github/repos/o/r/pulls/2',
      '/github/repos/o/r',
      '/github/repos/o/other',
      '/github/repos/o/r/pulls/1%2F..%2F..',
      '/github/repos/..%2F../r/pulls/1',
    ];
    const answers = await Promise.all(
      paths.map(pathName => get('https', host.httpsPort, pathName)),
    );
    deepStrictEqual(
      answers.map(answer => [answer.status, answer.body.toString()]),
      [
        [200, '{"number":1}'],
        [200, '{"number":1}'],
        [200, '{"number":1}'],
        [404, '{"message":"Not Found"}'],
        [404, '{"message":"Not Found"}'],
        [404, '{"message":"Not Found"}'],
        [404, '{"message":"Not Found"}'],
        [404, '{"message":"Not Found"}'],
        [200, '{"full_name":"o/r"}'],
        [404, '{"message":"Not Found"}'],
        [200, '{"number":1}'],
        [404, '{"message":"Not Found"}'],
      ],
    );
  });

  it('#1975: the git stand-in serves a bare repository of its folder to a real clone by smart HTTP, and any other repository or path is 404', async () => {
    const source = path.join(folder, 'git-work');
    const bare = path.join(folder, 'git', 'o', 'r.git');
    mkdirSync(path.dirname(bare), {recursive: true});
    function gitRun(...gitArguments: string[]): string {
      return execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', ...gitArguments],
        {encoding: 'utf8'},
      );
    }
    gitRun('init', '-q', '-b', 'main', source);
    writeFileSync(path.join(source, 'file.txt'), 'served');
    gitRun('-C', source, 'add', '-A');
    gitRun('-C', source, 'commit', '-q', '-m', 'one');
    gitRun('clone', '-q', '--bare', source, bare);
    gitRun('clone', '-q', '--bare', source, path.join(folder, 'outside.git'));
    gitRun(
      'clone',
      '-q',
      '--bare',
      source,
      path.join(folder, 'git', 'lone.git'),
    );
    const cloned = path.join(folder, 'git-cloned');
    await promisify(execFile)('git', [
      'clone',
      '-q',
      `http://127.0.0.1:${String(host.httpPort)}/git/o/r`,
      cloned,
    ]);
    const clonedWithSuffix = path.join(folder, 'git-cloned-suffix');
    await promisify(execFile)('git', [
      'clone',
      '-q',
      `http://127.0.0.1:${String(host.httpPort)}/git/o/r.git`,
      clonedWithSuffix,
    ]);
    const answers = await Promise.all(
      [
        '/git/o/other/info/refs?service=git-upload-pack',
        '/git/o',
        '/git/..%2F/r/info/refs',
        '/git/../outside/info/refs?service=git-upload-pack',
        '/git/./lone/info/refs?service=git-upload-pack',
        '/git/o/../info/refs?service=git-upload-pack',
      ].map(pathName => get('http', host.httpPort, pathName)),
    );
    deepStrictEqual(
      [
        readFileSync(path.join(cloned, 'file.txt'), 'utf8'),
        readFileSync(path.join(clonedWithSuffix, 'file.txt'), 'utf8'),
        answers.map(answer => answer.status),
      ],
      ['served', 'served', [404, 404, 404, 404, 404, 404]],
    );
  });

  it('#1975: the request log marks a request that carries an Authorization header, never its value', async () => {
    const before = readFileSync(logFile, 'utf8').split('\n').length;
    await new Promise<void>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: '127.0.0.1',
          port: host.httpPort,
          path: '/github/repos/o/r',
          headers: {authorization: 'Bearer secret-token', 'user-agent': 'unit'},
        },
        response => {
          response.resume();
          response.on('end', resolve);
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
    const lines = readFileSync(logFile, 'utf8')
      .split('\n')
      .slice(before - 1);
    deepStrictEqual(
      [
        lines.some(line =>
          line.endsWith('/github/repos/o/r unit [authorization]'),
        ),
        lines.some(line => line.includes('secret-token')),
      ],
      [true, false],
    );
  });

  it('tooling-92: Node accepts the run’s self-signed certificate as an extra authority for the names it holds, localhost included, and refuses any other name', async () => {
    const authority = readFileSync(
      path.join(folder, 'downloads-certificate.pem'),
    );
    function handshake(servername: string): Promise<string> {
      return new Promise(resolve => {
        const socket = connect(
          {
            host: '127.0.0.1',
            port: host.httpsPort,
            servername,
            // eslint-disable-next-line id-length -- the option's name in Node
            ca: authority,
          },
          () => {
            resolve(
              socket.authorized
                ? 'authorized'
                : String(socket.authorizationError),
            );
            socket.destroy();
          },
        );
        socket.on('error', (error: Error) => {
          resolve(error.message);
        });
      });
    }
    deepStrictEqual(
      [
        await handshake('localhost'),
        await handshake('downloads'),
        (await handshake('other.example')).startsWith(
          'Hostname/IP does not match',
        ),
      ],
      ['authorized', 'authorized', true],
    );
  });

  it('tooling-27: a path no behaviour names gives 404', async () => {
    strictEqual((await get('http', host.httpPort, '/other/x')).status, 404);
  });

  it("tooling-57: the template index gives 404 until the run writes it, then the run's file", async () => {
    const before = (
      await get('http', host.httpPort, '/templates/devcontainer-index.json')
    ).status;
    mkdirSync(path.join(folder, 'templates'), {recursive: true});
    writeFileSync(
      path.join(folder, 'templates', 'devcontainer-index.json'),
      '{"collections": []}',
    );
    const after = await get(
      'http',
      host.httpPort,
      '/templates/devcontainer-index.json',
    );
    deepStrictEqual(
      [before, after.status, after.body.toString()],
      [404, 200, '{"collections": []}'],
    );
  });

  it("tooling-57: broken-index.json gives an index that doesn't parse, and another templates path gives 404", async () => {
    const broken = await get(
      'http',
      host.httpPort,
      '/templates/broken-index.json',
    );
    const other = await get('http', host.httpPort, '/templates/other.json');
    deepStrictEqual(
      [
        broken.status,
        broken.body.toString(),
        parses(broken.body.toString()),
        other.status,
      ],
      [200, BROKEN_INDEX_TEXT, false, 404],
    );
  });

  it('tooling-57: unreachable drops the connection before any answer', async () => {
    await rejects(get('http', host.httpPort, '/templates/unreachable'));
  });

  it("tooling-62: the control manifest gives 404 until the run writes it, then the run's file, and another control path gives 404", async () => {
    const before = (
      await get(
        'http',
        host.httpPort,
        '/control/devcontainer-control-manifest.json',
      )
    ).status;
    mkdirSync(path.join(folder, 'control'), {recursive: true});
    writeFileSync(
      path.join(folder, 'control', 'devcontainer-control-manifest.json'),
      '{"disallowedFeatures": []}',
    );
    const after = await get(
      'http',
      host.httpPort,
      '/control/devcontainer-control-manifest.json',
    );
    const other = await get('http', host.httpPort, '/control/other.json');
    deepStrictEqual(
      [before, after.status, after.body.toString(), other.status],
      [404, 200, '{"disallowedFeatures": []}', 404],
    );
  });

  it('tooling-62: the control unreachable path drops the connection before any answer', async () => {
    await rejects(get('http', host.httpPort, '/control/unreachable'));
  });

  it('tooling-27: hang holds the request until the hung connections are dropped', async () => {
    const hung = get('http', host.httpPort, '/hang/x');
    await new Promise(resolve => setTimeout(resolve, 300));
    let settled = false;
    void hung.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise(resolve => setTimeout(resolve, 300));
    const before = settled;
    const dropped = (await get('http', host.httpPort, DROP_HUNG_PATH)).status;
    await hung.catch(() => undefined);
    deepStrictEqual([before, dropped, settled], [false, 204, true]);
  });

  it('coverage-87: stall sends the first megabyte and holds the connection open until the hung connections are dropped', async () => {
    const outcome = await new Promise<{bytes: number; ended: boolean}>(
      resolve => {
        let bytes = 0;
        let ended = false;
        const outgoing = httpRequest(
          {host: '127.0.0.1', port: host.httpPort, path: '/stall/x'},
          response => {
            response.on('data', (chunk: Buffer) => {
              bytes += chunk.length;
            });
            response.on('close', () => {
              ended = true;
            });
            response.on('error', () => undefined);
          },
        );
        outgoing.on('error', () => undefined);
        outgoing.end();
        setTimeout(() => {
          const result = {bytes, ended};
          resolve(result);
        }, 600);
      },
    );
    await get('http', host.httpPort, DROP_HUNG_PATH);
    deepStrictEqual(outcome, {bytes: 1024 * 1024, ended: false});
  });

  it('tooling-27: the HTTPS port serves the same behaviours', async () => {
    const received = await get('https', host.httpsPort, '/ok/x');
    strictEqual(received.body.equals(archive), true);
  });

  it('tooling-27: the request log has one line per request, with the path and the user agent', () => {
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    ok(lines.some(line => line.endsWith(' GET /ok/linux-x64/abc unit-row')));
  });

  it('tooling-27, tooling-92: the certificate names the download host, the update service and the runner’s localhost', () => {
    const certificate = new X509Certificate(
      readFileSync(path.join(folder, 'downloads-certificate.pem')),
    );
    deepStrictEqual(
      [certificate.subjectAltName, certificate.verify(certificate.publicKey)],
      [
        [...DOWNLOAD_HOST_NAMES, 'localhost']
          .map(name => `DNS:${name}`)
          .join(', '),
        true,
      ],
    );
  });

  it('tooling-27: every certificate made loads into a TLS context (a minimal positive serial number)', () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const made = makeCertificate(folder);
      createSecureContext({
        cert: readFileSync(made.certificateFile),
        key: readFileSync(made.keyFile),
      });
    }
  });

  it('tooling-27: the key file is readable by its owner only', () => {
    deepStrictEqual(
      [
        KEEPS_MODES
          ? statSync(path.join(folder, 'downloads-key.pem')).mode & 0o777
          : undefined,
      ],
      [KEEPS_MODES ? 0o600 : undefined],
    );
  });
});

describe('startDownloadHost', () => {
  it('tooling-27: an address it cannot listen on fails the start and leaves nothing listening', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'downloads-unit-'));
    try {
      const certificate = makeCertificate(folder);
      await rejects(
        startDownloadHost({
          addresses: ['127.0.0.1', '192.0.2.1'],
          archiveFiles: {'alpine-x64': path.join(folder, 'none')},
          defaultPlatform: 'alpine-x64',
          ...certificate,
          logFile: path.join(folder, 'log'),
          tlsLogFile: path.join(folder, 'tls-log'),
          ...servedFoldersOf(folder),
        }),
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});

describe('startPinnedHost', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'pinned-host-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** The answers of a pinned host serving `archive.tar.gz` at `/a/b` to each of `asked`, a method and a path, and its log. */
  async function answers(
    asked: ReadonlyArray<readonly [string, string]>,
  ): Promise<{received: Received[]; logged: string[]}> {
    writeFileSync(path.join(folder, 'archive.tar.gz'), 'the archive');
    const logFile = path.join(folder, 'requests.log');
    const host = await startPinnedHost({
      addresses: ['127.0.0.1'],
      port: 0,
      archives: {'/a/b': path.join(folder, 'archive.tar.gz')},
      logFile,
    });
    try {
      const received: Received[] = [];
      for (const [method, pathName] of asked) {
        received.push(await get('http', host.port, pathName, 'row', method));
      }
      return {
        received,
        logged: readFileSync(logFile, 'utf8')
          .trimEnd()
          .split('\n')
          .map(line => line.split(' ').slice(1).join(' ')),
      };
    } finally {
      await host.stop();
    }
  }

  it('#3767: an archive is served whole at its exact path, by GET and HEAD alike, its query ignored', async () => {
    const {received} = await answers([
      ['GET', '/a/b'],
      ['HEAD', '/a/b'],
      ['GET', '/a/b?x=1'],
    ]);
    deepStrictEqual(
      received.map(answer => [
        answer.status,
        answer.length,
        String(answer.body),
      ]),
      [
        [200, 11, 'the archive'],
        [200, 11, ''],
        [200, 11, 'the archive'],
      ],
    );
  });

  it("#3767: any other path, a path below or above an archive's, and a method but GET or HEAD get an empty 404", async () => {
    const {received} = await answers([
      ['GET', '/a/c'],
      ['GET', '/a'],
      ['GET', '/a/b/c'],
      ['GET', '/cut/a/b'],
      ['GET', '/toString'],
      ['POST', '/a/b'],
    ]);
    deepStrictEqual(
      received.map(answer => [answer.status, answer.length]),
      Array.from({length: 6}, () => [404, 0]),
    );
  });

  it('#3767: each request gets a log line with its method, its path and its user agent', async () => {
    const {logged} = await answers([
      ['GET', '/a/b'],
      ['POST', '/x'],
    ]);
    deepStrictEqual(logged, ['GET /a/b row', 'POST /x row']);
  });

  it('#3785: every address serves on the one port the first takes', async () => {
    writeFileSync(path.join(folder, 'archive.tar.gz'), 'the archive');
    const host = await startPinnedHost({
      addresses: ['127.0.0.1', '127.0.0.2'],
      port: 0,
      archives: {'/a/b': path.join(folder, 'archive.tar.gz')},
      logFile: path.join(folder, 'log'),
    });
    try {
      const bodies: string[] = [];
      for (const address of ['127.0.0.1', '127.0.0.2']) {
        const response = await fetch(
          `http://${address}:${String(host.port)}/a/b`,
        );
        bodies.push(await response.text());
      }
      deepStrictEqual(bodies, ['the archive', 'the archive']);
    } finally {
      await host.stop();
    }
  });

  it('#3767, #3785: an address it cannot listen on fails the start and leaves the others closed', async () => {
    const taken = await startPinnedHost({
      addresses: ['127.0.0.1'],
      port: 0,
      archives: {},
      logFile: path.join(folder, 'log'),
    });
    await taken.stop();
    await rejects(
      startPinnedHost({
        addresses: ['127.0.0.1', '192.0.2.1'],
        port: taken.port,
        archives: {},
        logFile: path.join(folder, 'log'),
      }),
    );
    const again = await startPinnedHost({
      addresses: ['127.0.0.1'],
      port: taken.port,
      archives: {},
      logFile: path.join(folder, 'log'),
    });
    await again.stop();
  });
});

describe('serverArchiveOf', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'downloads-cache-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('tooling-27, tooling-68: names the pinned release asset of each platform', () => {
    deepStrictEqual(
      ['alpine-arm64', 'linux-x64'].map(platform =>
        serverArchiveName(platform),
      ),
      [
        `vscodium-reh-alpine-arm64-${SERVER_ARCHIVE.tagName}.tar.gz`,
        `vscodium-reh-linux-x64-${SERVER_ARCHIVE.tagName}.tar.gz`,
      ],
    );
  });

  it('tooling-68: the Alpine and the glibc server are pinned for both architectures', () => {
    partialDeepStrictEqual(Object.keys(SERVER_ARCHIVE.sha256).sort(), [
      'alpine-arm64',
      'alpine-x64',
      'linux-arm64',
      'linux-x64',
    ]);
  });

  it('tooling-108: the earlier release has the four archives pinned, under its own tag', () => {
    deepStrictEqual(
      [
        Object.keys(EARLIER_SERVER_ARCHIVE.sha256).sort(),
        EARLIER_SERVER_ARCHIVE.repository,
        EARLIER_SERVER_ARCHIVE.tagName === SERVER_ARCHIVE.tagName,
        serverArchiveName('linux-x64', EARLIER_SERVER_ARCHIVE),
      ],
      [
        ['alpine-arm64', 'alpine-x64', 'linux-arm64', 'linux-x64'],
        SERVER_ARCHIVE.repository,
        false,
        `vscodium-reh-linux-x64-${EARLIER_SERVER_ARCHIVE.tagName}.tar.gz`,
      ],
    );
  });

  it('tooling-108: a missing archive of another release is downloaded from that release, checked against its checksums and written under its own name', async () => {
    const body = Buffer.from('earlier');
    const release = {
      tagName: '1.0.0-insider',
      repository: 'Example/repo',
      sha256: {
        'alpine-x64': createHash('sha256').update(body).digest('hex'),
      },
    };
    const asked: string[] = [];
    const result = await serverArchiveOf(
      folder,
      'alpine-x64',
      address => {
        asked.push(address);
        return Promise.resolve(body);
      },
      writeFileSync,
      release.sha256,
      release,
    );
    deepStrictEqual(
      [asked, path.basename(result), readFileSync(result, 'utf8')],
      [
        [
          'https://github.com/Example/repo/releases/download/1.0.0-insider/vscodium-reh-alpine-x64-1.0.0-insider.tar.gz',
        ],
        'vscodium-reh-alpine-x64-1.0.0-insider.tar.gz',
        'earlier',
      ],
    );
  });

  it('tooling-108: a download of another release that does not match its checksum throws and writes nothing', async () => {
    const release = {
      tagName: '1.0.0-insider',
      repository: 'Example/repo',
      sha256: {
        'alpine-x64': createHash('sha256').update('right').digest('hex'),
      },
    };
    const outcome = await serverArchiveOf(
      folder,
      'alpine-x64',
      () => Promise.resolve(Buffer.from('wrong')),
      writeFileSync,
      release.sha256,
      release,
    ).then(
      () => 'resolved',
      (caught: unknown) => String(caught),
    );
    deepStrictEqual(
      [
        outcome.includes('does not match its checksum'),
        existsSync(path.join(folder, serverArchiveName('alpine-x64', release))),
      ],
      [true, false],
    );
  });

  it('tooling-27: a platform without a pinned archive throws', async () => {
    await rejects(
      serverArchiveOf(
        folder,
        'linux-riscv64',
        () => Promise.resolve(new Uint8Array()),
        writeFileSync,
      ),
      /no server archive is pinned for linux-riscv64/,
    );
  });

  it("tooling-68: the checksums are checked per platform: one platform's download never passes as another's", async () => {
    const body = Buffer.from('fresh');
    const checksums = {
      'alpine-arm64': createHash('sha256').update(body).digest('hex'),
      'linux-arm64': createHash('sha256').update('other').digest('hex'),
    };
    const outcomes = await Promise.all(
      ['alpine-arm64', 'linux-arm64'].map(platform =>
        serverArchiveOf(
          folder,
          platform,
          () => Promise.resolve(body),
          writeFileSync,
          checksums,
        ).then(
          file => path.basename(file),
          (caught: unknown) => (caught as Error).message,
        ),
      ),
    );
    deepStrictEqual(outcomes, [
      serverArchiveName('alpine-arm64'),
      'the server archive download does not match its checksum',
    ]);
  });

  it('tooling-27: a download that does not match the checksum throws and writes nothing', async () => {
    const written: string[] = [];
    const failure = await serverArchiveOf(
      folder,
      'alpine-arm64',
      () => Promise.resolve(new Uint8Array([1, 2, 3])),
      file => written.push(file),
    ).catch((caught: unknown) => (caught as Error).message);
    deepStrictEqual(
      [failure, written],
      ['the server archive download does not match its checksum', []],
    );
  });

  it('tooling-27: a cached file whose checksum matches is used without a download', async () => {
    const file = path.join(folder, serverArchiveName('alpine-arm64'));
    writeFileSync(file, 'cached');
    const downloads: string[] = [];
    const sha256 = createHash('sha256').update('cached').digest('hex');
    const result = await serverArchiveOfPinned(sha256, folder, address => {
      downloads.push(address);
      return Promise.resolve(new Uint8Array());
    });
    deepStrictEqual([result, downloads], [file, []]);
  });

  it('tooling-27: a cached file whose checksum does not match is downloaded again and replaced', async () => {
    writeFileSync(
      path.join(folder, serverArchiveName('alpine-arm64')),
      'tampered',
    );
    const {downloads, result} = await freshDownload();
    deepStrictEqual(
      [downloads.length, readFileSync(result, 'utf8')],
      [1, 'fresh'],
    );
  });

  it('tooling-27: a missing file is downloaded from the pinned release, checked and written', async () => {
    const {downloads, result} = await freshDownload();
    deepStrictEqual(
      [downloads, readFileSync(result, 'utf8')],
      [
        [
          `https://github.com/${SERVER_ARCHIVE.repository}/releases/download/${SERVER_ARCHIVE.tagName}/${serverArchiveName('alpine-arm64')}`,
        ],
        'fresh',
      ],
    );
  });

  /** Runs serverArchiveOf with a download that answers `fresh`, pinned to its checksum; gives the addresses asked. */
  async function freshDownload(): Promise<{
    downloads: string[];
    result: string;
  }> {
    const body = Buffer.from('fresh');
    const sha256 = createHash('sha256').update(body).digest('hex');
    const downloads: string[] = [];
    const result = await serverArchiveOfPinned(sha256, folder, address => {
      downloads.push(address);
      return Promise.resolve(body);
    });
    return {downloads, result};
  }

  /** Runs serverArchiveOf with `sha256` as the pinned arm64 checksum. */
  function serverArchiveOfPinned(
    sha256: string,
    cacheFolder: string,
    download: (address: string) => Promise<Uint8Array>,
  ): Promise<string> {
    return serverArchiveOf(
      cacheFolder,
      'alpine-arm64',
      download,
      writeFileSync,
      {'alpine-arm64': sha256},
    );
  }
});

describe('clientCacheFolderOf (card #4140)', () => {
  it('names the folder with the user’s number where the machine has numbers, and plainly on Windows or with none', () => {
    deepStrictEqual(
      [
        clientCacheFolderOf('/tmp', 'linux', 1000),
        clientCacheFolderOf('/tmp', 'darwin', 0),
        clientCacheFolderOf('/tmp', 'linux', undefined),
        clientCacheFolderOf('/tmp', 'win32', 1000),
      ],
      [
        path.join('/tmp', 'vscode-remote-containers-1000'),
        path.join('/tmp', 'vscode-remote-containers-0'),
        path.join('/tmp', 'vscode-remote-containers'),
        path.join('/tmp', 'vscode-remote-containers'),
      ],
    );
  });
});

describe('removeStaleClientArchives (card tooling-101)', () => {
  const GLIBC = 'glibc bytes';
  const MUSL = 'musl bytes';
  const CHECKSUMS = {
    'linux-x64': createHash('sha256').update(GLIBC).digest('hex'),
    'alpine-x64': createHash('sha256').update(MUSL).digest('hex'),
  };
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'client-cache-'));
    mkdirSync(path.join(folder, 'codium-insiders', 'insider', 'abc'), {
      recursive: true,
    });
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  function archive(platform: string, bytes: string): string {
    const file = path.join(
      folder,
      'codium-insiders',
      'insider',
      'abc',
      `codium-server-insiders-${platform}-insider.tar.gz`,
    );
    writeFileSync(file, bytes);
    return file;
  }

  it('tooling-101: removes an archive whose bytes are not the pinned ones of the platform its name gives', () => {
    const poisoned = archive('linux-x64', MUSL);
    deepStrictEqual(
      [removeStaleClientArchives(folder, CHECKSUMS), existsSync(poisoned)],
      [[poisoned], false],
    );
  });

  it('tooling-101: keeps the archives that are the pinned ones, and the files that are no archive', () => {
    const glibc = archive('linux-x64', GLIBC);
    const musl = archive('alpine-x64', MUSL);
    const note = path.join(folder, 'codium-insiders', 'note.txt');
    writeFileSync(note, 'x');
    deepStrictEqual(
      [
        removeStaleClientArchives(folder, CHECKSUMS),
        [glibc, musl, note].map(file => existsSync(file)),
      ],
      [[], [true, true, true]],
    );
  });

  it('tooling-101: a cache folder that does not exist has nothing to remove', () => {
    deepStrictEqual(
      removeStaleClientArchives(path.join(folder, 'missing'), CHECKSUMS),
      [],
    );
  });
});

describe('the platform a request names (card tooling-68)', () => {
  it("tooling-68: the template's <os>-<arch> and the update service's server-<platform> name it; other paths name none", () => {
    deepStrictEqual(
      [
        '/ok/alpine-x64/abc',
        '/ok/linux-arm64/abc?x=1',
        '/ok/commit:abc/server-linux-alpine/stable',
        '/ok/commit:abc/server-alpine-arm64/insider',
        '/ok/commit:abc/server-linux-x64/stable',
        '/ok/x',
        '/ok/size/check',
        '/cut/linux-x64/x',
      ].map(requestedPlatform),
      [
        'alpine-x64',
        'linux-arm64',
        'alpine-x64',
        'alpine-arm64',
        'linux-x64',
        undefined,
        undefined,
        'linux-x64',
      ],
    );
  });

  it('tooling-68: a run serves the Alpine server first, then the glibc one, of its architecture', () => {
    deepStrictEqual(servedPlatforms('arm64'), ['alpine-arm64', 'linux-arm64']);
  });
});

/** The command runner whose Docker answers with a bridge gateway of 127.0.0.2. */
function gateway(): CommandResult {
  return {status: 0, stdout: '127.0.0.2\n', stderr: ''};
}

describe('cliArchiveOf', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'cli-cache-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /** The pins of one linux-x64 archive at `address` whose bytes are `body`. */
  function pinsOf(body: string): Record<string, PinnedCliArchive> {
    return {
      'linux-x64': {
        assetId: 41,
        sha256: createHash('sha256').update(body).digest('hex'),
      },
    };
  }

  it('tooling-111: the four platforms the run serves its hosts are pinned, each by an asset id and a sha256', () => {
    deepStrictEqual(
      Object.entries(CLI_ARCHIVES).map(([platform, pinned]) => [
        platform,
        Number.isInteger(pinned.assetId),
        /^[0-9a-f]{64}$/.test(pinned.sha256),
      ]),
      [
        ['alpine-arm64', true, true],
        ['alpine-x64', true, true],
        ['linux-arm64', true, true],
        ['linux-x64', true, true],
      ],
    );
  });

  it('tooling-111: a platform with no pin gives none, and nothing is downloaded', async () => {
    const result = await cliArchiveOf(
      folder,
      'alpine-x64',
      () => Promise.reject(new Error('no download expected')),
      writeFileSync,
      pinsOf('cli'),
    );
    strictEqual(result, undefined);
  });

  it('tooling-111: a pinned archive is downloaded from its address once, then taken from the cache', async () => {
    const asked: string[] = [];
    function fetchOnce(): Promise<string | undefined> {
      return cliArchiveOf(
        folder,
        'linux-x64',
        address => {
          asked.push(address);
          return Promise.resolve(Buffer.from('cli'));
        },
        writeFileSync,
        pinsOf('cli'),
      );
    }
    const first = await fetchOnce();
    const second = await fetchOnce();
    deepStrictEqual(
      [first, second, asked, readFileSync(first ?? '', 'utf8')],
      [
        path.join(folder, cliArchiveName('linux-x64')),
        path.join(folder, cliArchiveName('linux-x64')),
        [
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/41',
        ],
        'cli',
      ],
    );
  });

  it('tooling-111: a download that does not match its pin fails, and writes nothing', async () => {
    const failure = await cliArchiveOf(
      folder,
      'linux-x64',
      () => Promise.resolve(Buffer.from('other')),
      writeFileSync,
      pinsOf('cli'),
    ).then(
      () => 'resolved',
      (caught: unknown) =>
        caught instanceof Error ? caught.message : String(caught),
    );
    deepStrictEqual(
      [failure, existsSync(path.join(folder, cliArchiveName('linux-x64')))],
      ['the CLI archive download does not match its checksum', false],
    );
  });
});

/** A root with the cache folder of the archives, and a run folder, both new. */
function temporaryRun(): {root: string; runFolder: string; cache: string} {
  const base = mkdtempSync(path.join(tmpdir(), 'downloads-run-'));
  const cache = path.join(base, 'root', '.vscode-test', 'downloads');
  mkdirSync(cache, {recursive: true});
  return {root: path.join(base, 'root'), runFolder: base, cache};
}

/** Puts an x64 run's two server archives in its download `cache`, and gives the checksums the run pins for them. */
function cachedX64ServerArchives(cache: string): Record<string, string> {
  writeFileSync(path.join(cache, serverArchiveName('alpine-x64')), 'musl');
  writeFileSync(path.join(cache, serverArchiveName('linux-x64')), 'glibc');
  return {
    'alpine-x64': createHash('sha256').update('musl').digest('hex'),
    'linux-x64': createHash('sha256').update('glibc').digest('hex'),
  };
}

/** The macOS server's archive, as the run names it for arm64. */
const macHostPlatformArchive = serverArchiveName('darwin-arm64');

/** The checksums an arm64 run pins for its two server archives, and the bytes the fake download answers for each. */
function armServerArchives(): {
  pinned: Record<string, string>;
  answers: Record<string, string>;
} {
  return {
    pinned: {
      'alpine-arm64': createHash('sha256').update('alpine').digest('hex'),
      'linux-arm64': createHash('sha256').update('glibc').digest('hex'),
    },
    answers: {
      [serverArchiveName('alpine-arm64')]: 'alpine',
      [serverArchiveName('linux-arm64')]: 'glibc',
    },
  };
}

/**
 * What the host of an arm64 run given stand-in CLI archives, and `cliSource` for the pinned ones, serves under /cli/ for
 * each of `platforms`: the text of the `code` file of a served tar, the body itself when it is no tar (a pinned archive,
 * or a 404's); and the addresses the CLI download was asked for. The stand-in is made with the real tar; every other
 * command answers as the gateway does.
 */
async function servedCliOf(
  pins: Record<string, PinnedCliArchive> | undefined,
  platforms: readonly string[],
  archivesFolder?: string,
): Promise<{served: string[]; cliAsked: string[]}> {
  const {root, runFolder} = temporaryRun();
  const cliAsked: string[] = [];
  try {
    const {pinned, answers} = armServerArchives();
    const downloads = await startRunDownloads(
      (program, programArguments) =>
        program === 'tar' && programArguments.includes(STAND_IN_CLI_NAME)
          ? runCommand(program, programArguments)
          : gateway(),
      address =>
        Promise.resolve(Buffer.from(answers[path.basename(address)] ?? '')),
      root,
      runFolder,
      'arm64',
      pinned,
      undefined,
      pins === undefined
        ? undefined
        : {
            pins,
            download: address => {
              cliAsked.push(address);
              return Promise.resolve(Buffer.from('cli'));
            },
            archivesFolder,
          },
      'linux',
      true,
    );
    const port = Number(
      /:(\d+)$/.exec(downloads.variables.HARNESS_DOWNLOADS_LOCAL ?? '')?.[1],
    );
    const served = await Promise.all(
      platforms.map(async platform => {
        const body = await getFrom(
          '127.0.0.1',
          port,
          `/cli/${platform}/0123/cli-${platform}.tar.gz`,
        );
        const unpacked = mkdtempSync(path.join(tmpdir(), 'stand-in-'));
        try {
          writeFileSync(path.join(unpacked, 'served.tar.gz'), body);
          runCommand('tar', [
            '-xzf',
            path.join(unpacked, 'served.tar.gz'),
            '-C',
            unpacked,
          ]);
          return existsSync(path.join(unpacked, STAND_IN_CLI_NAME))
            ? readFileSync(path.join(unpacked, STAND_IN_CLI_NAME), 'utf8')
            : body.toString();
        } finally {
          rmSync(unpacked, {recursive: true, force: true});
        }
      }),
    );
    await downloads.stop();
    return {served, cliAsked};
  } finally {
    rmSync(root, {recursive: true, force: true});
    rmSync(runFolder, {recursive: true, force: true});
  }
}

/** A download that notes each file's name in `asked` and answers `answers` for it, else `fallback` for a macOS archive and nothing. */
function recordedDownload(
  answers: Record<string, string>,
  asked: string[],
  macos = '',
): (address: string) => Promise<Uint8Array> {
  return address => {
    asked.push(path.basename(address));
    return Promise.resolve(
      Buffer.from(
        answers[path.basename(address)] ??
          (address.includes('darwin') ? macos : ''),
      ),
    );
  };
}

describe('the download host in the run', () => {
  it('#4112: a run with a macOS SSH host also serves the macOS server for its architecture, fetched like the others, and a run without fetches none', async () => {
    const {root, runFolder} = temporaryRun();
    try {
      const {pinned, answers} = armServerArchives();
      const archives = {
        ...pinned,
        'darwin-arm64': createHash('sha256').update('macos').digest('hex'),
      };
      const asked: string[] = [];
      const download = recordedDownload(answers, asked, 'macos');
      const without = await startRunDownloads(
        gateway,
        download,
        root,
        runFolder,
        'arm64',
        archives,
        undefined,
        undefined,
        'linux',
      );
      await without.stop();
      const withoutAsked = [...asked];
      asked.length = 0;
      const downloads = await startRunDownloads(
        gateway,
        download,
        root,
        runFolder,
        'arm64',
        archives,
        undefined,
        undefined,
        'linux',
        false,
        true,
      );
      const port = Number(
        /:(\d+)$/.exec(downloads.variables.HARNESS_DOWNLOADS_LOCAL ?? '')?.[1],
      );
      const served = (
        await getFrom('127.0.0.1', port, '/ok/darwin-arm64/0123')
      ).toString();
      await downloads.stop();
      deepStrictEqual(
        [withoutAsked.includes(macHostPlatformArchive), asked, served],
        [false, [macHostPlatformArchive], 'macos'],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('tooling-111: a run given CLI pins serves the pinned platform under /cli/, and one given none downloads no CLI', async () => {
    const {root, runFolder} = temporaryRun();
    try {
      const {pinned, answers} = armServerArchives();
      const asked: string[] = [];
      const download = recordedDownload(answers, asked);
      const downloads = await startRunDownloads(
        gateway,
        download,
        root,
        runFolder,
        'arm64',
        pinned,
        undefined,
        {
          pins: {
            'linux-arm64': {
              assetId: 42,
              sha256: createHash('sha256').update('cli').digest('hex'),
            },
          },
          download: address => {
            asked.push(`cli ${address}`);
            return Promise.resolve(Buffer.from('cli'));
          },
        },
        'linux',
      );
      const port = Number(
        /:(\d+)$/.exec(downloads.variables.HARNESS_DOWNLOADS_LOCAL ?? '')?.[1],
      );
      const served = await Promise.all(
        ['linux-arm64', 'alpine-arm64'].map(async platform =>
          (
            await getFrom(
              '127.0.0.1',
              port,
              `/cli/${platform}/${cliArchiveName(platform)}`,
            )
          ).toString(),
        ),
      );
      await downloads.stop();
      const cliAsked = asked.filter(name => name.startsWith('cli '));
      asked.length = 0;
      const plain = await startRunDownloads(
        gateway,
        download,
        root,
        runFolder,
        'arm64',
        pinned,
        undefined,
        undefined,
        'linux',
      );
      await plain.stop();
      deepStrictEqual(
        [served, cliAsked, asked.filter(name => name.startsWith('cli '))],
        [
          ['cli', ''],
          [
            'cli https://api.github.com/repos/remote-oss/cli-archives/releases/assets/42',
          ],
          [],
        ],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('#2735: a run given a stand-in CLI serves, under /cli/, a tar of the stand-in script for each platform with no pin, with no pin and no token asked for', async () => {
    deepStrictEqual(
      await servedCliOf(undefined, [
        'linux-arm64',
        'alpine-arm64',
        'darwin-arm64',
      ]),
      {served: [STAND_IN_CLI_SCRIPT, STAND_IN_CLI_SCRIPT, ''], cliAsked: []},
    );
  });

  it('#2735: a run given a stand-in CLI and the pin of one platform serves that platform the pinned archive and the others the stand-in', async () => {
    deepStrictEqual(
      await servedCliOf(
        {
          'linux-arm64': {
            assetId: 42,
            sha256: createHash('sha256').update('cli').digest('hex'),
          },
        },
        ['linux-arm64', 'alpine-arm64'],
      ),
      {
        served: ['cli', STAND_IN_CLI_SCRIPT],
        cliAsked: [
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/42',
        ],
      },
    );
  });

  it('#3900: a run given a folder of pinned archives serves the platform its archive, copied from the folder, and asks for no download', function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'cli-archives-dir-'));
    writeFileSync(path.join(folder, 'cli-linux-arm64.tar.gz'), 'cli', {
      mode: 0o444,
    });
    chmodSync(folder, 0o555);
    return servedCliOf(
      {
        'linux-arm64': {
          assetId: 42,
          sha256: createHash('sha256').update('cli').digest('hex'),
        },
      },
      ['linux-arm64', 'alpine-arm64'],
      folder,
    ).then(
      outcome => {
        chmodSync(folder, 0o755);
        rmSync(folder, {recursive: true, force: true});
        deepStrictEqual(outcome, {
          served: ['cli', STAND_IN_CLI_SCRIPT],
          cliAsked: [],
        });
      },
      (caught: unknown) => {
        chmodSync(folder, 0o755);
        rmSync(folder, {recursive: true, force: true});
        throw caught;
      },
    );
  });

  it('#2735: the stand-in CLI archive of a platform is a gzipped tar of one executable script named after the product’s application, in the run folder', () => {
    const {runFolder} = temporaryRun();
    try {
      const archive = standInCliArchiveOf(runCommand, runFolder, 'linux-x64');
      const listed = runCommand('tar', ['-tzvf', archive]).stdout.trim();
      deepStrictEqual(
        [
          archive.startsWith(runFolder),
          path.basename(archive),
          listed.split('\n').length,
          KEEPS_MODES ? listed.startsWith('-rwx') : undefined,
          listed.endsWith(` ${STAND_IN_CLI_NAME}`),
        ],
        [true, 'cli-linux-x64.tar.gz', 1, KEEPS_MODES ? true : undefined, true],
      );
    } finally {
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("tooling-200: on a Windows run the host also listens on the distro's gateway and names it in the distro bases; the x64 Alpine and glibc archives are served; a Linux run has no distro base", async () => {
    const {root, runFolder, cache} = temporaryRun();
    try {
      const checksums = cachedX64ServerArchives(cache);
      const windows = await startRunDownloads(
        (): CommandResult => ({
          status: 0,
          stdout: 'default via 127.0.0.2 dev eth0\n',
          stderr: '',
        }),
        () => Promise.reject(new Error('no download expected')),
        root,
        runFolder,
        'x64',
        checksums,
        undefined,
        undefined,
        'win32',
      );
      const base = windows.variables.HARNESS_DOWNLOADS_DISTRO_BASE ?? '';
      const port = Number(/:(\d+)$/.exec(base)?.[1]);
      const bodies = await Promise.all(
        ['/ok/linux-x64/abc', '/ok/alpine-x64/abc'].map(async pathName =>
          (await getFrom('127.0.0.2', port, pathName)).toString(),
        ),
      );
      await windows.stop();
      const linux = await startRunDownloads(
        (): CommandResult => ({status: 0, stdout: '127.0.0.2\n', stderr: ''}),
        () => Promise.reject(new Error('no download expected')),
        root,
        runFolder,
        'x64',
        checksums,
        undefined,
        undefined,
        'linux',
      );
      await linux.stop();
      deepStrictEqual(
        [
          base === `http://127.0.0.2:${String(port)}`,
          Object.keys(windows.variables).filter(name =>
            name.includes('DISTRO'),
          ),
          bodies,
          Object.keys(linux.variables).filter(name => name.includes('DISTRO')),
        ],
        [true, ['HARNESS_DOWNLOADS_DISTRO_BASE'], ['glibc', 'musl'], []],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("#3172: a Windows run on Docker Desktop's engine has no distro base and asks WSL nothing", async () => {
    const {root, runFolder, cache} = temporaryRun();
    try {
      const checksums = cachedX64ServerArchives(cache);
      const asked: string[] = [];
      const desktop = await startRunDownloads(
        (program): CommandResult => {
          asked.push(program);
          return {status: 0, stdout: 'Docker Desktop\n', stderr: ''};
        },
        () => Promise.reject(new Error('no download expected')),
        root,
        runFolder,
        'x64',
        checksums,
        undefined,
        undefined,
        'win32',
      );
      await desktop.stop();
      deepStrictEqual(
        [
          desktop.containerAddress,
          Object.keys(desktop.variables).filter(name =>
            name.includes('DISTRO'),
          ),
          asked.includes('wsl.exe'),
        ],
        ['host-gateway', [], false],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("tooling-27, tooling-68: a run's download host serves the cached archives on the loopback and the gateway only, and stops", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'downloads-root-'));
    const runFolder = mkdtempSync(path.join(tmpdir(), 'downloads-run-'));
    try {
      const cache = path.join(root, '.vscode-test', 'downloads');
      mkdirSync(cache, {recursive: true});
      writeFileSync(
        path.join(cache, serverArchiveName('alpine-arm64')),
        'cached',
      );
      writeFileSync(
        path.join(cache, serverArchiveName('linux-arm64')),
        'glibc',
      );
      const downloads = await startRunDownloads(
        (): CommandResult => ({status: 0, stdout: '127.0.0.2\n', stderr: ''}),
        () => Promise.reject(new Error('no download expected')),
        root,
        runFolder,
        'arm64',
        {
          'alpine-arm64': createHash('sha256').update('cached').digest('hex'),
          'linux-arm64': createHash('sha256').update('glibc').digest('hex'),
        },
        undefined,
        undefined,
        'linux',
      );
      const port = Number(
        /:(\d+)$/.exec(downloads.variables.HARNESS_DOWNLOADS_LOCAL ?? '')?.[1],
      );
      const bodies = await Promise.all(
        [
          ['127.0.0.1', '/ok/x'],
          ['127.0.0.2', '/ok/x'],
          ['127.0.0.1', '/ok/linux-arm64/abc'],
        ].map(async ([address = '', pathName = '']) =>
          (await getFrom(address, port, pathName)).toString(),
        ),
      );
      const elsewhere = await getFrom('127.0.0.3', port, '/ok/x').then(
        () => 'answered',
        () => 'refused',
      );
      const hung = getFrom('127.0.0.1', port, '/hang/x').then(
        () => 'ended',
        () => 'ended',
      );
      await new Promise(resolve => setTimeout(resolve, 200));
      await downloads.stop();
      const hungEnd = await hung;
      deepStrictEqual(
        [
          elsewhere,
          hungEnd,
          bodies,
          readFileSync(
            downloads.variables.HARNESS_DOWNLOADS_LOG ?? '',
            'utf8',
          ).split('\n').length - 1,
        ],
        ['refused', 'ended', ['cached', 'cached', 'glibc'], 4],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it("tooling-108: a run whose launch asks fetches the earlier release's archives too and serves them under /earlier/, with their address and version in the variables; a run that does not ask fetches none", async () => {
    const {root, runFolder, cache} = temporaryRun();
    try {
      const release = {
        tagName: '0.9.0-insider',
        repository: 'Example/repo',
        commit: 'abc123',
        sha256: {
          'alpine-arm64': createHash('sha256')
            .update('old alpine')
            .digest('hex'),
          'linux-arm64': createHash('sha256').update('old glibc').digest('hex'),
        },
      };
      writeFileSync(
        path.join(cache, serverArchiveName('alpine-arm64')),
        'cached',
      );
      writeFileSync(
        path.join(cache, serverArchiveName('linux-arm64')),
        'glibc',
      );
      const bodies: Record<string, string> = {
        [serverArchiveName('alpine-arm64', release)]: 'old alpine',
        [serverArchiveName('linux-arm64', release)]: 'old glibc',
      };
      const asked: string[] = [];
      const pinned = {
        'alpine-arm64': createHash('sha256').update('cached').digest('hex'),
        'linux-arm64': createHash('sha256').update('glibc').digest('hex'),
      };
      const downloads = await startRunDownloads(
        gateway,
        address => {
          asked.push(address);
          return Promise.resolve(
            Buffer.from(bodies[path.basename(address)] ?? ''),
          );
        },
        root,
        runFolder,
        'arm64',
        pinned,
        release,
        undefined,
        'linux',
      );
      const port = Number(
        /:(\d+)$/.exec(downloads.variables.HARNESS_DOWNLOADS_LOCAL ?? '')?.[1],
      );
      const served = (
        await getFrom(
          '127.0.0.1',
          port,
          `/earlier/linux-arm64/${serverArchiveName('linux-arm64', release)}`,
        )
      ).toString();
      await downloads.stop();
      const plain = await startRunDownloads(
        gateway,
        () => Promise.reject(new Error('no download expected')),
        root,
        runFolder,
        'arm64',
        pinned,
        undefined,
        undefined,
        'linux',
      );
      const plainVariables = Object.keys(plain.variables);
      await plain.stop();
      deepStrictEqual(
        [
          asked.length,
          served,
          downloads.variables.HARNESS_EARLIER_SERVER_URL,
          downloads.variables.HARNESS_EARLIER_SERVER_VERSION,
          downloads.variables.HARNESS_EARLIER_SERVER_COMMIT,
          plainVariables.filter(name => name.startsWith('HARNESS_EARLIER')),
        ],
        [
          2,
          'old glibc',
          `http://downloads:${String(port)}/earlier/alpine-arm64/vscodium-reh-alpine-arm64-0.9.0-insider.tar.gz`,
          '0.9.0-insider',
          'abc123',
          [],
        ],
      );
    } finally {
      rmSync(root, {recursive: true, force: true});
      rmSync(runFolder, {recursive: true, force: true});
    }
  });

  it('tooling-27, tooling-92: the harness variables are the bases as the host and the editor reach them, the log, the certificate file and the Feature tarball’s address', () => {
    deepStrictEqual(
      downloadVariables(
        {httpPort: 8080, httpsPort: 8443},
        '/run/requests.log',
        '/run/downloads-tls.log',
        '/run/downloads/downloads-certificate.pem',
      ),
      {
        HARNESS_DOWNLOADS_CERTIFICATE:
          '/run/downloads/downloads-certificate.pem',
        HARNESS_FEATURE_TARBALL_URL:
          'https://localhost:8443/features/devcontainer-feature-c92-tarball.tgz',
        HARNESS_DOWNLOADS_HTTP: 'http://downloads:8080',
        HARNESS_DOWNLOADS_HTTPS: 'https://downloads:8443',
        HARNESS_DOWNLOADS_LICENSED: 'https://update.code.visualstudio.com:8443',
        HARNESS_DOWNLOADS_LOCAL: 'http://127.0.0.1:8080',
        HARNESS_DOWNLOADS_LOG: '/run/requests.log',
        HARNESS_DOWNLOADS_PORT: '8080',
        HARNESS_DOWNLOADS_TLS_LOG: '/run/downloads-tls.log',
      },
    );
  });

  it('tooling-200: a distro address adds the HTTP and HTTPS bases a WSL distro reaches the host at, and no other variable changes', () => {
    const without = downloadVariables(
      {httpPort: 8080, httpsPort: 8443},
      '/run/requests.log',
      '/run/downloads-tls.log',
      '/run/downloads/downloads-certificate.pem',
    );
    const withDistro = downloadVariables(
      {httpPort: 8080, httpsPort: 8443},
      '/run/requests.log',
      '/run/downloads-tls.log',
      '/run/downloads/downloads-certificate.pem',
      undefined,
      '172.29.32.1',
    );
    deepStrictEqual(withDistro, {
      ...without,
      HARNESS_DOWNLOADS_DISTRO_BASE: 'http://172.29.32.1:8080',
    });
  });

  it('#1975: a container address adds the base a container reaches the host at by its address, and no other variable changes', () => {
    const baseArguments = [
      {httpPort: 8080, httpsPort: 8443},
      '/run/requests.log',
      '/run/downloads-tls.log',
      '/run/downloads/downloads-certificate.pem',
    ] as const;
    deepStrictEqual(
      downloadVariables(...baseArguments, undefined, undefined, '172.17.0.1'),
      {
        ...downloadVariables(...baseArguments),
        HARNESS_DOWNLOADS_BRIDGE: 'http://172.17.0.1:8080',
      },
    );
  });

  it('tooling-200: a Windows path is carried with forward slashes, and a path that has none is unchanged', () => {
    deepStrictEqual(
      [
        forwardSlashes('D:\\a\\run\\downloads\\requests.log'),
        forwardSlashes('/run/requests.log'),
      ],
      ['D:/a/run/downloads/requests.log', '/run/requests.log'],
    );
  });

  it('tooling-27: the harness host gets both names at the bridge gateway', () => {
    deepStrictEqual(downloadHostArguments(), [
      '--add-host',
      'downloads:host-gateway',
      '--add-host',
      'update.code.visualstudio.com:host-gateway',
    ]);
  });

  it('tooling-116: a container address other than host-gateway names the download host there', () => {
    deepStrictEqual(downloadHostArguments('192.168.5.2'), [
      '--add-host',
      'downloads:192.168.5.2',
      '--add-host',
      'update.code.visualstudio.com:192.168.5.2',
    ]);
  });

  /** A command runner that answers each program from `answers` and records what it was asked. */
  function answering(
    answers: Readonly<Record<string, CommandResult>>,
    asked: string[][],
  ): (program: string, programArguments: readonly string[]) => CommandResult {
    return (program, programArguments) => {
      asked.push([program, ...programArguments]);
      return answers[program] ?? {status: 1, stdout: '', stderr: 'unexpected'};
    };
  }

  it('tooling-116: on Linux the download host listens on the loopback and the bridge gateway, reached as host-gateway', () => {
    const asked: string[][] = [];
    deepStrictEqual(
      [
        clientReachOf(
          'linux',
          answering(
            {docker: {status: 0, stdout: '172.17.0.1\n', stderr: ''}},
            asked,
          ),
        ),
        asked.map(each => each[0]),
      ],
      [
        {
          listen: ['127.0.0.1', '172.17.0.1'],
          containerAddress: 'host-gateway',
          containerNumber: '172.17.0.1',
        },
        ['docker'],
      ],
    );
  });

  it('tooling-116: with colima on macOS it listens on the loopback only, reached at the address lima gives host.lima.internal', () => {
    const asked: string[][] = [];
    deepStrictEqual(
      [
        clientReachOf(
          'darwin',
          answering(
            {
              docker: {
                status: 0,
                stdout:
                  '192.168.5.2       host.lima.internal  host.lima.internal\n',
                stderr: '',
              },
            },
            asked,
          ),
        ),
        asked[0]?.slice(-3),
      ],
      [
        {
          listen: ['127.0.0.1'],
          containerAddress: '192.168.5.2',
          containerNumber: '192.168.5.2',
        },
        ['getent', 'hosts', 'host.lima.internal'],
      ],
    );
  });

  it("tooling-116, #3172: with Docker in WSL2 it listens on the loopback and the distro's gateway, the Windows side's WSL adapter, reached there, and names it as the distro's address", () => {
    const asked: string[][] = [];
    deepStrictEqual(
      [
        clientReachOf(
          'win32',
          answering(
            {
              docker: {status: 0, stdout: 'Ubuntu 24.04.3 LTS\n', stderr: ''},
              'wsl.exe': {
                status: 0,
                stdout: 'default via 172.29.32.1 dev eth0 proto kernel\n',
                stderr: '',
              },
            },
            asked,
          ),
        ),
        asked,
      ],
      [
        {
          listen: ['127.0.0.1', '172.29.32.1'],
          containerAddress: '172.29.32.1',
          distroAddress: '172.29.32.1',
          containerNumber: '172.29.32.1',
        },
        [
          ['docker', 'info', '--format', '{{.OperatingSystem}}'],
          ['wsl.exe', '-e', 'ip', '-4', 'route', 'show', 'default'],
        ],
      ],
    );
  });

  it("#3172: with Docker Desktop's engine on Windows it listens on the loopback only, reached as host-gateway, and asks WSL nothing", () => {
    const asked: string[][] = [];
    deepStrictEqual(
      [
        clientReachOf(
          'win32',
          answering(
            {docker: {status: 0, stdout: 'Docker Desktop\n', stderr: ''}},
            asked,
          ),
        ),
        asked,
      ],
      [
        {listen: ['127.0.0.1'], containerAddress: 'host-gateway'},
        [['docker', 'info', '--format', '{{.OperatingSystem}}']],
      ],
    );
  });

  it('#3172: a real engine reports its operating system in the format the Desktop check reads', function () {
    // A real daemon's first calls can take seconds on a busy hosted runner, past mocha's 10 s.
    this.timeout(60_000);
    const system = runCommand('docker', [
      'info',
      '--format',
      ENGINE_SYSTEM_FORMAT,
    ]);
    if (system.status !== 0) {
      this.skip();
    }
    deepStrictEqual(
      [system.stdout.trim() !== '', system.stdout.includes('{{')],
      [true, false],
    );
  });

  /** The message `action` throws, or `undefined` when it returns. */
  function thrownMessage(action: () => unknown): string | undefined {
    try {
      action();
      return undefined;
    } catch (caught) {
      return caught instanceof Error ? caught.message : String(caught);
    }
  }

  it('tooling-116: a lima lookup that names no address, and a distro with no default route, stop the run with what they printed', () => {
    deepStrictEqual(
      [
        thrownMessage(() =>
          clientReachOf(
            'darwin',
            answering({docker: {status: 0, stdout: '\n', stderr: ''}}, []),
          ),
        ),
        thrownMessage(() =>
          clientReachOf(
            'win32',
            answering({'wsl.exe': {status: 0, stdout: '', stderr: ''}}, []),
          ),
        ),
      ],
      [
        'the engine\'s containers do not resolve host.lima.internal to an address (got "")',
        'the WSL distro has no IPv4 default route to the Windows host (got "")',
      ],
    );
  });

  it("tooling-27: the bridge gateway is read from Docker's bridge network", () => {
    const asked: string[][] = [];
    const gateway = bridgeGateway(
      (program, programArguments): CommandResult => {
        asked.push([program, ...programArguments]);
        return {status: 0, stdout: '172.17.0.1\n', stderr: ''};
      },
    );
    deepStrictEqual(
      [gateway, asked],
      [
        '172.17.0.1',
        [
          [
            'docker',
            'network',
            'inspect',
            'bridge',
            '--format',
            '{{(index .IPAM.Config 0).Gateway}}',
          ],
        ],
      ],
    );
  });
});

describeHostScriptRuns(
  'the update service pin on the harness host (card tooling-99)',
  () => {
    const HOSTS =
      '127.0.0.1\tlocalhost\n' +
      '172.17.0.1\tdownloads\n' +
      '172.17.0.1\tupdate.code.visualstudio.com\n' +
      '10.0.0.9\tmirror.update.code.visualstudio.com\n';

    /** A hosts file of its own with `text`, in a folder the row removes. */
    function hostsFile(text: string): {file: string; remove: () => void} {
      const folder = mkdtempSync(path.join(tmpdir(), 'update-pin-'));
      const file = path.join(folder, 'hosts');
      writeFileSync(file, text);
      return {
        file,
        remove: () => {
          rmSync(folder, {recursive: true, force: true});
        },
      };
    }

    /** The exit status of `script` in `sh -c`. */
    function shell(script: string): number | null {
      return spawnSync('sh', ['-c', script]).status;
    }

    it('unpinning drops the service’s own line in place and keeps the others, and pinning puts it back', () => {
      const {file, remove} = hostsFile(HOSTS);
      try {
        const inode = statSync(file).ino;
        const unpinned = shell(updateServicePinCommand(false, file));
        const afterUnpin = readFileSync(file, 'utf8');
        const kept = readFileSync(`${file}.update-service`, 'utf8');
        const pinned = shell(updateServicePinCommand(true, file));
        deepStrictEqual(
          [
            unpinned,
            afterUnpin,
            kept,
            pinned,
            readFileSync(file, 'utf8')
              .split('\n')
              .filter(line => line !== '')
              .sort(),
            existsSync(`${file}.update-service`),
            existsSync(`${file}.next`),
            statSync(file).ino,
          ],
          [
            0,
            '127.0.0.1\tlocalhost\n' +
              '172.17.0.1\tdownloads\n' +
              '10.0.0.9\tmirror.update.code.visualstudio.com\n',
            '172.17.0.1\tupdate.code.visualstudio.com\n',
            0,
            HOSTS.split('\n')
              .filter(line => line !== '')
              .sort(),
            false,
            false,
            inode,
          ],
        );
      } finally {
        remove();
      }
    });

    it('unpinning a hosts file with no line for the service fails and leaves the file as it was', () => {
      const {file, remove} = hostsFile('127.0.0.1\tlocalhost\n');
      try {
        deepStrictEqual(
          [
            shell(updateServicePinCommand(false, file)) !== 0,
            readFileSync(file, 'utf8'),
          ],
          [true, '127.0.0.1\tlocalhost\n'],
        );
      } finally {
        remove();
      }
    });

    it('#5736: pinning twice adds the line once, in place, and unpinning takes it out and keeps the others', () => {
      const {file, remove} = hostsFile('127.0.0.1 localhost\n10.0.0.1 other\n');
      try {
        const inode = statSync(file).ino;
        const statuses = [
          shell(downloadsNamePinCommand(true, file)),
          shell(downloadsNamePinCommand(true, file)),
        ];
        const pinned = readFileSync(file, 'utf8');
        statuses.push(shell(downloadsNamePinCommand(false, file)));
        deepStrictEqual(
          [
            statuses,
            pinned,
            readFileSync(file, 'utf8'),
            existsSync(`${file}.next`),
            statSync(file).ino,
          ],
          [
            [0, 0, 0],
            `127.0.0.1 localhost\n10.0.0.1 other\n${DOWNLOADS_LOOPBACK_LINE}\n`,
            '127.0.0.1 localhost\n10.0.0.1 other\n',
            false,
            inode,
          ],
        );
      } finally {
        remove();
      }
    });
  },
);

describe('the update service pin text (card tooling-99)', () => {
  it('pins /etc/hosts when no file is named', () => {
    deepStrictEqual(
      updateServicePinCommand(true),
      'cat /etc/hosts.update-service >> /etc/hosts && rm /etc/hosts.update-service',
    );
  });
});

describe('the pin of the download host’s name on the runner (card #5736)', () => {
  it('#5736: a failure of the body undoes the change before it is thrown again, and a body that succeeds leaves it', async () => {
    const calls: string[] = [];
    function undo(): Promise<void> {
      calls.push('undo');
      return Promise.resolve();
    }
    const result = await undoneOnFailure(undo, () => Promise.resolve('done'));
    const failure = await undoneOnFailure(undo, () =>
      Promise.reject(new Error('the sshd did not start')),
    ).catch((error: unknown) => String(error));
    deepStrictEqual(
      [result, failure, calls],
      ['done', 'Error: the sshd did not start', ['undo']],
    );
  });
});
