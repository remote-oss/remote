import {deepStrictEqual, rejects} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync, verify} from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {describeHostScriptRuns} from '../platform-scope.ts';
import {forkReadme} from './readme.ts';
import {type Call, recordingFetch, STAND_IN_API} from './recording-fetch.ts';
import {
  appJwt,
  appSession,
  basicCredential,
  failedReport,
  gitEnvironment,
  maskerOf,
  runSync,
  type Failure,
  type SyncContext,
  syncFork,
  tokenRequest,
} from './sync.ts';

const {privateKey: PRIVATE_KEY, publicKey: PUBLIC_KEY} = generateKeyPairSync(
  'rsa',
  {
    modulusLength: 2048,
    privateKeyEncoding: {type: 'pkcs1', format: 'pem'},
    publicKeyEncoding: {type: 'spki', format: 'pem'},
  },
);

const APP_ID = '6051823';

const TOKEN = 'ghs_stand-in-installation-token-1234';

/** The time of a run, in seconds since the epoch. */
const RUN_SECONDS = 1_800_000_000;

const AUTHOR = {
  name: 'remote-oss-sample-sync[bot]',
  email: '4242+remote-oss-sample-sync[bot]@users.noreply.github.com',
};

/** Upstream's README of the stand-in samples: CRLF, with each kind of line and link the rules change. */
const UPSTREAM_README = [
  '# Try Out Development Containers: Go',
  '',
  '[![Open](https://img.shields.io/static/v1?label=Dev%20Containers&message=Open)](vscode://ms-vscode-remote.remote-containers/cloneInVolume?url=x)',
  '',
  'Read the [guide](https://aka.ms/vscode-remote/containers/getting-started).',
  '',
  '## Things to try',
  '',
  'Run the sample.',
  '',
].join('\r\n');

/** The forks' line-end attributes, as seven of the eight have them. */
const ATTRIBUTES = '* text=auto eol=lf\n';

/** Runs git for a fixture in `folder`, with no configuration of the machine's; a failure throws. */
function fixtureGit(
  folder: string,
  gitArguments: readonly string[],
  input?: string,
): string {
  const ended = spawnSync('git', gitArguments, {
    cwd: folder,
    input,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: folder,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.com',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.com',
    },
  });
  if (ended.status !== 0) {
    throw new Error(`git ${gitArguments.join(' ')}: ${ended.stderr}`);
  }
  return ended.stdout.trim();
}

/** A `data` command of `git fast-import`: the text's length in bytes, then the text. */
function dataOf(text: string): string {
  return `data ${String(Buffer.byteLength(text))}\n${text}`;
}

/** The machine's git, which the stand-in git hands each command to. */
const MACHINE_GIT = spawnSync('sh', ['-c', 'command -v git'], {
  encoding: 'utf8',
}).stdout.trim();

/** Shell lines for the stand-in git that refuse the git command `command`, as git refuses one. */
function refusing(command: string): string {
  return `if [ "$1" = ${command} ]; then echo 'fatal: the stand-in refuses ${command}' >&2; exit 128; fi`;
}

/**
 * Runs `body` with a stand-in git first on PATH: it runs the shell lines `prelude`, which see git's words as "$@", then
 * hands the command to the machine's git.
 */
async function withStandInGit<Result>(
  prelude: string,
  body: () => Promise<Result>,
): Promise<Result> {
  const standIn = mkdtempSync(path.join(tmpdir(), 'sample-forks-git-'));
  writeFileSync(
    path.join(standIn, 'git'),
    `#!/bin/sh\n${prelude}\nexec '${MACHINE_GIT}' "$@"\n`,
  );
  chmodSync(path.join(standIn, 'git'), 0o755);
  const machinePath = process.env.PATH;
  process.env.PATH = `${standIn}:${machinePath ?? ''}`;
  try {
    return await body();
  } finally {
    process.env.PATH = machinePath;
    rmSync(standIn, {recursive: true, force: true});
  }
}

/** The stand-in server's repositories of the samples, in a folder of their own. */
class Server {
  readonly folder = mkdtempSync(path.join(tmpdir(), 'sample-forks-server-'));
  readonly url = `file://${this.folder}`;

