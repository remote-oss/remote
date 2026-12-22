import {createHash} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {deepStrictEqual, rejects, throws} from 'node:assert';
import {privateAssetDownload} from './acceptance.ts';
import {cliArchivesFolderOf} from './acceptance-downloads.ts';
import {
  type FetchDependencies,
  fetchCliArchives,
  partsMarked,
  serverCliArchive,
  serverCliDownload,
} from './fetch-cli-archives.ts';
import {REPOSITORY_ROOT} from './repository.ts';

const BYTES = Uint8Array.of(1, 2, 3);
const DIGEST = createHash('sha256').update(BYTES).digest('hex');

/** The dependencies of a fetch into a fresh cache, with one CLI archive pinned for Alpine and the addresses asked. */
function fresh(
  answer: (address: string, token: string | undefined) => Promise<Uint8Array>,
) {
  const asked: string[] = [];
  const dependencies: FetchDependencies = {
    download: (address, token) => {
      asked.push(address);
      return answer(address, token);
    },
    writeFile: writeFileSync,
    architecture: 'x64',
    pins: {'alpine-x64': {assetId: 7, sha256: DIGEST}},
    cacheFolder: mkdtempSync(path.join(tmpdir(), 'fetch-cli-archives-')),
  };
  return {asked, dependencies};
}

