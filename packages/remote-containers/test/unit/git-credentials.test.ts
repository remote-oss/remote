import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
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
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {
  CREDENTIAL_WRAPPER_FOLDER,
  credentialWrapperText,
  remoteUserId,
  setSystemHelper,
} from '../../src/personalization/git-credentials.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;

/** A channel whose scripts all end with `status` and print `lines`, and the scripts it ran with their input text. */
function recording(status = 0, lines: string[] = []) {
  const channel = endingChannel({kind: 'exit', status}, lines, 6);
  return {
    channel,
    requests: () =>
      channel.calls.flatMap(call =>
        call.operation === 'runScript' ? [call.request] : [],
      ),
  };
}

const WRAPPER = {
  userId: '1000',
  nodePath: '/home/dev/.server/node',
  clientPath: '/home/dev/.server/relay-ipc.js',
};

describe('the system credential helper of a connection (card containers-181)', () => {
  it('F-1002 BR-22 (c181-system-part): the remote user’s id is what the user’s own `id -u` prints, and a channel that cannot say fails with the reason', async () => {
    const said = recording(0, ['1234', '1234 27 998']);
    const refused = recording(1);
    const noisy = recording(0, ['no such thing', 'x']);
    deepStrictEqual(
      [
        await remoteUserId(said.channel, NEVER),
        said.requests().map(request => request.script),
        await remoteUserId(refused.channel, NEVER),
        await remoteUserId(noisy.channel, NEVER),
      ],
      [
        {kind: 'id', id: '1234', groups: '1234 27 998'},
        ['id -u && id -G'],
        {kind: 'failed', detail: "the remote user's id was not read (exit 1)"},
        {kind: 'failed', detail: "the remote user's id was not read (exit 0)"},
      ],
    );
  });

  it('F-1002 BR-22 (c181-system-part): the wrapper does nothing for another user or without the connection’s variable, and runs the server’s node on the client for the remote user', () => {
    deepStrictEqual(
      credentialWrapperText(WRAPPER),
      [
        '#!/bin/sh',
        `[ "$(id -u)" = '1000' ] || exit 0`,
        '[ -n "$REMOTE_CONTAINERS_IPC" ] || exit 0',
        `exec '/home/dev/.server/node' '/home/dev/.server/relay-ipc.js' git-credential "$@"`,
        '',
      ].join('\n'),
    );
  });

  it('F-1002 BR-4 (c181-system-part): a path with a space or a quote still gives a wrapper that runs it as one word', () => {
    deepStrictEqual(
      credentialWrapperText({
        ...WRAPPER,
        nodePath: "/home/d v/it's/node",
        clientPath: "/home/d v/it's/relay-ipc.js",
      }).split('\n')[3],
      `exec '/home/d v/it'\\''s/node' '/home/d v/it'\\''s/relay-ipc.js' git-credential "$@"`,
    );
  });

  it('F-1002 BR-21 (c181-system-part): the step runs once, as given: the wrapper is its input, its name and the helper are in its environment and not in its text, and each connection’s name is its own', async () => {
    const {channel, requests} = recording();
    const first = await setSystemHelper(
      channel,
      {name: 'aaaa', text: 'first', groups: '27'},
      NEVER,
    );
    const second = await setSystemHelper(
      channel,
      {name: 'bbbb', text: 'second', groups: '27'},
      NEVER,
    );
    const [request] = requests();
    deepStrictEqual(
      [
        first,
        second,
        requests().map(each => each.input),
        request?.environment,
        request?.script.includes('/usr/local'),
        request?.script.includes('--system'),
      ],
      [
        {
          kind: 'set',
          helper: `!'${CREDENTIAL_WRAPPER_FOLDER}/git-credential-aaaa.sh'`,
        },
        {
          kind: 'set',
          helper: `!'${CREDENTIAL_WRAPPER_FOLDER}/git-credential-bbbb.sh'`,
        },
        [
          {kind: 'text', text: 'first'},
          {kind: 'text', text: 'second'},
        ],
        {
          REMOTE_OSS_WRAPPER: `${CREDENTIAL_WRAPPER_FOLDER}/git-credential-aaaa.sh`,
          REMOTE_OSS_HELPER: `!'${CREDENTIAL_WRAPPER_FOLDER}/git-credential-aaaa.sh'`,
          REMOTE_OSS_GROUPS: '27',
        },
        false,
        true,
      ],
    );
  });

  it('F-1002 BR-8 (c181-system-part): a step that ends with a failing status is a failure with its exit status and the end of what it said', async () => {
    deepStrictEqual(
      [
        await setSystemHelper(
          recording(1).channel,
          {name: 'x', text: '', groups: '27'},
          NEVER,
        ),
        await setSystemHelper(
          recording(3, ['the folder is not private']).channel,
          {name: 'x', text: '', groups: '27'},
          NEVER,
        ),
      ],
      [
        {
          kind: 'failed',
          detail: 'the system credential helper was not set (exit 1)',
        },
        {
          kind: 'failed',
          detail:
            'the system credential helper was not set (exit 3: the folder is not private)',
        },
      ],
    );
  });

  it('F-1002 BR-8 (c181-system-part): a channel that cannot run the script is a failure with its detail, for the id and for the step', async () => {
    function failing() {
      return endingChannel({
        kind: 'fail',
        failure: {kind: 'channelClosed', detail: 'gone'},
      });
    }
    deepStrictEqual(
      [
        await remoteUserId(failing(), NEVER),
        await setSystemHelper(
          failing(),
          {name: 'x', text: '', groups: '27'},
          NEVER,
        ),
      ],
      [
        {kind: 'failed', detail: 'gone'},
        {kind: 'failed', detail: 'gone'},
      ],
    );
  });

  describeHostScriptRuns('run by a real shell and a real Git', () => {
    let folder = '';
    let wrappers = '';
    let previous: string | undefined;

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'system-helper-'));
      wrappers = path.join(folder, 'share', 'remote-oss');
      previous = process.env.GIT_CONFIG_SYSTEM;
      process.env.GIT_CONFIG_SYSTEM = path.join(folder, 'gitconfig');
    });

    afterEach(() => {
      if (previous === undefined) {
        delete process.env.GIT_CONFIG_SYSTEM;
      } else {
        process.env.GIT_CONFIG_SYSTEM = previous;
      }
      rmSync(folder, {recursive: true, force: true});
    });

    function channel() {
      return localChannel({identity: 'here', platform: 'linux'});
    }

    function system(): string {
      return readFileSync(path.join(folder, 'gitconfig'), 'utf8');
    }

    /** Sets the helper `value`-named wrapper with `text`, in the scratch folder. */
    function setHelper(name: string, text = 'wrapper', groups = '99999') {
      return setSystemHelper(
        channel(),
        {name, text, groups, folder: wrappers, ceiling: folder},
        NEVER,
      );
    }

    it('F-1002 AC-27 (c181-system-part): an existing system file keeps its other sections in order, and its two helper entries become the one new value', async () => {
      writeFileSync(
        path.join(folder, 'gitconfig'),
        '[core]\n\tautocrlf = false\n[credential]\n\thelper = old-one\n\tuseHttpPath = true\n\thelper = old-two\n[alias]\n\tco = checkout\n',
      );
      const outcome = await setHelper('n1');
      deepStrictEqual(
        [outcome.kind, system()],
        [
          'set',
          `[core]\n\tautocrlf = false\n[credential]\n\tuseHttpPath = true\n\thelper = !'${wrappers}/git-credential-n1.sh'\n[alias]\n\tco = checkout\n`,
        ],
      );
    });

    it('F-1002 BR-17 (c181-system-part): a section scoped to a URL keeps its own helper', async () => {
      writeFileSync(
        path.join(folder, 'gitconfig'),
        '[credential "https://example.invalid"]\n\thelper = scoped\n[credential]\n\thelper = plain\n',
      );
      await setHelper('n1');
      deepStrictEqual(
        system(),
        `[credential "https://example.invalid"]\n\thelper = scoped\n[credential]\n\thelper = !'${wrappers}/git-credential-n1.sh'\n`,
      );
    });

    it('F-1002 BR-21 (c181-system-part): with the file named by GIT_CONFIG_SYSTEM missing it is created, mode 644', async () => {
      mkdirSync(path.join(folder, 'etc'));
      process.env.GIT_CONFIG_SYSTEM = path.join(folder, 'etc', 'sysgitconfig');
      await setHelper('n1');
      const file = path.join(folder, 'etc', 'sysgitconfig');
      deepStrictEqual(
        [readFileSync(file, 'utf8'), (statSync(file).mode & 0o777).toString(8)],
        [
          `[credential]\n\thelper = !'${wrappers}/git-credential-n1.sh'\n`,
          '644',
        ],
      );
    });

    it('F-1002 BR-21 (c181-system-part): a system file that was there keeps its mode, whatever the write does', async () => {
      const file = path.join(folder, 'gitconfig');
      writeFileSync(file, '[core]\n\tautocrlf = false\n');
      chmodSync(file, 0o640);
      await setHelper('n1');
      deepStrictEqual(
        [(statSync(file).mode & 0o777).toString(8), statSync(file).uid],
        ['640', process.getuid?.()],
      );
    });

    it('F-1002 BR-22 (c181-system-part): the wrapper is written in a folder that belongs to the step’s user, mode 755, and a second run leaves the first connection’s wrapper', async () => {
      await setHelper('n1', 'one');
      await setHelper('n2', 'two');
      const modes = ['n1', 'n2'].map(name => {
        const file = path.join(wrappers, `git-credential-${name}.sh`);
        return [
          readFileSync(file, 'utf8'),
          (statSync(file).mode & 0o777).toString(8),
          statSync(file).uid === process.getuid?.(),
        ];
      });
      deepStrictEqual(modes, [
        ['one', '755', true],
        ['two', '755', true],
      ]);
    });

    it('F-1002 BR-22 (c181-system-part): a folder that others can write is refused: no wrapper, no helper, and the step says why', async () => {
      mkdirSync(wrappers, {recursive: true});
      chmodSync(wrappers, 0o777);
      const outcome = await setHelper('n1');
      deepStrictEqual(
        [
          outcome.kind,
          existsSync(path.join(wrappers, 'git-credential-n1.sh')),
          existsSync(path.join(folder, 'gitconfig')),
          outcome.kind === 'failed' && outcome.detail.includes('not private'),
        ],
        ['failed', false, false, true],
      );
    });

    it('F-1002 BR-22 (c181-system-part): a folder above the wrappers’ that others can write, or that a group the remote user is in can write, is refused as the folder itself is; a group it is not in may', async () => {
      const share = path.join(folder, 'share');
      mkdirSync(wrappers, {recursive: true});
      const ownGroup = String(process.getgid?.());
      const refused: string[] = [];
      for (const [mode, groups] of [
        [0o777, '99999'],
        [0o775, ownGroup],
        [0o775, `99999 ${ownGroup}`],
      ] as const) {
        chmodSync(share, mode);
        const outcome = await setHelper('n1', 'wrapper', groups);
        refused.push(
          `${mode.toString(8)} ${groups}: ${outcome.kind} ${String(existsSync(path.join(wrappers, 'git-credential-n1.sh')))}`,
        );
      }
      chmodSync(share, 0o775);
      const allowed = await setHelper('n2', 'wrapper', '99999');
      deepStrictEqual(
        [refused, allowed.kind, existsSync(path.join(folder, 'gitconfig'))],
        [
          [
            '777 99999: failed false',
            `775 ${ownGroup}: failed false`,
            `775 99999 ${ownGroup}: failed false`,
          ],
          'set',
          true,
        ],
      );
    });

    /** A folder of stand-in programs put first on `PATH` while `body` runs: each is a script `name` with its text. */
    async function withStandIns(
      programs: Record<string, string>,
      body: () => Promise<void>,
    ): Promise<void> {
      const standIns = path.join(folder, 'stand-ins');
      mkdirSync(standIns);
      for (const [name, text] of Object.entries(programs)) {
        writeFileSync(path.join(standIns, name), `#!/bin/sh\n${text}\n`);
        chmodSync(path.join(standIns, name), 0o755);
      }
      const original = process.env.PATH;
      process.env.PATH = `${standIns}:${original ?? ''}`;
      try {
        await body();
      } finally {
        process.env.PATH = original;
      }
    }

    /** What the step does with a wrappers' folder that is as private as can be, under `programs` as the step's tools. */
    async function refusedUnder(programs: Record<string, string>) {
      mkdirSync(wrappers, {recursive: true});
      chmodSync(wrappers, 0o700);
      let outcome: Awaited<ReturnType<typeof setHelper>> | undefined;
      await withStandIns(programs, async () => {
        outcome = await setHelper('n1');
      });
      return [
        outcome?.kind,
        outcome?.kind === 'failed' && outcome.detail.includes('not private'),
        existsSync(path.join(wrappers, 'git-credential-n1.sh')),
        existsSync(path.join(folder, 'gitconfig')),
      ];
    }

    it('F-1002 BR-22 (c181-system-part): a folder that belongs to another user than the step’s is refused, with the folder as private as can be: no wrapper, no helper', async () => {
      deepStrictEqual(await refusedUnder({id: 'echo 4242'}), [
        'failed',
        true,
        false,
        false,
      ]);
    });

    it('F-1002 BR-22 (c181-system-part): a folder whose state cannot be read is taken as unsafe: no wrapper, no helper', async () => {
      deepStrictEqual(await refusedUnder({stat: 'exit 1'}), [
        'failed',
        true,
        false,
        false,
      ]);
    });

    it('F-1002 AC-10 (c181-system-part): with no git in the container the step writes nothing and ends cleanly', async () => {
      const original = process.env.PATH;
      process.env.PATH = '/nonexistent';
      try {
        const outcome = await setHelper('n1');
        deepStrictEqual(
          [
            outcome.kind,
            existsSync(path.join(folder, 'gitconfig')),
            existsSync(wrappers),
          ],
          ['set', false, false],
        );
      } finally {
        process.env.PATH = original;
      }
    });

    describe('the wrapper as Git runs it', () => {
      /** Writes the wrapper for `userId`, with a `node` that says it ran, and runs it with `environment`. */
      function runWrapper(userId: string, environment: Record<string, string>) {
        const node = path.join(folder, 'node');
        writeFileSync(node, '#!/bin/sh\necho "node ran: $*"\n');
        chmodSync(node, 0o755);
        const file = path.join(folder, 'wrapper.sh');
        writeFileSync(
          file,
          credentialWrapperText({
            userId,
            nodePath: node,
            clientPath: 'client.js',
          }),
        );
        chmodSync(file, 0o755);
        const result = spawnSync(file, ['get'], {
          env: {PATH: process.env.PATH ?? '', ...environment},
          encoding: 'utf8',
        });
        return [result.status, result.stdout];
      }

      const own = String(process.getuid?.());

      it('F-1002 BR-22 (c181-system-part): for the remote user with the variable, it runs node on the client with Git’s operation', () => {
        deepStrictEqual(
          runWrapper(own, {REMOTE_CONTAINERS_IPC: '/tmp/x.sock'}),
          [0, 'node ran: client.js git-credential get\n'],
        );
      });

      it('F-1002 BR-22 (c181-system-part): for another user, even with the variable, it prints nothing and starts no node', () => {
        deepStrictEqual(
          runWrapper(String(Number(own) + 1), {
            REMOTE_CONTAINERS_IPC: '/tmp/x.sock',
          }),
          [0, ''],
        );
      });

      it('F-1002 BR-22 (c181-system-part): for the remote user without the variable, or with it empty, it prints nothing and starts no node', () => {
        deepStrictEqual(
          [runWrapper(own, {}), runWrapper(own, {REMOTE_CONTAINERS_IPC: ''})],
          [
            [0, ''],
            [0, ''],
          ],
        );
      });
    });
  });
});