  /** The bare repository of `owner`'s sample `language`. */
  repository(owner: string, language: string): string {
    return path.join(this.folder, owner, `vscode-remote-try-${language}`);
  }

  /**
   * Commits `files`, byte for byte, on main of the bare repository `bare`, and gives the new head. One `git fast-import`
   * makes the commit: a machine that starts a process slowly (Windows) pays for one, not for a clone and a push.
   */
  commit(bare: string, files: Readonly<Record<string, string>>): string {
    const hasMain =
      spawnSync('git', [
        '--git-dir',
        bare,
        'rev-parse',
        '--verify',
        '--quiet',
        'main',
      ]).status === 0;
    const message = `commit ${Object.keys(files).join(', ')}`;
    const stream = [
      'commit refs/heads/main',
      `committer Fixture <fixture@example.com> ${String(Math.floor(Date.now() / 1000))} +0000`,
      dataOf(`${message}\n`),
      ...(hasMain ? ['from refs/heads/main^0'] : []),
      ...Object.entries(files).map(
        ([name, text]) => `M 100644 inline ${name}\n${dataOf(text)}`,
      ),
      '',
    ].join('\n');
    fixtureGit(
      this.folder,
      ['--git-dir', bare, 'fast-import', '--quiet'],
      stream,
    );
    return this.head(bare);
  }

  /** A new bare repository at `bare`. */
  create(bare: string): void {
    fixtureGit(this.folder, [
      'init',
      '--quiet',
      '--bare',
      '--initial-branch',
      'main',
      bare,
    ]);
  }

  /**
   * The sample `language` as the forks were made: upstream with `files`, and the fork, a clone of it, with one commit
   * that sets its README by the rules.
   */
  sample(language: string, files: Readonly<Record<string, string>>): void {
    const upstream = this.repository('microsoft', language);
    this.create(upstream);
    this.commit(upstream, files);
    fixtureGit(this.folder, [
      'clone',
      '--quiet',
      '--bare',
      upstream,
      this.repository('remote-oss', language),
    ]);
    this.commit(this.repository('remote-oss', language), {
      'README.md': forkReadme(language, files['README.md'] ?? ''),
    });
  }

  /** What GitHub's merge-upstream does when it merges cleanly: upstream's main merged into the fork's. */
  mergeUpstream(language: string): void {
    const work = mkdtempSync(path.join(this.folder, 'work-'));
    fixtureGit(work, [
      'clone',
      '--quiet',
      this.repository('remote-oss', language),
      '.',
    ]);
    fixtureGit(work, [
      'fetch',
      '--quiet',
      this.repository('microsoft', language),
      'main',
    ]);
    fixtureGit(work, [
      'merge',
      '--quiet',
      '--no-ff',
      '-m',
      'Merge upstream',
      'FETCH_HEAD',
    ]);
    fixtureGit(work, ['push', '--quiet', 'origin', 'HEAD:main']);
    rmSync(work, {recursive: true, force: true});
  }

  /** The head of main in the bare repository `bare`. */
  head(bare: string): string {
    return fixtureGit(this.folder, ['--git-dir', bare, 'rev-parse', 'main']);
  }

  /** The bytes of `name` at main in `owner`'s repository of `language`, as text. */
  file(owner: string, language: string, name: string): string {
    return spawnSync(
      'git',
      ['--git-dir', this.repository(owner, language), 'show', `main:${name}`],
      {encoding: 'utf8'},
    ).stdout;
  }

  /** The parents of the head of main in the fork of `language`. */
  parents(language: string): string[] {
    return fixtureGit(this.folder, [
      '--git-dir',
      this.repository('remote-oss', language),
      'rev-parse',
      'main^@',
    ]).split('\n');
  }

  remove(): void {
    rmSync(this.folder, {recursive: true, force: true});
  }
}

