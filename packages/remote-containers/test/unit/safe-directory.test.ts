import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {ScriptEnding} from 'lib-host/testing/recording-channel';
import type {EngineRunOutcome} from '../../src/engine/engine-host.ts';
import {
  addSafeDirectory,
  type HostOwner,
  ownerReadOf,
  windowsPathOf,
} from '../../src/personalization/safe-directory.ts';
import {endingChannel} from './ending-channel.fixture.ts';

const NEVER = new AbortController().signal;
const FOLDER = '/workspaces/work';
const REFUSAL = `fatal: detected dubious ownership in repository at '${FOLDER}'`;

/** What a scene's container answers; the defaults are a refusal, a bind mount of the folder and a host folder owned by the host user. */
interface Scene {
  gitStep?: {ending?: ScriptEnding; lines: string[]};
  mounts?: unknown;
  /** Text for the mounts that is not JSON. */
  mountsText?: string;
  /** The engine throws instead of answering. */
  throws?: boolean;
  mountsStatus?: number;
  owner?: HostOwner;
  listed?: EngineRunOutcome;
  added?: EngineRunOutcome;
  folder?: string;
}

const MOUNT = [
  {Type: 'bind', Source: '/host/work', Destination: '/workspaces/work'},
];

function answered(status: number, stdout = '', stderr = ''): EngineRunOutcome {
  return {kind: 'ran', status, stdout, stderr};
}

/** Runs the step over the scene and gives what the container was asked and what the log says. */
async function run(scene: Scene = {}) {
  const sink = new MemorySink();
  const calls: string[][] = [];
  const owned: string[] = [];
  const channel = endingChannel(
    scene.gitStep?.ending ?? {kind: 'exit', status: 128},
    scene.gitStep?.lines ?? [REFUSAL],
  );
  await addSafeDirectory({
    channel,
    engine: {
      engine: {
        run: (argv: readonly string[]) => {
          calls.push([...argv]);
          if (scene.throws === true) {
            throw new Error('the engine fell over');
          }
          if (argv[0] === 'inspect') {
            return Promise.resolve(
              answered(
                scene.mountsStatus ?? 0,
                scene.mountsText ?? JSON.stringify(scene.mounts ?? MOUNT),
              ),
            );
          }
          return Promise.resolve(
            argv.includes('--add')
              ? (scene.added ?? answered(0))
              : (scene.listed ?? answered(1)),
          );
        },
      },
      options: {cancellation: NEVER},
    },
    container: 'c1',
    folder: scene.folder ?? FOLDER,
    ownerOf: source => {
      owned.push(source);
      return Promise.resolve(scene.owner ?? 'owned');
    },
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
    cancellation: NEVER,
  });
  return {
    asked: channel.calls.length,
    calls,
    owned,
    log: sink.lines.map(line => line.message),
    added: calls.filter(call => call.includes('--add')),
  };
}

