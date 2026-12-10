import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {PassThrough} from 'node:stream';
import type {EngineProcess} from '../../src/engine/engine-host.ts';
import {
  type CloneOutcome,
  cloneIntoVolume,
  folderMakeArguments,
  shallowCheckArguments,
} from '../../src/volumes/clone-steps.ts';
import {
  type CloneRelay,
  type CloneRequest,
  cloneArguments,
  commitCheckoutArguments,
  commitFetchArguments,
  configSetArguments,
  deepenArguments,
  headCheckoutArguments,
  headFetchArguments,
  remoteAddArguments,
} from '../../src/volumes/git-arguments.ts';
import type {PullRequestHead} from '../../src/volumes/pull-request-head.ts';
import {
  type EngineScript,
  exited,
  scriptedEngine,
} from './engine-script.fixture.ts';

const COMMIT_SHA = '45f5e33e47f4b113804ea808b7ce4c90a6823867';
const REPOSITORY_URL = 'https://github.com/o/r';

/** The short form of a clone step: the folder checks by what they do, git by its subcommand, a lookup by its file. */
function shortOf(argv: readonly string[]): string {
  const script = argv.at(-2) ?? '';
  if (script.includes('ls -A')) {
    return 'holds';
  }
  if (script.includes('find')) {
    return 'empty';
  }
  if (script.includes('mkdir')) {
    return 'mkdir';
  }
  if (argv.includes('test')) {
    return `test ${String(argv.at(-1)).slice('/workspaces/r/'.length)}`;
  }
  if (script.includes('rev-parse')) {
    return 'shallow';
  }
  if (argv.includes('--tags')) {
    return 'deepen';
  }
  return String(
    argv.find(word =>
      ['clone', 'fetch', 'checkout', 'remote', 'config'].includes(word),
    ),
  );
}

/** The two words after `git` in a call: its first `-c` option. */
function pinnedOf(argv: string[]): string[] {
  return argv.slice(9, 11);
}

/** What a scene did: the steps run, the log, and the outcome. */
interface SceneRecord {
  calls: string[];
  logLines: string[];
  outcome: CloneOutcome;
}

/** An answer where the folder is empty and the root configuration is the only one, so a plain clone runs. */
function emptyFolder(short: string): ReturnType<EngineScript> {
  return short === 'holds' || short === 'test .devcontainer/devcontainer.json'
    ? exited(1)
    : undefined;
}

/** Clones `request` with the engine answering by `script`, after the empty-folder answers. */
async function sceneOf(
  script: EngineScript,
  request: CloneRequest = {urlToClone: REPOSITORY_URL},
  relay?: CloneRelay,
  wholeCalls: string[][] = [],
  cloneBase = 'https://github.com',
  remoteUrls: string[] = [],
  ownerNumbers: string[] = [],
  name = 'r',
): Promise<SceneRecord> {
  const sink = new MemorySink();
  const scripted = scriptedEngine(
    call => {
      wholeCalls.push([...call]);
      if (call.includes('remote')) {
        remoteUrls.push(String(call.at(-1)));
      }
      if (String(call.at(-2)).endsWith('github-pr-owner-number')) {
        ownerNumbers.push(String(call.at(-1)));
      }
      return shortOf(call);
    },
    short => script(short) ?? emptyFolder(short),
  );
  const outcome = await cloneIntoVolume(
    {
      ...scripted,
      deepenStallMilliseconds: 60_000,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      cloneBase,
    },
    'c1',
    request,
    'typed',
    name,
    relay,
  );
  return {
    calls: scripted.calls,
    logLines: sink.lines.map(line => line.message),
    outcome,
  };
}