describe('fetch-cli-archives', () => {
  it('fetches nothing when no chosen launch starts the CLI-source editor', async () => {
    const {asked, dependencies} = fresh(() => Promise.resolve(BYTES));
    deepStrictEqual(
      [
        await fetchCliArchives(
          REPOSITORY_ROOT,
          ['--launches', 'local'],
          'token',
          dependencies,
        ),
        asked,
      ],
      [
        [
          'no chosen launch starts the CLI-source editor, so no CLI archive is fetched',
        ],
        [],
      ],
    );
  });

  it('fetches the pinned archives of the served platforms with the token when a chosen launch starts the CLI-source editor, and keeps them on a second run', async () => {
    const tokens: Array<string | undefined> = [];
    const {asked, dependencies} = fresh((address, token) => {
      tokens.push(token);
      return Promise.resolve(BYTES);
    });
    const first = await fetchCliArchives(
      REPOSITORY_ROOT,
      ['--launches', 'cli-path'],
      'token',
      dependencies,
    );
    const second = await fetchCliArchives(
      REPOSITORY_ROOT,
      ['--launches', 'cli-path'],
      'token',
      dependencies,
    );
    deepStrictEqual(
      [
        first,
        second,
        asked,
        tokens,
        [
          ...readFileSync(
            path.join(
              String(dependencies.cacheFolder),
              'cli-alpine-x64.tar.gz',
            ),
          ),
        ],
      ],
      [
        [
          'alpine-x64: cli-alpine-x64.tar.gz matches its pin',
          'linux-x64: no CLI archive is pinned',
        ],
        [
          'alpine-x64: cli-alpine-x64.tar.gz matches its pin',
          'linux-x64: no CLI archive is pinned',
        ],
        [
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/7',
        ],
        ['token'],
        [1, 2, 3],
      ],
    );
  });

  it('fails naming the variable when the token is missing', async () => {
    const {dependencies} = fresh((address, token) =>
      privateAssetDownload(address, token, () =>
        Promise.reject(new Error('no fetch without a token')),
      ),
    );
    await rejects(
      fetchCliArchives(
        REPOSITORY_ROOT,
        ['--launches', 'cli-path'],
        undefined,
        dependencies,
      ),
      {
        message:
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/7: the CLI archives need REMOTE_OSS_CLI_ARCHIVES_TOKEN, a token that may read remote-oss/cli-archives',
      },
    );
  });

  it('fails when a fetched archive does not match its pin', async () => {
    const {dependencies} = fresh(() => Promise.resolve(Uint8Array.of(9)));
    await rejects(
      fetchCliArchives(
        REPOSITORY_ROOT,
        ['--launches', 'cli-path'],
        'token',
        dependencies,
      ),
      {message: 'the CLI archive download does not match its checksum'},
    );
  });

  it('fails on an entry that names nothing known', async () => {
    const {dependencies} = fresh(() => Promise.resolve(BYTES));
    await rejects(
      fetchCliArchives(
        REPOSITORY_ROOT,
        ['--launches', 'no-such-launch'],
        'token',
        dependencies,
      ),
      /no-such-launch/u,
    );
  });

  it('fails on an empty --launches with the usage', async () => {
    const {dependencies} = fresh(() => Promise.resolve(BYTES));
    await rejects(
      fetchCliArchives(
        REPOSITORY_ROOT,
        ['--launches', ''],
        'token',
        dependencies,
      ),
      {
        message:
          'usage: node tools/fetch-cli-archives.ts --launches <entries> | --mark-parts | --server-cli',
      },
    );
  });

  it('marks a part whose launches start the CLI-source editor, and no other, whatever the entry form', () => {
    deepStrictEqual(
      partsMarked(REPOSITORY_ROOT, [
        {name: 'cli', launches: 'cli-path', minutes: 30},
        {name: 'mixed', launches: 'local,cli-path', minutes: 30},
        {name: 'plain', launches: 'local,remote', minutes: 30},
        {
          name: 'files',
          launches: 'windows:kill.test.ts,terminal-login',
          minutes: 45,
        },
      ]).map(part => [part.name, part.cliArchives]),
      [
        ['cli', true],
        ['mixed', true],
        ['plain', false],
        ['files', false],
      ],
    );
  });

  it('marks each part with what its launches need, from their definitions and never their labels, whatever the entry form', () => {
    const rows: Array<[string, boolean, boolean, boolean, boolean]> = [
      // launches, needsDocker, pinnedExtensions, podman, pinnedSshClient
      ['tools-selection', true, true, false, false],
      ['tools-removed', true, true, false, false],
      ['tools-stopped', true, true, false, false],
      ['tools-restricted', true, true, false, false],
      ['ssh-first-clone', true, false, false, false],
      ['extensionpack', true, false, false, false],
      ['extensionpack-german', true, false, false, false],
      ['extensionpack-lp-de', true, false, false, false],
      ['extensionpack-lp-hu', true, false, false, false],
      ['containers-a', true, false, false, false],
      ['containers-k8s', true, false, false, false],
      ['containers-tools', true, true, false, false],
      ['containers-podman', true, false, true, false],
      ['ssh-newclient', false, false, false, true],
      ['ssh-newclient-pickers', false, false, false, true],
      ['local,remote', false, false, false, false],
      ['tools-removed:removed.test.ts', true, true, false, false],
      ['local,containers-podman', true, false, true, false],
      ['@containers', true, true, true, false],
      ['@ssh', false, false, false, true],
    ];
    deepStrictEqual(
      partsMarked(
        REPOSITORY_ROOT,
        rows.map(([launches]) => ({name: launches, launches, minutes: 30})),
      ).map(part => [
        part.launches,
        part.needsDocker,
        part.pinnedExtensions,
        part.podman,
        part.pinnedSshClient,
      ]),
      rows,
    );
  });

  it("no condition of ci.yml's or acceptance-launches.yml's reads the text of a part's launches", () => {
    deepStrictEqual(
      ['ci.yml', 'acceptance-launches.yml'].flatMap(name =>
        readFileSync(
          path.join(REPOSITORY_ROOT, '.github', 'workflows', name),
          'utf8',
        )
          .split('\n')
          .filter(line =>
            /contains\(matrix\.part\.launches|\.launches \| contains\(/u.test(
              line,
            ),
          )
          .map(line => `${name}: ${line.trim()}`),
      ),
      [],
    );
  });

  it('marking fails on a part whose launches name nothing known', () => {
    throws(
      () =>
        partsMarked(REPOSITORY_ROOT, [
          {name: 'odd', launches: 'no-such-launch', minutes: 30},
        ]),
      /no-such-launch/u,
    );
  });
});

describe('HARNESS_CLI_ARCHIVES_DIR (card #3900)', () => {
  const created: string[] = [];

  afterEach(() => {
    for (const folder of created.splice(0)) {
      chmodSync(folder, 0o755);
      rmSync(folder, {recursive: true, force: true});
    }
  });

  /**
   * A folder holding `files` that this user cannot write: the files 0444 in a folder 0555. On Windows the modes give no
   * read-only folder, so the rows that need one are the clean Windows target's own.
   */
  function readOnlyFolder(
    context: Mocha.Context,
    files: Record<string, Uint8Array>,
  ): string {
    if (process.platform === 'win32') {
      context.skip();
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'cli-archives-dir-'));
    created.push(folder);
    for (const [name, bytes] of Object.entries(files)) {
      writeFileSync(path.join(folder, name), bytes);
      chmodSync(path.join(folder, name), 0o444);
    }
    chmodSync(folder, 0o555);
    return folder;
  }

  /** What a fetch from `archivesFolder` gives: the lines, or the failure's message, and the downloads it asked for. */
  async function fetchedFrom(
    archivesFolder: string,
    token: string | undefined,
  ) {
    const {asked, dependencies} = fresh(() => Promise.resolve(BYTES));
    const outcome = await fetchCliArchives(
      REPOSITORY_ROOT,
      ['--launches', 'cli-path'],
      token,
      {...dependencies, archivesFolder},
    ).then(
      lines => lines,
      (caught: unknown) =>
        caught instanceof Error ? caught.message : String(caught),
    );
    return {outcome, asked, cache: String(dependencies.cacheFolder)};
  }

  it('a pinned archive with the right sha256 runs without the token, copied into the run, and nothing is downloaded', function () {
    const folder = readOnlyFolder(this, {'cli-alpine-x64.tar.gz': BYTES});
    return fetchedFrom(folder, undefined).then(({outcome, asked, cache}) => {
      deepStrictEqual(
        [
          outcome,
          asked,
          [...readFileSync(path.join(cache, 'cli-alpine-x64.tar.gz'))],
        ],
        [
          [
            'alpine-x64: cli-alpine-x64.tar.gz matches its pin',
            'linux-x64: no CLI archive is pinned',
          ],
          [],
          [1, 2, 3],
        ],
      );
    });
  });

  it('a pinned archive with a wrong sha256 refuses the run naming the file, and leaves no copy', function () {
    const folder = readOnlyFolder(this, {
      'cli-alpine-x64.tar.gz': Uint8Array.of(9),
    });
    return fetchedFrom(folder, 'token').then(({outcome, asked, cache}) => {
      deepStrictEqual(
        [outcome, asked, existsSync(path.join(cache, 'cli-alpine-x64.tar.gz'))],
        [
          `${path.join(folder, 'cli-alpine-x64.tar.gz')}: the pinned CLI archive does not match its sha256`,
          [],
          false,
        ],
      );
    });
  });

  it('the sha256 is checked at every use: a file swapped between two runs is refused, and a copy kept from the first is not trusted', function () {
    const folder = readOnlyFolder(this, {'cli-alpine-x64.tar.gz': BYTES});
    const file = path.join(folder, 'cli-alpine-x64.tar.gz');
    const {dependencies} = fresh(() => Promise.resolve(BYTES));
    function fetchAgain(): Promise<string> {
      return fetchCliArchives(
        REPOSITORY_ROOT,
        ['--launches', 'cli-path'],
        undefined,
        {...dependencies, archivesFolder: folder},
      ).then(
        () => 'ok',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
    }
    return fetchAgain().then(async first => {
      chmodSync(folder, 0o755);
      chmodSync(file, 0o644);
      writeFileSync(file, Uint8Array.of(7, 7));
      chmodSync(file, 0o444);
      chmodSync(folder, 0o555);
      deepStrictEqual(
        [first, await fetchAgain()],
        ['ok', `${file}: the pinned CLI archive does not match its sha256`],
      );
    });
  });

  it('a missing pinned archive refuses the run naming the file, with no token asked for', function () {
    const folder = readOnlyFolder(this, {});
    return fetchedFrom(folder, undefined).then(({outcome, asked}) => {
      deepStrictEqual(
        [outcome, asked],
        [
          `${path.join(folder, 'cli-alpine-x64.tar.gz')}: the pinned CLI archive is missing from HARNESS_CLI_ARCHIVES_DIR`,
          [],
        ],
      );
    });
  });

  it('only the pinned names are read: another file of the folder is not', function () {
    const folder = readOnlyFolder(this, {
      'cli-alpine-x64.tar.gz': BYTES,
      'cli-linux-x64.tar.gz': Uint8Array.of(0),
      'other.bin': Uint8Array.of(0),
    });
    return fetchedFrom(folder, undefined).then(({outcome}) => {
      deepStrictEqual(outcome, [
        'alpine-x64: cli-alpine-x64.tar.gz matches its pin',
        'linux-x64: no CLI archive is pinned',
      ]);
    });
  });

  it('a pinned archive this user can write is refused naming the file', function () {
    const folder = readOnlyFolder(this, {'cli-alpine-x64.tar.gz': BYTES});
    const file = path.join(folder, 'cli-alpine-x64.tar.gz');
    chmodSync(file, 0o644);
    return fetchedFrom(folder, undefined).then(({outcome}) => {
      deepStrictEqual(
        outcome,
        `${file}: the pinned CLI archive is writable by this user`,
      );
    });
  });

  it('the server CLI archive is copied from the folder with no token and no download, and its line names the copy', function () {
    const folder = readOnlyFolder(this, {'cli-alpine-x64.tar.gz': BYTES});
    const {asked, dependencies} = fresh(() => Promise.resolve(BYTES));
    return serverCliArchive(REPOSITORY_ROOT, {}, undefined, {
      ...dependencies,
      archivesFolder: folder,
    }).then(line => {
      deepStrictEqual(
        [line, asked],
        [
          `REMOTE_OSS_CLI_ARCHIVE=${path.join(String(dependencies.cacheFolder), 'cli-alpine-x64.tar.gz')}`,
          [],
        ],
      );
    });
  });

  it('the variable names the folder, and nothing when it is unset or empty', function () {
    const folder = readOnlyFolder(this, {});
    deepStrictEqual(
      [
        cliArchivesFolderOf({HARNESS_CLI_ARCHIVES_DIR: folder}),
        cliArchivesFolderOf({}),
        cliArchivesFolderOf({HARNESS_CLI_ARCHIVES_DIR: ''}),
      ],
      [folder, undefined, undefined],
    );
  });

  it('a folder this user can write is refused naming it, and the probe leaves nothing in it', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'cli-archives-dir-'));
    created.push(folder);
    let message = 'accepted';
    try {
      cliArchivesFolderOf({HARNESS_CLI_ARCHIVES_DIR: folder});
    } catch (caught) {
      message = caught instanceof Error ? caught.message : String(caught);
    }
    deepStrictEqual(
      [message, readdirSync(folder)],
      [
        `HARNESS_CLI_ARCHIVES_DIR=${folder}: the folder is writable by this user, which would make the pins moot`,
        [],
      ],
    );
  });

  it('the variable together with CI or GITHUB_ACTIONS is refused, and a path that is not an absolute folder is refused', function () {
    const folder = readOnlyFolder(this, {});
    const file = path.join(folder, 'file');
    const relative = path.relative(process.cwd(), folder);
    const messages = [
      {HARNESS_CLI_ARCHIVES_DIR: folder, CI: 'true'},
      {HARNESS_CLI_ARCHIVES_DIR: folder, GITHUB_ACTIONS: 'true'},
      {HARNESS_CLI_ARCHIVES_DIR: 'relative/folder'},
      {HARNESS_CLI_ARCHIVES_DIR: relative},
      {HARNESS_CLI_ARCHIVES_DIR: file},
    ].map(environment => {
      try {
        cliArchivesFolderOf(environment);
        return 'accepted';
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    });
    deepStrictEqual(messages, [
      'HARNESS_CLI_ARCHIVES_DIR is set on an Actions run: the CLI archives come from their repository there',
      'HARNESS_CLI_ARCHIVES_DIR is set on an Actions run: the CLI archives come from their repository there',
      'HARNESS_CLI_ARCHIVES_DIR=relative/folder: not the absolute path of a folder',
      `HARNESS_CLI_ARCHIVES_DIR=${relative}: not the absolute path of a folder`,
      `HARNESS_CLI_ARCHIVES_DIR=${file}: not the absolute path of a folder`,
    ]);
  });
});