describe('the Git safe directory of the workspace folder (F-0411 BR-13)', () => {
  it('F-0411 BR-13 (safe-refused-owned): a folder Git refuses for its owner, on a host folder of the host user, is added once to the system list as root, in argv, by the path Git names', async () => {
    const seen = await run();
    deepStrictEqual(
      [seen.added, seen.owned],
      [
        [
          [
            'exec',
            '-u',
            'root',
            'c1',
            'git',
            'config',
            '--system',
            '--add',
            'safe.directory',
            FOLDER,
          ],
        ],
        ['/host/work'],
      ],
    );
  });

  it('F-0411 BR-13 (safe-listed): a folder the system list holds already is not added again', async () => {
    const seen = await run({listed: answered(0, `/other\n${FOLDER}\n`)});
    deepStrictEqual(
      [seen.added, seen.log.at(-1)],
      [[], `safe directory: ${FOLDER} is listed already`],
    );
  });

  it('F-0411 BR-13 (safe-foreign): a host folder that is not the host user’s gets no entry, and one line says so', async () => {
    const seen = await run({owner: 'foreign'});
    deepStrictEqual(
      [seen.added, seen.log.at(-1)],
      [
        [],
        `safe directory: ${FOLDER} is left as it is: its host folder is not the host user’s`,
      ],
    );
  });

  it('F-0411 BR-13 (safe-unreadable): a host owner that cannot be read gets no entry, and one line says so', async () => {
    const seen = await run({owner: 'unreadable'});
    deepStrictEqual(
      [seen.added, seen.log.at(-1)],
      [
        [],
        `safe directory: ${FOLDER} is left as it is: its host owner could not be read`,
      ],
    );
  });

  it('F-0411 BR-13 (safe-accepted): a folder Git accepts is not touched as root, and the line says Git accepts it', async () => {
    const seen = await run({
      gitStep: {ending: {kind: 'exit', status: 0}, lines: [FOLDER]},
    });
    deepStrictEqual(
      [seen.calls, seen.log],
      [[], [`safe directory: Git accepts ${FOLDER}`]],
    );
  });

  it('F-0411 BR-13 (safe-no-git): a container with no git gets no entry, and one line says so', async () => {
    const seen = await run({
      gitStep: {
        ending: {kind: 'exit', status: 0},
        lines: ['remote-oss: no git'],
      },
    });
    deepStrictEqual(
      [seen.calls, seen.log],
      [
        [],
        [
          `safe directory: the container has no git, so ${FOLDER} is left as it is`,
        ],
      ],
    );
  });

  it('F-0411 BR-13 (safe-outside): a path Git names outside the workspace mount gets no entry', async () => {
    const seen = await run({
      gitStep: {
        lines: ["fatal: detected dubious ownership in repository at '/etc'"],
      },
    });
    deepStrictEqual(
      [seen.added, seen.owned, seen.log.at(-1)],
      [
        [],
        [],
        'safe directory: /etc is not in the workspace mount, so it is left as it is',
      ],
    );
  });

  it('F-0411 BR-13 (safe-worktree): a worktree’s own folder is added, and never the main repository’s', async () => {
    const mounts = [
      ...MOUNT,
      {Type: 'bind', Source: '/host/tree', Destination: '/workspaces/tree'},
    ];
    const seen = await run({
      folder: '/workspaces/tree',
      mounts,
      gitStep: {
        lines: [
          "fatal: detected dubious ownership in repository at '/workspaces/tree'",
        ],
      },
    });
    deepStrictEqual(
      [seen.added.map(call => call.at(-1)), seen.owned],
      [['/workspaces/tree'], ['/host/tree']],
    );
  });

  it('F-0411 BR-13 (safe-foreign-root): the owner is asked about the mount’s source, whether the mount is a git root above the opened folder or a configured workspace mount, and a foreign source gets no entry', async () => {
    const gitRoot = await run({
      folder: '/workspaces/repo/sub',
      owner: 'foreign',
      mounts: [
        {
          Type: 'bind',
          Source: '/run/desktop/mnt/host/c/Users/other/repo',
          Destination: '/workspaces/repo',
        },
      ],
      gitStep: {
        lines: [
          "fatal: detected dubious ownership in repository at '/workspaces/repo'",
        ],
      },
    });
    const configured = await run({
      folder: '/work',
      owner: 'foreign',
      mounts: [{Type: 'bind', Source: '/srv/foreign', Destination: '/work'}],
      gitStep: {
        lines: ["fatal: detected dubious ownership in repository at '/work'"],
      },
    });
    deepStrictEqual(
      [gitRoot.owned, gitRoot.added, configured.owned, configured.added],
      [['/run/desktop/mnt/host/c/Users/other/repo'], [], ['/srv/foreign'], []],
    );
  });

  it('F-0411 BR-13 (safe-no-bind): a workspace that no bind mount holds, a volume’s, gets no entry', async () => {
    const seen = await run({
      mounts: [
        {Type: 'volume', Source: 'v', Destination: '/workspaces'},
        {Type: 'bind', Source: '/host/other', Destination: '/other'},
      ],
    });
    deepStrictEqual([seen.added, seen.owned], [[], []]);
  });

  it('F-0411 BR-13 (safe-mounts-failed): mounts that cannot be read, or are not a list, give no entry and one line', async () => {
    const failed = await run({mountsStatus: 1});
    const unlisted = await run({mounts: 'none'});
    const garbled = await run({mountsText: 'not json'});
    deepStrictEqual(
      [
        failed.added,
        failed.log
          .at(-1)
          ?.startsWith('safe directory: the mounts could not be read'),
        unlisted.added,
        garbled.added,
        garbled.log.at(-1),
      ],
      [
        [],
        true,
        [],
        [],
        'safe directory: the mounts could not be read: the mounts are not JSON',
      ],
    );
  });

  it('F-0411 BR-13 (safe-git-unasked): a Git step that cannot run, or whose refusal is for another reason, gives no entry and one line', async () => {
    const unasked = await run({
      gitStep: {
        ending: {
          kind: 'fail',
          failure: {kind: 'spawnFailed', detail: 'no shell'},
        },
        lines: [],
      },
    });
    const other = await run({
      gitStep: {lines: ['fatal: not a git repository']},
    });
    deepStrictEqual(
      [unasked.calls, unasked.log, other.calls, other.log],
      [
        [],
        [`safe directory: Git was not asked about ${FOLDER}: no shell`],
        [],
        [
          `safe directory: Git refused ${FOLDER} for a reason other than its owner`,
        ],
      ],
    );
  });

  it('F-0411 BR-13 (safe-root-failed): a step as root that fails is one line, and the step resolves', async () => {
    const listFailed = await run({listed: answered(2, '', 'no git here')});
    const addFailed = await run({added: answered(1, '', 'read-only')});
    const unreachable = await run({
      listed: {kind: 'failed', detail: 'spawn docker ENOENT'},
    });
    const silent = await run({listed: answered(2)});
    const thrown = await run({throws: true});
    deepStrictEqual(
      [
        listFailed.log.at(-1),
        addFailed.log.at(-1),
        unreachable.log.at(-1),
        silent.log.at(-1),
        thrown.log.at(-1),
      ],
      [
        'safe directory: the list could not be read: no git here',
        `safe directory: ${FOLDER} was not added: read-only`,
        'safe directory: the list could not be read: spawn docker ENOENT',
        'safe directory: the list could not be read: git exited with 2',
        `safe directory: ${FOLDER} was not checked: Error: the engine fell over`,
      ],
    );
  });
});