describe('the clone in the bootstrap container (card containers-151)', () => {
  it('F-0701 5.0, BR-13: a shallow clone of every branch tip, no submodules, then the whole history and tags', () => {
    deepStrictEqual(
      [
        cloneArguments(
          'c1',
          {urlToClone: REPOSITORY_URL, ref: 'a/b'},
          'typed',
          '/w/r',
        ),
        deepenArguments('c1', REPOSITORY_URL, 'typed', '/w/r'),
      ],
      [
        [
          'exec',
          '--env',
          'GIT_TERMINAL_PROMPT=0',
          'c1',
          '/bin/sh',
          '-c',
          'umask 022 && exec "$@"',
          'sh',
          'git',
          'clone',
          '--depth=1',
          '--no-single-branch',
          '--branch=a/b',
          '--',
          REPOSITORY_URL,
          '/w/r',
        ],
        [
          'exec',
          '--env',
          'GIT_TERMINAL_PROMPT=0',
          'c1',
          '/bin/sh',
          '-c',
          'umask 022 && exec "$@"',
          'sh',
          'git',
          '-c',
          'safe.directory=/w/r',
          '-C',
          '/w/r',
          'fetch',
          '--progress',
          '--depth=2147483647',
          '--tags',
          'origin',
        ],
      ],
    );
  });

  const RELAY: CloneRelay = {
    environment: {REMOTE_CONTAINERS_IPC: '/tmp/remote-oss-abc123/ipc.sock'},
    helperArguments: [
      '-c',
      'credential.helper=!node /x/relay-ipc.js git-credential',
    ],
  };

  it('F-1002 6.4 step 5 (card containers-181): with a relay, the clone, the commit fetch and the history fetch each carry the socket as an environment entry and the helper before the subcommand, and no other call has either', async () => {
    const wholeCalls: string[][] = [];
    const scene = await sceneOf(
      () => undefined,
      {urlToClone: REPOSITORY_URL, ref: COMMIT_SHA, commit: true},
      RELAY,
      wholeCalls,
    );
    const carried = wholeCalls.flatMap((whole, index) =>
      whole.includes('REMOTE_CONTAINERS_IPC=/tmp/remote-oss-abc123/ipc.sock') &&
      whole
        .join(' ')
        .includes(
          'git -c credential.helper=!node /x/relay-ipc.js git-credential',
        )
        ? [scene.calls[index]]
        : [],
    );
    const stray = wholeCalls.filter(
      call => !call.includes('git') && call.join(' ').includes('credential'),
    );
    deepStrictEqual([carried, stray], [['clone', 'fetch', 'deepen'], []]);
  });

  it('F-1002 6.4 step 5 (card containers-181): the arguments with a relay are the plain ones with the entry after the prompt variable and the helper and the URL’s path option after git; none is the plain arguments', () => {
    const plain = cloneArguments(
      'c1',
      {urlToClone: REPOSITORY_URL},
      'typed',
      '/w/r',
    );
    deepStrictEqual(
      [
        cloneArguments(
          'c1',
          {urlToClone: REPOSITORY_URL},
          'typed',
          '/w/r',
          RELAY,
        ),
        cloneArguments(
          'c1',
          {urlToClone: REPOSITORY_URL},
          'typed',
          '/w/r',
          undefined,
        ),
      ],
      [
        [
          'exec',
          '--env',
          'GIT_TERMINAL_PROMPT=0',
          '--env',
          'REMOTE_CONTAINERS_IPC=/tmp/remote-oss-abc123/ipc.sock',
          'c1',
          '/bin/sh',
          '-c',
          'umask 022 && exec "$@"',
          'sh',
          'git',
          '-c',
          'credential.helper=!node /x/relay-ipc.js git-credential',
          '-c',
          `credential.${REPOSITORY_URL}.useHttpPath=true`,
          ...plain.slice(9),
        ],
        plain,
      ],
    );
  });

  it('F-0701 BR-19: the folder is made and git runs under umask 022, so no engine’s own umask leaves the clone writable by all', () => {
    deepStrictEqual(
      [
        folderMakeArguments('c1', '/w/r').slice(2),
        deepenArguments('c1', REPOSITORY_URL, 'typed', '/w/r').slice(4, 8),
      ],
      [
        ['/bin/sh', '-c', 'umask 022 && mkdir -p -- "$0"', '/w/r'],
        ['/bin/sh', '-c', 'umask 022 && exec "$@"', 'sh'],
      ],
    );
  });

  it('F-0701 6.9: a commit is cloned without a branch, then fetched and checked out detached', () => {
    deepStrictEqual(
      [
        cloneArguments(
          'c1',
          {urlToClone: REPOSITORY_URL, ref: COMMIT_SHA, commit: true},
          'typed',
          '/w/r',
        ).includes(`--branch=${COMMIT_SHA}`),
        commitFetchArguments(
          'c1',
          REPOSITORY_URL,
          COMMIT_SHA,
          'typed',
          '/w/r',
        ).slice(9),
        commitCheckoutArguments('c1', COMMIT_SHA, '/w/r').slice(9),
      ],
      [
        false,
        ['-C', '/w/r', 'fetch', '--depth=1', 'origin', COMMIT_SHA],
        ['-C', '/w/r', 'checkout', '--detach', COMMIT_SHA],
      ],
    );
  });

  it('a source from a link pins the protocols of every call that reaches the remote', () => {
    deepStrictEqual(
      [
        pinnedOf(
          cloneArguments('c1', {urlToClone: REPOSITORY_URL}, 'link', '/w/r'),
        ),
        pinnedOf(
          commitFetchArguments(
            'c1',
            REPOSITORY_URL,
            COMMIT_SHA,
            'link',
            '/w/r',
          ),
        ),
        deepenArguments('c1', REPOSITORY_URL, 'link', '/w/r').slice(11, 13),
      ],
      Array.from({length: 3}, () => ['-c', 'protocol.allow=never']),
    );
  });

  it('F-0701 5.0, BR-17: an empty folder is made, cloned into, and its configuration looked up before the history', async () => {
    deepStrictEqual(await sceneOf(() => undefined), {
      calls: [
        'holds',
        'mkdir',
        'clone',
        'test .devcontainer/devcontainer.json',
        'test .devcontainer.json',
        'deepen',
      ],
      logLines: [],
      outcome: {
        kind: 'ready',
        cloned: true,
        configuration: '.devcontainer.json',
        shallow: false,
      },
    });
  });

  it('BR-17: .devcontainer/devcontainer.json is taken when both exist, and no configuration at all is undefined', async () => {
    const [both, neither] = await Promise.all([
      sceneOf(short => (short.startsWith('test') ? exited(0) : undefined)),
      sceneOf(short => (short.startsWith('test') ? exited(1) : undefined)),
    ]);
    deepStrictEqual(
      [
        both.outcome,
        both.calls.includes('test .devcontainer.json'),
        neither.outcome,
      ],
      [
        {
          kind: 'ready',
          cloned: true,
          configuration: '.devcontainer/devcontainer.json',
          shallow: false,
        },
        false,
        {kind: 'ready', cloned: true, configuration: undefined, shallow: false},
      ],
    );
  });

  it('F-0702 BR-9, F-0701 BR-3: a folder that holds files is opened as it is: no clone, no fetch', async () => {
    deepStrictEqual(
      await sceneOf(short =>
        short === 'holds'
          ? exited(0)
          : short === 'shallow'
            ? exited(1)
            : undefined,
      ),
      {
        calls: [
          'holds',
          'test .devcontainer/devcontainer.json',
          'test .devcontainer.json',
          'shallow',
        ],
        logLines: [
          'the folder /workspaces/r holds files already and is opened as it is',
        ],
        outcome: {
          kind: 'ready',
          cloned: false,
          configuration: '.devcontainer.json',
          shallow: false,
        },
      },
    );
  });

  it('F-0702 AC-16, AC-17, BR-9, BR-10: a name that stays under /workspaces is reused when it holds files, and one that leaves it is cloned into as typed, with no check of it', async () => {
    function holding(short: string): ReturnType<EngineScript> {
      return short === 'holds' ? exited(0) : undefined;
    }
    const names = ['x/../y', 'a/b', '../../etc', '../w', '..', 'x/../../w'];
    const scenes = await Promise.all(
      names.map(name =>
        sceneOf(
          holding,
          {urlToClone: REPOSITORY_URL},
          undefined,
          [],
          'https://github.com',
          [],
          [],
          name,
        ),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [
        scene.calls[0],
        scene.outcome.kind === 'ready' && scene.outcome.cloned,
      ]),
      [
        ['holds', false],
        ['holds', false],
        ['mkdir', true],
        ['mkdir', true],
        ['mkdir', true],
        ['mkdir', true],
      ],
    );
  });

  it('F-0701 7.E2, AC-10: a failed clone gives git’s text, and a folder that can’t be made gives the engine’s', async () => {
    const [noBranch, noFolder] = await Promise.all([
      sceneOf(short =>
        short === 'clone'
          ? exited(
              128,
              '',
              "Cloning into '/workspaces/r'...\nfatal: Remote branch x not found in upstream origin\n",
            )
          : undefined,
      ),
      sceneOf(short =>
        short === 'mkdir' ? exited(1, '', 'read-only') : undefined,
      ),
    ]);
    deepStrictEqual(
      [
        noBranch.outcome,
        noBranch.calls.at(-1),
        noFolder.outcome,
        noFolder.calls.at(-1),
      ],
      [
        {
          kind: 'cloneFailed',
          detail:
            "Cloning into '/workspaces/r'...\nfatal: Remote branch x not found in upstream origin",
        },
        'clone',
        {kind: 'cloneFailed', detail: 'read-only'},
        'mkdir',
      ],
    );
  });

  it('F-0701 6.9 step 4: a commit is fetched and checked out after the clone, before the lookup', async () => {
    const scene = await sceneOf(() => undefined, {
      urlToClone: REPOSITORY_URL,
      ref: COMMIT_SHA,
      commit: true,
    });
    deepStrictEqual(scene.calls.slice(2, 5), ['clone', 'fetch', 'checkout']);
  });

  it('F-0701 7.E3, AC-11: a commit that can’t be fetched or checked out empties the folder, so a retry clones again', async () => {
    const commit: CloneRequest = {
      urlToClone: REPOSITORY_URL,
      ref: COMMIT_SHA,
      commit: true,
    };
    const [notFetched, notCheckedOut] = await Promise.all([
      sceneOf(
        short =>
          short === 'fetch' ? exited(128, '', 'not our ref') : undefined,
        commit,
      ),
      sceneOf(
        short =>
          short === 'checkout' ? exited(1, '', 'bad object') : undefined,
        commit,
      ),
    ]);
    deepStrictEqual(
      [notFetched, notCheckedOut.calls.slice(-2), notCheckedOut.logLines],
      [
        {
          calls: ['holds', 'mkdir', 'clone', 'fetch', 'empty'],
          logLines: ['the commit could not be checked out: not our ref'],
          outcome: {kind: 'checkoutFailed'},
        },
        ['checkout', 'empty'],
        ['the commit could not be checked out: bad object'],
      ],
    );
  });

  it('the log of a history that can’t be fetched keeps one line of the reason, without progress reports or the credentials of an address, and no more than 300 characters', async () => {
    const progress =
      'Receiving objects:  45% (9/20)\rReceiving objects: 100% (20/20)\r';
    const [credentials, long] = await Promise.all([
      sceneOf(short =>
        short === 'deepen'
          ? exited(
              128,
              '',
              `${progress}fatal: unable to access 'https://user:token@example.invalid/r.git/': refused\n${progress}`,
            )
          : undefined,
      ),
      sceneOf(short =>
        short === 'deepen'
          ? exited(128, '', `fatal: ${'word '.repeat(200)}`)
          : undefined,
      ),
    ]);
    deepStrictEqual(
      [
        credentials.logLines,
        long.logLines.find(line => line.startsWith('the whole'))?.length,
      ],
      [
        [
          "the whole history could not be fetched: fatal: unable to access 'https://example.invalid/r.git/': refused",
        ],
        'the whole history could not be fetched: '.length + 300,
      ],
    );
  });

  it('a history that can’t be fetched is logged, and the clone is still ready', async () => {
    const scene = await sceneOf(short =>
      short === 'deepen' ? exited(128, '', 'early EOF') : undefined,
    );
    deepStrictEqual(
      [scene.outcome, scene.logLines],
      [
        {
          kind: 'ready',
          cloned: true,
          configuration: '.devcontainer.json',
          shallow: true,
        },
        ['the whole history could not be fetched: early EOF'],
      ],
    );
  });

  it('F-0704 AC-35 (reuse-shallow): a reused working copy that is shallow is deepened, with the check and the log line, and a complete one runs no fetch', async () => {
    function reused(shallowStatus: number) {
      return (short: string) =>
        short === 'holds'
          ? exited(0)
          : short === 'shallow'
            ? exited(shallowStatus)
            : undefined;
    }
    const [shallow, complete] = await Promise.all([
      sceneOf(reused(0)),
      sceneOf(reused(1)),
    ]);
    deepStrictEqual(
      [
        shallow.calls.slice(-2),
        shallow.logLines,
        shallow.outcome,
        complete.calls.includes('deepen'),
        complete.outcome,
      ],
      [
        ['shallow', 'deepen'],
        [
          'the folder /workspaces/r holds files already and is opened as it is',
          'the working copy in /workspaces/r is shallow and is deepened',
        ],
        {
          kind: 'ready',
          cloned: false,
          configuration: '.devcontainer.json',
          shallow: false,
        },
        false,
        {
          kind: 'ready',
          cloned: false,
          configuration: '.devcontainer.json',
          shallow: false,
        },
      ],
    );
  });

  it('F-0704 AC-35, AC-34 (reuse-failed): a reused shallow copy whose deepening fails is still ready, shallow, and the failure is logged', async () => {
    const scene = await sceneOf(short =>
      short === 'holds'
        ? exited(0)
        : short === 'deepen'
          ? exited(128, '', 'early EOF')
          : undefined,
    );
    deepStrictEqual(
      [scene.outcome, scene.logLines.at(-1)],
      [
        {
          kind: 'ready',
          cloned: false,
          configuration: '.devcontainer.json',
          shallow: true,
        },
        'the whole history could not be fetched: early EOF',
      ],
    );
  });

  it('F-0704 AC-35: the shallow check is a git call that names the folder as safe and exits 0 for a shallow copy', () => {
    deepStrictEqual(shallowCheckArguments('c1', '/w/r'), [
      'exec',
      'c1',
      '/bin/sh',
      '-c',
      'test "$(git -c safe.directory="$0" -C "$0" rev-parse --is-shallow-repository)" = true',
      '/w/r',
    ]);
  });

  describe('the bound on the deepening', () => {
    /** A deepening whose process prints a chunk every `every` ms for `until` ms and then exits 0, or never exits until killed. */
    function scene(options: {
      every: number | undefined;
      until: number;
      stall: number;
    }): Promise<{outcome: CloneOutcome; killed: boolean; lines: string[]}> {
      const sink = new MemorySink();
      let killed = false;
      const scripted = scriptedEngine(shortOf, short => emptyFolder(short));
      const engine = {
        ...scripted.engine,
        spawn: () => {
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          const exit: {done: (status: number | undefined) => void} = {
            done: () => undefined,
          };
          const exitedAt = new Promise<number | undefined>(resolve => {
            exit.done = resolve;
          });
          const process: EngineProcess = {
            stdin: new PassThrough(),
            stdout,
            stderr,
            exited: exitedAt,
            kill: () => {
              killed = true;
              exit.done(undefined);
            },
          };
          const started = Date.now();
          const timer = setInterval(() => {
            if (options.every === undefined) {
              return;
            }
            if (Date.now() - started >= options.until) {
              clearInterval(timer);
              exit.done(0);
              return;
            }
            stderr.write('Receiving objects\n');
          }, options.every);
          void exitedAt.then(() => {
            clearInterval(timer);
          });
          return Promise.resolve({kind: 'spawned' as const, process});
        },
      };
      return cloneIntoVolume(
        {
          engine,
          options: scripted.options,
          deepenStallMilliseconds: options.stall,
          cloneBase: 'https://github.com',
          logger: createLogger(sink, {minimumLevel: () => 'info'}),
        },
        'c1',
        {urlToClone: REPOSITORY_URL},
        'typed',
        'r',
      ).then(outcome => ({
        outcome,
        killed,
        lines: sink.lines.map(line => line.message),
      }));
    }

    it('F-0704 AC-34 (stall): a fetch that prints nothing for the bound is killed and ends shallow, with the stall in the log', async () => {
      const {outcome, killed, lines} = await scene({
        every: undefined,
        until: 0,
        stall: 40,
      });
      deepStrictEqual(
        [outcome.kind === 'ready' && outcome.shallow, killed, lines],
        [
          true,
          true,
          ['the whole history could not be fetched: no progress for 0.04 s'],
        ],
      );
    });

    it('F-0704 AC-34 (progress): a fetch that keeps printing runs past the bound and ends complete', async () => {
      const {outcome, killed, lines} = await scene({
        every: 10,
        until: 150,
        stall: 60,
      });
      deepStrictEqual(
        [outcome.kind === 'ready' && outcome.shallow, killed, lines],
        [false, false, []],
      );
    });

    it('F-0704 AC-34: a spawn that fails ends shallow with the system’s message', async () => {
      const sink = new MemorySink();
      const scripted = scriptedEngine(shortOf, short => emptyFolder(short));
      const outcome = await cloneIntoVolume(
        {
          engine: {
            ...scripted.engine,
            spawn: () =>
              Promise.resolve({
                kind: 'failed' as const,
                detail: 'spawn docker ENOENT',
              }),
          },
          options: scripted.options,
          deepenStallMilliseconds: 1000,
          cloneBase: 'https://github.com',
          logger: createLogger(sink, {minimumLevel: () => 'info'}),
        },
        'c1',
        {urlToClone: REPOSITORY_URL},
        'typed',
        'r',
      );
      deepStrictEqual(
        [outcome, sink.lines.map(line => line.message)],
        [
          {
            kind: 'ready',
            cloned: true,
            configuration: '.devcontainer.json',
            shallow: true,
          },
          ['the whole history could not be fetched: spawn docker ENOENT'],
        ],
      );
    });
  });

  it('F-0703 BR-4, BR-5: the git calls of a head branch: remote, refspec, tracking checkout and the two configuration keys', () => {
    const gitCall = [
      'exec',
      '--env',
      'GIT_TERMINAL_PROMPT=0',
      'c1',
      '/bin/sh',
      '-c',
      'umask 022 && exec "$@"',
      'sh',
      'git',
    ];
    const fetch = headFetchArguments('c1', 'link', 'fork', 'a/b', '/w/r');
    deepStrictEqual(
      [
        remoteAddArguments(
          'c1',
          'fork',
          'https://github.com/fork/r.git',
          '/w/r',
        ),
        fetch.slice(9, 11),
        fetch.slice(-5),
        headCheckoutArguments('c1', 'fork', 'a/b', '/w/r'),
        configSetArguments(
          'c1',
          'remote.fork.github-pr-remote',
          'true',
          '/w/r',
        ),
      ],
      [
        [
          ...gitCall,
          '-C',
          '/w/r',
          'remote',
          'add',
          'fork',
          'https://github.com/fork/r.git',
        ],
        ['-c', 'protocol.allow=never'],
        [
          '-C',
          '/w/r',
          'fetch',
          'fork',
          '+refs/heads/a/b:refs/remotes/fork/a/b',
        ],
        [
          ...gitCall,
          '-C',
          '/w/r',
          'checkout',
          '-B',
          'a/b',
          '--track',
          'fork/a/b',
        ],
        [
          ...gitCall,
          '-C',
          '/w/r',
          'config',
          'remote.fork.github-pr-remote',
          'true',
        ],
      ],
    );
  });

  describe('the head branch of a pull request, after the base clone and before the configuration lookup', () => {
    const BASE = {number: 7, baseOwner: 'o', baseName: 'r'};
    const TAIL = [
      'test .devcontainer/devcontainer.json',
      'test .devcontainer.json',
      'deepen',
    ];

    /** The scene of a clone of the pull request whose head is `head`, with `script` answering the git steps. */
    function headScene(
      head: PullRequestHead,
      script: EngineScript = () => undefined,
    ) {
      return sceneOf(script, {
        urlToClone: REPOSITORY_URL,
        pullRequestId: '7',
        pullRequestCheckout: {...BASE, head},
      });
    }

    const FORK: PullRequestHead = {
      kind: 'fork',
      login: 'fork',
      cloneUrl: 'https://github.com/fork/r.git',
      branch: 'topic',
    };

    it('F-0703 AC-8, BR-4: a fork adds its remote, fetches and checks out its branch, and writes both keys', async () => {
      deepStrictEqual((await headScene(FORK)).calls, [
        'holds',
        'mkdir',
        'clone',
        'remote',
        'fetch',
        'checkout',
        'config',
        'config',
        ...TAIL,
      ]);
    });

    it('F-0703 BR-4: a fork’s remote is at its own GitHub address, or under the base the harness names', async () => {
      const published: string[] = [];
      const named: string[] = [];
      const request = {
        urlToClone: REPOSITORY_URL,
        pullRequestId: '7',
        pullRequestCheckout: {...BASE, head: FORK},
      };
      await sceneOf(
        () => undefined,
        request,
        undefined,
        [],
        'https://github.com',
        published,
      );
      await sceneOf(
        () => undefined,
        request,
        undefined,
        [],
        'http://10.0.0.1:80/git',
        named,
      );
      deepStrictEqual(
        [published, named],
        [
          ['https://github.com/fork/r.git'],
          ['http://10.0.0.1:80/git/fork/r.git'],
        ],
      );
    });

    it('F-0703 BR-5: the owner-number key ends with the segment as typed, never the number; a checkout with no segment is the checkout failure', async () => {
      const typed: string[] = [];
      const withoutSegment = await sceneOf(() => undefined, {
        urlToClone: REPOSITORY_URL,
        pullRequestCheckout: {...BASE, head: {kind: 'same', branch: 'topic'}},
      });
      await sceneOf(
        () => undefined,
        {
          urlToClone: REPOSITORY_URL,
          pullRequestId: '7abc',
          pullRequestCheckout: {...BASE, head: {kind: 'same', branch: 'topic'}},
        },
        undefined,
        [],
        'https://github.com',
        [],
        typed,
      );
      deepStrictEqual(
        [typed, withoutSegment.outcome.kind, withoutSegment.calls],
        [['o#r#7abc'], 'checkoutFailed', ['holds', 'mkdir', 'clone']],
      );
    });

    it('F-0703 AC-9, BR-5: the base repository’s own branch is checked out tracking origin, with one key and no remote', async () => {
      deepStrictEqual(
        (await headScene({kind: 'same', branch: 'topic'})).calls,
        ['holds', 'mkdir', 'clone', 'checkout', 'config', ...TAIL],
      );
    });

    it('F-0703 AC-10, 6.2: a head repository that no longer exists adds nothing, and the clone is ready', async () => {
      const scene = await headScene({kind: 'missing'});
      deepStrictEqual(
        [scene.calls, scene.outcome.kind],
        [['holds', 'mkdir', 'clone', ...TAIL], 'ready'],
      );
    });

    it('F-0703 7.E5: a branch that can’t be fetched leaves the clone as it is, with no emptying, and reports the checkout failed', async () => {
      const scene = await headScene(FORK, short =>
        short === 'fetch' ? exited(128) : undefined,
      );
      deepStrictEqual(
        [scene.calls, scene.outcome.kind],
        [['holds', 'mkdir', 'clone', 'remote', 'fetch'], 'checkoutFailed'],
      );
    });

    it('F-0703 7.E5: a same-repository branch that can’t be checked out leaves the clone as it is', async () => {
      const scene = await headScene({kind: 'same', branch: 'gone'}, short =>
        short === 'checkout' ? exited(1) : undefined,
      );
      deepStrictEqual(
        [scene.calls, scene.outcome.kind],
        [['holds', 'mkdir', 'clone', 'checkout'], 'checkoutFailed'],
      );
    });

    it('F-0703 7.E5: a head GitHub described unsafely runs no git step after the clone and reports the checkout failed', async () => {
      const scene = await headScene({kind: 'unusable'});
      deepStrictEqual(
        [scene.calls, scene.outcome.kind],
        [['holds', 'mkdir', 'clone'], 'checkoutFailed'],
      );
    });
  });
});