/** GitHub's answers to the App's calls, then `mergeAnswer` to each merge-upstream. */
function appAnswers(
  mergeAnswer: [number, unknown],
): (call: Call) => [number, unknown] {
  return call => {
    const answers: Record<string, [number, unknown]> = {
      'GET /app': [200, {slug: 'remote-oss-sample-sync'}],
      'GET /repos/remote-oss/vscode-remote-try-cpp/installation': [
        200,
        {id: 188856374},
      ],
      'POST /app/installations/188856374/access_tokens': [201, {token: TOKEN}],
      'GET /users/remote-oss-sample-sync%5Bbot%5D': [200, {id: 4242}],
    };
    return answers[`${call.method} ${call.route}`] ?? mergeAnswer;
  };
}

/** The decoded parts of a JWT, and whether its signature verifies with the test key's public half. */
function jwtParts(encoded: string): {
  header: unknown;
  claims: unknown;
  verified: boolean;
} {
  const [header = '', claims = '', signature = ''] = encoded.split('.');
  return {
    header: JSON.parse(
      Buffer.from(header, 'base64url').toString('utf8'),
    ) as unknown,
    claims: JSON.parse(
      Buffer.from(claims, 'base64url').toString('utf8'),
    ) as unknown,
    verified: verify(
      'sha256',
      Buffer.from(`${header}.${claims}`),
      PUBLIC_KEY,
      Buffer.from(signature, 'base64url'),
    ),
  };
}