describe('serverCliArchive (card #4736)', () => {
  /** The pins of the platforms the rows ask for, all of the bytes `BYTES`. */
  const PINS = {
    'alpine-x64': {assetId: 7, sha256: DIGEST},
    'linux-x64': {assetId: 8, sha256: DIGEST},
    'linux-arm64': {assetId: 9, sha256: DIGEST},
  };

  it('with no host base on x64 it fetches the Alpine archive with the token, and the line names the cached file alone', async () => {
    const {asked, dependencies} = fresh(() => Promise.resolve(BYTES));
    deepStrictEqual(
      [
        await serverCliArchive(REPOSITORY_ROOT, {}, 'token', {
          ...dependencies,
          pins: PINS,
        }),
        asked,
      ],
      [
        `REMOTE_OSS_CLI_ARCHIVE=${path.join(String(dependencies.cacheFolder), 'cli-alpine-x64.tar.gz')}`,
        [
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/7',
        ],
      ],
    );
  });

  it('on Ubuntu 26.04 and arm64 it takes the glibc archive of that architecture', async () => {
    const {asked, dependencies} = fresh(() => Promise.resolve(BYTES));
    deepStrictEqual(
      [
        await serverCliArchive(
          REPOSITORY_ROOT,
          {HARNESS_HOST_BASE: 'ubuntu-26.04'},
          'token',
          {...dependencies, architecture: 'arm64', pins: PINS},
        ),
        asked,
      ],
      [
        `REMOTE_OSS_CLI_ARCHIVE=${path.join(String(dependencies.cacheFolder), 'cli-linux-arm64.tar.gz')}`,
        [
          'https://api.github.com/repos/remote-oss/cli-archives/releases/assets/9',
        ],
      ],
    );
  });

  it('every glibc base takes the linux archive and the Alpine base the alpine one', async () => {
    const lines: string[] = [];
    for (const base of [
      'alpine',
      'ubuntu-26.04',
      'ubuntu-18.04',
      'debian-12',
    ]) {
      const {dependencies} = fresh(() => Promise.resolve(BYTES));
      lines.push(
        path.basename(
          (
            await serverCliArchive(
              REPOSITORY_ROOT,
              {HARNESS_HOST_BASE: base},
              'token',
              {...dependencies, pins: PINS},
            )
          ).replace('REMOTE_OSS_CLI_ARCHIVE=', ''),
        ),
      );
    }
    deepStrictEqual(lines, [
      'cli-alpine-x64.tar.gz',
      'cli-linux-x64.tar.gz',
      'cli-linux-x64.tar.gz',
      'cli-linux-x64.tar.gz',
    ]);
  });

  it('a failed first try is reported on stderr, so that stdout holds nothing before the line', async () => {
    const answers = [new Response('busy', {status: 500}), new Response(BYTES)];
    const {dependencies} = fresh(() => Promise.resolve(BYTES));
    const written: Record<'log' | 'error', unknown[][]> = {log: [], error: []};
    const {log, error} = console;
    console.log = (...parts: unknown[]) => written.log.push(parts);
    console.error = (...parts: unknown[]) => written.error.push(parts);
    const line = await (async () => {
      try {
        return await serverCliArchive(REPOSITORY_ROOT, {}, 'token', {
          ...dependencies,
          pins: PINS,
          download: serverCliDownload(
            () => Promise.resolve(answers.shift() ?? new Response(BYTES)),
            () => Promise.resolve(),
          ),
        });
      } finally {
        console.log = log;
        console.error = error;
      }
    })();
    deepStrictEqual(
      [line.startsWith('REMOTE_OSS_CLI_ARCHIVE='), written.log, written.error],
      [
        true,
        [],
        [
          [
            'acceptance: https://api.github.com/repos/remote-oss/cli-archives/releases/assets/7: 500; try 2 in 5 s',
          ],
        ],
      ],
    );
  });

  it('fails naming the platform when no archive is pinned for it', async () => {
    const {dependencies} = fresh(() => Promise.resolve(BYTES));
    await rejects(
      serverCliArchive(
        REPOSITORY_ROOT,
        {HARNESS_HOST_BASE: 'debian-12'},
        'token',
        dependencies,
      ),
      {message: 'no CLI archive is pinned for linux-x64'},
    );
  });

  it('fails when the fetched archive does not match its pin', async () => {
    const {dependencies} = fresh(() => Promise.resolve(Uint8Array.of(9)));
    await rejects(
      serverCliArchive(REPOSITORY_ROOT, {}, 'token', dependencies),
      {message: 'the CLI archive download does not match its checksum'},
    );
  });
});