describe('the host owner read of the safe directory (F-0411 BR-13)', () => {
  it('F-0411 BR-13 (owner-read): the folder goes to the host as an argument on POSIX and as a variable on Windows, never into the script text, and what the host prints is the answer', async () => {
    const asked: Array<[string, readonly string[], Record<string, string>]> =
      [];
    function reading(
      platform: 'posix' | 'windows',
      printed: string,
      status = 0,
    ) {
      return ownerReadOf(platform, (program, argv, environment) => {
        asked.push([program, argv, environment]);
        return Promise.resolve({status, stdout: `${printed}\n`});
      });
    }
    const oddFolder = "C:\\work\\it's $x `y`";
    const answers = [
      await reading('posix', 'owned')("/host/it's $x"),
      await reading('windows', 'foreign')(oddFolder),
      await reading('posix', 'who')('/host/work'),
      await reading('posix', 'owned', 3)('/host/work'),
    ];
    deepStrictEqual(
      [
        answers,
        asked[0]?.[1].at(-1),
        asked[0]?.[1].slice(0, 3).join(' ').includes('/host'),
        asked[1]?.[0],
        asked[1]?.[1].some(text => text.includes('work')),
        asked[1]?.[2],
      ],
      [
        ['owned', 'foreign', 'unreadable', 'unreadable'],
        "/host/it's $x",
        false,
        'powershell',
        false,
        {REMOTE_OSS_FOLDER: oddFolder},
      ],
    );
  });

  it('F-0411 BR-13 (owner-unrun): a host program that cannot run is an unreadable owner', async () => {
    deepStrictEqual(
      await ownerReadOf('posix', () => Promise.resolve(undefined))(
        '/host/work',
      ),
      'unreadable',
    );
  });
});

describe('the Windows path of a mount source (F-0411 BR-13)', () => {
  it('F-0411 BR-13 (windows-path): a path with a drive letter stands as it is, the drive folders of the engine map back to it, and anything else is no Windows path', () => {
    deepStrictEqual(
      [
        'C:\\Users\\me\\repo',
        'c:/Users/me/repo',
        '/run/desktop/mnt/host/c/Users/me/my repo',
        '/host_mnt/d/work',
        '/mnt/e',
        '/home/me/repo',
        '/run/desktop/mnt/host/wsl/docker-desktop-bind-mounts/x',
      ].map(windowsPathOf),
      [
        'C:\\Users\\me\\repo',
        'c:/Users/me/repo',
        'C:\\Users\\me\\my repo',
        'D:\\work',
        'E:\\',
        undefined,
        undefined,
      ],
    );
  });

  it('F-0411 BR-13 (windows-unmapped): a source with no Windows path is an unreadable owner and no host program runs', async () => {
    const asked: string[] = [];
    const answer = await ownerReadOf('windows', program => {
      asked.push(program);
      return Promise.resolve({status: 0, stdout: 'owned\n'});
    })('/home/me/repo');
    deepStrictEqual([answer, asked], ['unreadable', []]);
  });
});