describe('sample-forks sync: the App and its token (#3971)', () => {
  it('signs a JWT with RS256 that the key verifies, issued 60 s back, expiring 9 minutes on, from the App', () => {
    deepStrictEqual(jwtParts(appJwt(APP_ID, PRIVATE_KEY, 1_800_000_000)), {
      header: {alg: 'RS256', typ: 'JWT'},
      claims: {iat: 1_799_999_940, exp: 1_800_000_540, iss: APP_ID},
      verified: true,
    });
  });

  it('asks for an installation token for exactly the eight forks, with contents: write alone', () => {
    deepStrictEqual(tokenRequest(), {
      repositories: [
        'vscode-remote-try-cpp',
        'vscode-remote-try-go',
        'vscode-remote-try-java',
        'vscode-remote-try-dotnet',
        'vscode-remote-try-node',
        'vscode-remote-try-php',
        'vscode-remote-try-python',
        'vscode-remote-try-rust',
      ],
      permissions: {contents: 'write'},
    });
  });

  it("mints the token with the JWT, from the forks' installation, and takes the App's bot as the author", async () => {
    const calls: Call[] = [];
    const session = await appSession(
      {
        apiUrl: STAND_IN_API,
        request: recordingFetch(calls, appAnswers([500, {}])),
      },
      'the-jwt',
    );
    deepStrictEqual(
      {calls, session},
      {
        calls: [
          {method: 'GET', route: '/app', credential: 'Bearer the-jwt'},
          {
            method: 'GET',
            route: '/repos/remote-oss/vscode-remote-try-cpp/installation',
            credential: 'Bearer the-jwt',
          },
          {
            method: 'POST',
            route: '/app/installations/188856374/access_tokens',
            credential: 'Bearer the-jwt',
            body: tokenRequest(),
          },
          {
            method: 'GET',
            route: '/users/remote-oss-sample-sync%5Bbot%5D',
            credential: `Bearer ${TOKEN}`,
          },
        ],
        session: {token: TOKEN, author: AUTHOR},
      },
    );
  });

  it('fails when GitHub refuses a call of the App, naming the call and the answer', async () => {
    await rejects(
      appSession(
        {
          apiUrl: STAND_IN_API,
          request: recordingFetch([], call =>
            call.route === '/app'
              ? [200, {slug: 'remote-oss-sample-sync'}]
              : [401, {message: 'Bad credentials'}],
          ),
        },
        'the-jwt',
      ),
      /^Error: GET \/repos\/remote-oss\/vscode-remote-try-cpp\/installation: GitHub answered 401: Bad credentials$/,
    );
  });

  it('hides the token, the header that holds it, and the key whole or line by line, in a text', () => {
    const keyLine = PRIVATE_KEY.split('\n')[3] ?? '';
    deepStrictEqual(
      maskerOf([PRIVATE_KEY, TOKEN, basicCredential(TOKEN)])(
        `a ${TOKEN} b ${basicCredential(TOKEN)} c ${keyLine} d ${PRIVATE_KEY.trim()} e`,
      ),
      'a *** b *** c *** d *** e',
    );
  });

  it("gives git the token as a header for the forks' owner alone, through its environment, and nothing of the machine's", () => {
    deepStrictEqual(
      gitEnvironment('https://github.com', TOKEN, AUTHOR, '/work'),
      {
        PATH: process.env.PATH ?? '',
        HOME: '/work',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/remote-oss/.extraheader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`,
        GIT_AUTHOR_NAME: AUTHOR.name,
        GIT_AUTHOR_EMAIL: AUTHOR.email,
        GIT_COMMITTER_NAME: AUTHOR.name,
        GIT_COMMITTER_EMAIL: AUTHOR.email,
      },
    );
  });

  it('counts a report as failed when the run or any fork failed, and not otherwise', () => {
    deepStrictEqual(
      [
        {outcomes: [{fork: 'a', pushed: []}]},
        {
          outcomes: [
            {fork: 'a', pushed: []},
            {fork: 'b', pushed: [], failure: {step: 'push', detail: 'x'}},
          ],
        },
        {outcomes: [], failure: {step: 'token', detail: 'x'}},
      ].map(failedReport),
      [false, true, true],
    );
  });
});

describe('sample-forks sync: a fork (#3971)', () => {
  let server: Server;
  let workFolder: string;

  beforeEach(() => {
    server = new Server();
    workFolder = mkdtempSync(path.join(tmpdir(), 'sample-forks-work-'));
  });

  afterEach(() => {
    server.remove();
    rmSync(workFolder, {recursive: true, force: true});
  });

  /** The context of a sync against the stand-in server, merge-upstream answering `mergeAnswer`. */
  function contextFor(mergeAnswer: [number, unknown]): SyncContext {
    return {
      gitHub: {
        apiUrl: STAND_IN_API,
        request: recordingFetch([], () => mergeAnswer),
      },
      serverUrl: server.url,
      token: TOKEN,
      author: AUTHOR,
      workFolder,
    };
  }

  /** The go sample as the forks were made, with a second file beside the README. */
  function goSample(): void {
    server.sample('go', {
      'README.md': UPSTREAM_README,
      '.gitattributes': ATTRIBUTES,
      'hello.go': 'package main\n',
    });
  }

  it("after a clean merge that brought an editor line and a documentation link, sets the README made from upstream's in that run, CRLF kept", async () => {
    goSample();
    const changed = `${UPSTREAM_README}[Open](vscode://ms-vscode-remote.remote-ssh/x)\r\nSee https://aka.ms/vscode-remote/ssh\r\n`;
    server.commit(server.repository('microsoft', 'go'), {'README.md': changed});
    server.mergeUpstream('go');
    const merged = server.head(server.repository('remote-oss', 'go'));
    const outcome = await syncFork(
      contextFor([200, {merge_type: 'merge'}]),
      'go',
    );
    deepStrictEqual(
      {
        outcome,
        readme: server.file('remote-oss', 'go', 'README.md'),
        parents: server.parents('go'),
      },
      {
        outcome: {
          fork: 'vscode-remote-try-go',
          upstream: 'merge',
          pushed: ['README.md'],
        },
        readme: forkReadme('go', changed),
        parents: [merged],
      },
    );
  });

  it("on a conflict in the README alone, merges upstream with the README made from upstream's, in one plain push", async () => {
    goSample();
    const forkHead = server.head(server.repository('remote-oss', 'go'));
    const changed = UPSTREAM_README.replace(
      '# Try Out Development Containers: Go',
      '# Try Out Dev Containers: Go',
    );
    const upstreamHead = server.commit(server.repository('microsoft', 'go'), {
      'README.md': changed,
      'hello.go': 'package hello\n',
    });
    const outcome = await syncFork(
      contextFor([409, {message: 'merge conflict'}]),
      'go',
    );
    deepStrictEqual(
      {
        outcome,
        readme: server.file('remote-oss', 'go', 'README.md'),
        code: server.file('remote-oss', 'go', 'hello.go'),
        parents: server.parents('go'),
      },
      {
        outcome: {
          fork: 'vscode-remote-try-go',
          upstream: 'conflict',
          pushed: ['the merge'],
        },
        readme: forkReadme('go', changed),
        code: 'package hello\n',
        parents: [forkHead, upstreamHead],
      },
    );
  });

  /**
   * The sync of the fork of `language` after the fork and upstream both changed hello.go, and upstream `upstreamFiles`
   * besides: what stopped it, what it pushed, and whether the fork's head stayed where it was.
   */
  async function conflictedSync(
    language: string,
    upstreamFiles: Readonly<Record<string, string>>,
  ): Promise<{failure: Failure | undefined; pushed: string[]; kept: boolean}> {
    server.sample(language, {
      'README.md': UPSTREAM_README,
      'hello.go': 'package main\n',
    });
    const fork = server.repository('remote-oss', language);
    server.commit(fork, {'hello.go': 'package fork\n'});
    const before = server.head(fork);
    server.commit(server.repository('microsoft', language), {
      ...upstreamFiles,
      'hello.go': 'package upstream\n',
    });
    const {failure, pushed} = await syncFork(contextFor([409, {}]), language);
    return {failure, pushed, kept: server.head(fork) === before};
  }

  it('stops a fork whose merge conflicts in another file, alone or beside README.md, naming the files, and leaves it as it was', async () => {
    deepStrictEqual(
      [
        await conflictedSync('go', {}),
        await conflictedSync('rust', {
          'README.md': UPSTREAM_README.replace(
            '# Try Out Development Containers: Go',
            '# Try Out Dev Containers: Go',
          ),
        }),
      ],
      [
        {
          failure: {step: 'merge', detail: 'conflicts in hello.go'},
          pushed: [],
          kept: true,
        },
        {
          failure: {step: 'merge', detail: 'conflicts in README.md, hello.go'},
          pushed: [],
          kept: true,
        },
      ],
    );
  });

  it("stops a fork whose merge git refuses with no file in conflict, with git's words", async () => {
    server.create(server.repository('microsoft', 'go'));
    server.commit(server.repository('microsoft', 'go'), {
      'README.md': UPSTREAM_README,
    });
    server.create(server.repository('remote-oss', 'go'));
    server.commit(server.repository('remote-oss', 'go'), {
      'README.md': 'unrelated\n',
    });
    deepStrictEqual(await syncFork(contextFor([409, {}]), 'go'), {
      fork: 'vscode-remote-try-go',
      upstream: 'conflict',
      pushed: [],
      failure: {
        step: 'merge',
        detail: 'fatal: refusing to merge unrelated histories',
      },
    });
  });

  it('stops a fork when merge-upstream answers anything but 200 or 409, with its status and message', async () => {
    deepStrictEqual(
      await syncFork(contextFor([422, {message: 'Branch not found'}]), 'go'),
      {
        fork: 'vscode-remote-try-go',
        pushed: [],
        failure: {
          step: 'merge-upstream',
          detail: 'GitHub answered 422: Branch not found',
        },
      },
    );
  });

  it('stops a fork that cannot be cloned, or whose upstream cannot be fetched, or has no README', async () => {
    server.create(server.repository('microsoft', 'php'));
    server.commit(server.repository('microsoft', 'php'), {
      'index.php': '<?php\n',
    });
    fixtureGit(server.folder, [
      'clone',
      '--quiet',
      '--bare',
      server.repository('microsoft', 'php'),
      server.repository('remote-oss', 'php'),
    ]);
    server.create(server.repository('remote-oss', 'java'));
    server.commit(server.repository('remote-oss', 'java'), {
      'README.md': 'x\n',
    });
    const steps = [];
    for (const language of ['go', 'java', 'php']) {
      steps.push(
        (await syncFork(contextFor([200, {merge_type: 'none'}]), language))
          .failure?.step,
      );
    }
    deepStrictEqual(steps, [
      'clone',
      'fetch upstream',
      "read upstream's README",
    ]);
  });

  it('reports a rejected push as a failure, with nothing pushed', async () => {
    goSample();
    server.commit(server.repository('microsoft', 'go'), {
      'README.md': `${UPSTREAM_README}More.\r\n`,
    });
    const hook = path.join(
      server.repository('remote-oss', 'go'),
      'hooks',
      'pre-receive',
    );
    writeFileSync(hook, '#!/bin/sh\necho refused by the ruleset >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const outcome = await syncFork(contextFor([409, {}]), 'go');
    deepStrictEqual(
      {
        step: outcome.failure?.step,
        refused: outcome.failure?.detail.includes('refused by the ruleset'),
        pushed: outcome.pushed,
      },
      {step: 'push', refused: true, pushed: []},
    );
  });

  describeHostScriptRuns('with a stand-in git first on the path', () => {
    it("calls no push when the fork is up to date and its README is the one made from upstream's", async () => {
      goSample();
      const before = server.head(server.repository('remote-oss', 'go'));
      const outcome = await withStandInGit(refusing('push'), () =>
        syncFork(contextFor([200, {merge_type: 'none'}]), 'go'),
      );
      deepStrictEqual(
        {outcome, head: server.head(server.repository('remote-oss', 'go'))},
        {
          outcome: {fork: 'vscode-remote-try-go', upstream: 'none', pushed: []},
          head: before,
        },
      );
    });

    it('pushes plainly: a push that would drop a commit the fork gained during the sync is a failure, and the commit stays', async () => {
      goSample();
      const fork = server.repository('remote-oss', 'go');
      const before = server.head(fork);
      const gained = server.commit(fork, {'hello.go': 'package gained\n'});
      fixtureGit(server.folder, [
        '--git-dir',
        fork,
        'update-ref',
        'refs/heads/gained',
        gained,
      ]);
      fixtureGit(server.folder, [
        '--git-dir',
        fork,
        'update-ref',
        'refs/heads/main',
        before,
      ]);
      server.commit(server.repository('microsoft', 'go'), {
        'README.md': `${UPSTREAM_README}More.\r\n`,
      });
      const outcome = await withStandInGit(
        `if [ "$1" = push ]; then '${MACHINE_GIT}' --git-dir '${fork}' update-ref refs/heads/main refs/heads/gained; fi`,
        () => syncFork(contextFor([409, {}]), 'go'),
      );
      deepStrictEqual(
        {
          step: outcome.failure?.step,
          rejected: outcome.failure?.detail.includes('[rejected]'),
          pushed: outcome.pushed,
          head: server.head(fork),
        },
        {step: 'push', rejected: true, pushed: [], head: gained},
      );
    });

    it('reports a commit git refuses, of the merge or of the README, as a failure', async () => {
      goSample();
      server.commit(server.repository('microsoft', 'go'), {
        'README.md': UPSTREAM_README.replace(
          '# Try Out Development Containers: Go',
          '# Go',
        ),
      });
      server.sample('rust', {'README.md': UPSTREAM_README});
      server.commit(server.repository('microsoft', 'rust'), {
        'README.md': `${UPSTREAM_README}See https://aka.ms/vscode-remote/ssh\r\n`,
      });
      server.mergeUpstream('rust');
      const failures = await withStandInGit(refusing('commit'), async () => [
        (await syncFork(contextFor([409, {}]), 'go')).failure,
        (await syncFork(contextFor([200, {merge_type: 'merge'}]), 'rust'))
          .failure,
      ]);
      deepStrictEqual(failures, [
        {
          step: 'commit the merge',
          detail: 'fatal: the stand-in refuses commit',
        },
        {
          step: 'commit the README',
          detail: 'fatal: the stand-in refuses commit',
        },
      ]);
    });

    it("runs git in the environment it builds, so that the App's id and key in the step's own environment never reach it", async () => {
      goSample();
      const record = path.join(server.folder, 'git-environment');
      process.env.SAMPLE_SYNC_APP_ID = APP_ID;
      process.env.SAMPLE_SYNC_PRIVATE_KEY = PRIVATE_KEY;
      try {
        await withStandInGit(`env >>'${record}'`, () =>
          syncFork(contextFor([200, {merge_type: 'none'}]), 'go'),
        );
      } finally {
        delete process.env.SAMPLE_SYNC_APP_ID;
        delete process.env.SAMPLE_SYNC_PRIVATE_KEY;
      }
      const recorded = readFileSync(record, 'utf8');
      deepStrictEqual(
        {
          built: recorded.includes('GIT_CONFIG_NOSYSTEM=1\n'),
          appId: recorded.includes('SAMPLE_SYNC_APP_ID'),
          privateKey: recorded.includes('SAMPLE_SYNC_PRIVATE_KEY'),
          keyLine: recorded.includes(PRIVATE_KEY.split('\n')[3] ?? ''),
        },
        {built: true, appId: false, privateKey: false, keyLine: false},
      );
    });
  });
});

describe('sample-forks sync: a run (#3971)', () => {
  let server: Server;

  beforeEach(() => {
    server = new Server();
  });

  afterEach(() => {
    server.remove();
  });

  /** A run against the stand-in server for `languages`, merge-upstream answering `mergeAnswer`: its report and lines. */
  async function syncRun(
    languages: readonly string[],
    mergeAnswer: [number, unknown],
    credentials = {appId: APP_ID, privateKey: PRIVATE_KEY},
    answers = appAnswers(mergeAnswer),
  ): Promise<{report: unknown; written: string}> {
    let written = '';
    const report = await runSync({
      ...credentials,
      gitHub: {apiUrl: STAND_IN_API, request: recordingFetch([], answers)},
      serverUrl: server.url,
      nowSeconds: RUN_SECONDS,
      languages,
      write: text => {
        written += text;
      },
    });
    return {report, written};
  }

  it('syncs each fork in turn and writes a line for each', async () => {
    server.sample('go', {'README.md': UPSTREAM_README});
    server.sample('rust', {'README.md': UPSTREAM_README});
    server.commit(server.repository('remote-oss', 'rust'), {
      'README.md': 'changed by hand\n',
    });
    deepStrictEqual(
      await syncRun(['go', 'rust'], [200, {merge_type: 'none'}]),
      {
        report: {
          outcomes: [
            {fork: 'vscode-remote-try-go', upstream: 'none', pushed: []},
            {
              fork: 'vscode-remote-try-rust',
              upstream: 'none',
              pushed: ['README.md'],
            },
          ],
        },
        written:
          'vscode-remote-try-go: merge-upstream none; nothing pushed\nvscode-remote-try-rust: merge-upstream none; pushed README.md\n',
      },
    );
  });

  it('masks the token in what it writes and reports, when an answer holds it', async () => {
    deepStrictEqual(
      await syncRun(['go'], [403, {message: `token ${TOKEN} may not write`}]),
      {
        report: {
          outcomes: [
            {
              fork: 'vscode-remote-try-go',
              pushed: [],
              failure: {
                step: 'merge-upstream',
                detail: 'GitHub answered 403: token *** may not write',
              },
            },
          ],
        },
        written:
          'vscode-remote-try-go: failed at merge-upstream: GitHub answered 403: token *** may not write\n',
      },
    );
  });

  it('stops before any fork when the id or the key is empty, or no token is minted, masking the JWT in its words', async () => {
    const idless = await syncRun(['go'], [200, {}], {
      appId: '',
      privateKey: PRIVATE_KEY,
    });
    const keyless = await syncRun(['go'], [200, {}], {
      appId: APP_ID,
      privateKey: '',
    });
    const refused = await syncRun(
      ['go'],
      [200, {}],
      {appId: APP_ID, privateKey: PRIVATE_KEY},
      () => [
        401,
        {
          message: `Bad credentials: ${appJwt(APP_ID, PRIVATE_KEY, RUN_SECONDS)}`,
        },
      ],
    );
    const empty = {
      outcomes: [],
      failure: {
        step: 'credentials',
        detail: 'SAMPLE_SYNC_APP_ID or SAMPLE_SYNC_PRIVATE_KEY is empty',
      },
    };
    deepStrictEqual(
      [idless.report, keyless.report, refused],
      [
        empty,
        empty,
        {
          report: {
            outcomes: [],
            failure: {
              step: 'token',
              detail: 'GET /app: GitHub answered 401: Bad credentials: ***',
            },
          },
          written:
            'the sync stopped at token: GET /app: GitHub answered 401: Bad credentials: ***\n',
        },
      ],
    );
  });
});
