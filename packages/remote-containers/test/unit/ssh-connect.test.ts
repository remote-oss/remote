import {deepStrictEqual} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {DecodedTarget} from 'lib-authority';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {ExecServer} from 'lib-server';
import {localExecServer} from 'lib-server/testing/local-exec-server';
import {CONTEXT_NAMES} from '../../src/cli/cli-paths.ts';
import type {CliBridge} from '../../src/cli/cli-bridge.ts';
import type {CliTarget} from '../../src/cli/cli-arguments.ts';
import type {PlaceRequest, PlaceResult} from '../../src/cli/placed-cli.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {sshHostOf} from '../../src/connect/ssh-connect.ts';

const NEVER = new AbortController().signal;

/** A CLI placed on the host, as the placement port answers. */
const PLACED_CLI = {
  node: '/srv/node',
  entry: '/srv/cli/devcontainer.js',
  preload: '/srv/cli/preload.js',
  editorModules: ['/srv/node_modules'],
};

const TARGET: CliTarget = {
  workspaceFolder: '/home/dev/proj',
  configFile: '/home/dev/proj/.devcontainer/devcontainer.json',
  dockerPath: 'docker',
  idLabels: [],
  mountWorkspaceGitRoot: true,
  mountGitWorktreeCommonDir: false,
  features: {defaultFeatures: {}, lockfile: true},
  mounts: [],
  logLevel: 'info',
};

const OUTER: DecodedTarget = {
  family: 'ssh-remote',
  target: {kind: 'plain', text: 'devbox'},
  rawHostString: 'devbox',
};

const CLIENT = {
  cliFolder: '/ext/dist/devcontainers-cli',
  preload: '/ext/dist/cli-preload.js',
  programs: {},
  hashes: {'devcontainer.js': 'a'.repeat(64)},
};

/** What an exec server was asked to make, write and remove, and whether its writes fail. */
interface HostTree {
  folders: string[];
  removed: string[];
  written: Record<string, string>;
  failWrite: boolean;
  /** The temporary folder of the host's shell, when its spawns run for real on this machine. */
  shell?: string;
}

/** An exec server that answers `env` with `environment` (or refuses it) and has `files`. */
function serverOf(
  environment: Record<string, string> | Error,
  files: Record<string, string> = {},
  osPlatform = 'linux',
  reads: string[] = [],
  spawned: string[][] = [],
  tree: HostTree = {folders: [], removed: [], written: {}, failWrite: false},
  environments: Array<Record<string, string> | undefined> = [],
): ExecServer {
  return {
    spawn: (
      program: string,
      programArguments: string[],
      options?: {env?: Record<string, string>},
    ) => {
      spawned.push([program, ...programArguments]);
      environments.push(options?.env);
      return tree.shell === undefined
        ? Promise.reject(new Error('the host refused the spawn'))
        : localExecServer({
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            HOME: tree.shell,
            TMPDIR: tree.shell,
          }).spawn(program, programArguments, options);
    },
    env: () =>
      environment instanceof Error
        ? Promise.reject(environment)
        : Promise.resolve({env: environment, osPlatform, osRelease: ''}),
    // eslint-disable-next-line id-length -- the exec server's member is named fs
    fs: {
      mkdirp: (place: string) => {
        tree.folders.push(place);
        return Promise.resolve();
      },
      // eslint-disable-next-line id-length -- the exec server's member is named rm
      rm: (place: string) => {
        tree.removed.push(place);
        return Promise.resolve();
      },
      write: (place: string) => {
        if (tree.failWrite) {
          return Promise.reject(new Error('the host refused the write'));
        }
        const chunks: string[] = [];
        return Promise.resolve({
          stream: {
            write: (data: Uint8Array) => {
              chunks.push(Buffer.from(data).toString('utf8'));
            },
            end: () => {
              tree.written[place] = chunks.join('');
            },
          },
          done: Promise.resolve(),
        });
      },
      stat: (place: string) =>
        place in files
          ? Promise.resolve({})
          : Promise.reject(new Error('no such file')),
      read: (place: string) => {
        reads.push(place);
        const text = files[place] ?? '';
        return Promise.resolve({
          onDidReceiveMessage: (listener: (data: Uint8Array) => void) => {
            listener(Buffer.from(text.slice(0, 3)));
            listener(Buffer.from(text.slice(3)));
            return {dispose: () => undefined};
          },
          onEnd: Promise.resolve(),
        });
      },
    },
  } as unknown as ExecServer;
}

/** The SSH side over `server`, with its records: the placements asked and the log. */
function composed(
  server: ExecServer,
  options: {
    client?: PlaceRequest['client'] | undefined;
    tokens?: string[];
    placement?: PlaceResult;
    setting?: unknown;
    outer?: DecodedTarget | undefined;
  } = {},
) {
  const placements: PlaceRequest[] = [];
  const sink = new MemorySink();
  const made = sshHostOf(
    {
      place: request => {
        placements.push(request);
        request.onPhase('installing');
        request.onDownloadPercent(50);
        options.tokens?.push(request.newToken());
        return Promise.resolve(
          options.placement ?? {
            kind: 'failed',
            failure: {
              kind: 'cliNotPlaced',
            } as unknown as Extract<PlaceResult, {kind: 'failed'}>['failure'],
          },
        );
      },
      clientCli: () =>
        Promise.resolve('client' in options ? options.client : CLIENT),
      version: '1.0.0',
      newToken: () => 'token',
      installSetting: () => options.setting,
      leases: new WeakMap(),
      acquireHelper: () => Promise.reject(new Error('no helper in these rows')),
      newNonce: () => 'nonce',
      logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    },
    server,
    'outer' in options ? options.outer : OUTER,
  );
  return {made, placements, sink};
}

/** The host, which the row expects to have been made. */
async function hostOf(made: ReturnType<typeof composed>['made']) {
  const host = await made;
  if ('kind' in host) {
    throw new Error(host.detail);
  }
  return host;
}

/** The `COMPOSE_FILE` the CLI of a `platform` host is run with when `bridgeOf` makes the bridge that reads `target`, the host having `files`. */
async function composeFileOfRun(
  platform: string,
  files: Record<string, string>,
  bridgeOf: (host: Awaited<ReturnType<typeof hostOf>>) => CliBridge,
  target: CliTarget,
): Promise<string | undefined> {
  const environments: Array<Record<string, string> | undefined> = [];
  const {made} = composed(
    serverOf(
      {USER: 'dev'},
      files,
      platform,
      [],
      [],
      {folders: [], removed: [], written: {}, failWrite: false},
      environments,
    ),
    {placement: {kind: 'placed', placed: PLACED_CLI}},
  );
  await bridgeOf(await hostOf(made)).readConfiguration(
    target,
    undefined,
    () => undefined,
    NEVER,
  );
  return environments[0]?.COMPOSE_FILE;
}

describe('the SSH side of the connector (card #3245)', () => {
  it('F-1302 7.E1: an exec server that cannot give its environment, or whose host names no user, makes no host and says why', async () => {
    const refused = await composed(serverOf(new Error('closed'))).made;
    const nobody = await composed(serverOf({PATH: '/usr/bin'})).made;
    deepStrictEqual(
      [refused, nobody],
      [
        {kind: 'failed', detail: 'closed'},
        {kind: 'failed', detail: 'the SSH host names no user'},
      ],
    );
  });

  it('F-1302 BR-4: a file exists on the host when the exec server can stat it', async () => {
    const server = serverOf(
      {USER: 'dev'},
      {
        '/home/dev/proj': '',
        '/home/dev/proj/.devcontainer/devcontainer.json': '{"image":"alpine"}',
      },
    );
    const host = await hostOf(composed(server).made);
    deepStrictEqual(
      [
        await host.pathExists('/home/dev/proj'),
        await host.pathExists('/home/other'),
      ],
      [true, false],
    );
  });

  it('F-1302 BR-3: a read reads the configuration from the host, places the CLI for the host’s user, over a channel named for the SSH alias, with the install folder the setting names for it', async () => {
    const reads: string[] = [];
    const {made, placements} = composed(
      serverOf(
        {LOGNAME: 'dev'},
        {[TARGET.configFile]: '{"image":"alpine"}'},
        'linux',
        reads,
      ),
      {setting: {devbox: '/data/servers'}},
    );
    const host = await hostOf(made);
    const result = await host
      .cliFor({})
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      [
        reads,
        result.kind,
        placements.map(each => [
          each.remoteUser,
          each.version,
          each.installRoot,
          each.client,
          each.channel.identity(),
          each.channel.platformHint(),
        ]),
      ],
      [
        [TARGET.configFile],
        'spawnFailed',
        [['dev', '1.0.0', '/data/servers', CLIENT, 'devbox', 'linux']],
      ],
    );
  });

  it('F-1302: a macOS host and a window with no outer hop give their own hint and name; an unknown platform gives none', async () => {
    const hints: string[] = [];
    for (const [platform, outer] of [
      ['darwin', OUTER],
      ['freebsd', undefined],
    ] as const) {
      const {made, placements} = composed(
        serverOf({USER: 'dev'}, {}, platform),
        {outer},
      );
      await (
        await hostOf(made)
      )
        .cliFor({})
        .readConfiguration(TARGET, undefined, () => undefined, NEVER);
      hints.push(
        `${placements[0]?.channel.platformHint() ?? ''} ${placements[0]?.channel.identity() ?? ''}`,
      );
    }
    deepStrictEqual(hints, ['macOS devbox', 'unknown the SSH host']);
  });

  it('F-1302 BR-5: the docker of the host is the one named, started through the exec server with the arguments given, and a host that refuses the spawn is a failed run', async () => {
    const spawned: string[][] = [];
    const host = await hostOf(
      composed(serverOf({USER: 'dev'}, {}, 'linux', [], spawned)).made,
    );
    const outcome = await host
      .engineFor('/opt/bin/docker')
      .run(['ps', '-a'], {kind: 'none'}, {cancellation: NEVER});
    deepStrictEqual(
      [outcome, spawned.map(each => each.slice(-3))],
      [
        {kind: 'failed', detail: 'the host refused the spawn'},
        [['/opt/bin/docker', 'ps', '-a']],
      ],
    );
  });

  it('F-1302 BR-3: the CLI placed on the host is run through the exec server with the node it was placed beside, and the token of a placement is the one the SSH side was given', async () => {
    const spawned: string[][] = [];
    const tokens: string[] = [];
    const {made} = composed(serverOf({USER: 'dev'}, {}, 'linux', [], spawned), {
      tokens,
      placement: {
        kind: 'placed',
        placed: {
          node: '/srv/node',
          entry: '/srv/cli/devcontainer.js',
          preload: '/srv/cli/preload.js',
          editorModules: ['/srv/node_modules'],
        },
      },
    });
    const result = await (
      await hostOf(made)
    )
      .cliFor({})
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      [result.kind, tokens, spawned[0]?.slice(4, 5)],
      ['spawnFailed', ['token'], ['/srv/node']],
    );
  });

  it('F-0705 AC-26: the variables a bridge was made with reach the CLI the host runs, the ones with no value left out and the ones of the run on top', async () => {
    const environments: Array<Record<string, string> | undefined> = [];
    const {made} = composed(
      serverOf(
        {USER: 'dev'},
        {},
        'linux',
        [],
        [],
        {folders: [], removed: [], written: {}, failWrite: false},
        environments,
      ),
      {
        placement: {
          kind: 'placed',
          placed: {
            node: '/srv/node',
            entry: '/srv/cli/devcontainer.js',
            preload: '/srv/cli/preload.js',
            editorModules: ['/srv/node_modules'],
          },
        },
      },
    );
    await (
      await hostOf(made)
    )
      .cliFor({REMOTE_OSS_INSPECT_VOLUME: 'data', UNSET: undefined})
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      [
        environments[0]?.REMOTE_OSS_INSPECT_VOLUME,
        environments[0] !== undefined && 'UNSET' in environments[0],
      ],
      ['data', false],
    );
  });

  it('F-0413 6.4a (c5999-ssh-delimiter): the Compose file list a bridge gives the CLI the SSH host runs is joined with the delimiter of the host’s platform, `;` for Windows and `:` for any other', async () => {
    const lists: Array<string | undefined> = [];
    for (const platform of ['win32', 'linux', 'darwin']) {
      const separator = platform === 'win32' ? '\\' : '/';
      const folder = platform === 'win32' ? 'C:\\proj' : '/home/dev/proj';
      const target = {
        ...TARGET,
        workspaceFolder: folder,
        configFile: `${folder}${separator}devcontainer.json`,
      };
      lists.push(
        await composeFileOfRun(
          platform,
          {
            [target.configFile]: '{"dockerComposeFile": [], "service": "app"}',
            [`${folder}${separator}.env`]:
              'COMPOSE_FILE=a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n',
          },
          host => host.cliFor({}),
          target,
        ),
      );
    }
    deepStrictEqual(lists, ['a.yml;b.yml', 'a.yml:b.yml', 'a.yml:b.yml']);
  });

  it('F-1302 7.E1: an exec server that refuses its environment with a text that is no error makes no host, and says that text', async () => {
    const server = serverOf({USER: 'dev'});
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
    server.env = () => Promise.reject('closed by the host');
    deepStrictEqual(await composed(server).made, {
      kind: 'failed',
      detail: 'closed by the host',
    });
  });

  it('F-1302 7.E3: a CLI whose hashes cannot be read, and a placement that fails, are a spawn that failed, each with its line in the log', async () => {
    const noHashes = composed(serverOf({USER: 'dev'}), {client: undefined});
    const failed = composed(serverOf({USER: 'dev'}));
    const kinds: string[] = [];
    for (const scene of [noHashes, failed]) {
      const result = await (
        await hostOf(scene.made)
      )
        .cliFor({})
        .readConfiguration(TARGET, undefined, () => undefined, NEVER);
      kinds.push(result.kind);
    }
    deepStrictEqual(
      [
        kinds,
        noHashes.sink.lines.map(line => line.message),
        failed.sink.lines.map(line => line.message),
      ],
      [
        ['spawnFailed', 'spawnFailed'],
        ["the dev container CLI's packaged hashes could not be read"],
        ['the dev container CLI was not placed on the SSH host devbox'],
      ],
    );
  });

  describeHostScriptRuns('a folder made on the host', () => {
    let temporary = '';
    let root = '';
    let sources: {dockerfile: string; cliFolder: string; preload: string};
    beforeEach(() => {
      temporary = mkdtempSync(path.join(os.tmpdir(), 'ssh-host-tmp-'));
      root = mkdtempSync(path.join(os.tmpdir(), 'ssh-context-'));
      mkdirSync(path.join(root, 'cli', 'lib'), {recursive: true});
      writeFileSync(path.join(root, 'Dockerfile'), 'FROM x');
      writeFileSync(path.join(root, 'preload.js'), 'preload');
      writeFileSync(path.join(root, 'cli', 'main.js'), 'main');
      writeFileSync(path.join(root, 'cli', 'lib', 'inner.js'), 'inner');
      sources = {
        dockerfile: path.join(root, 'Dockerfile'),
        cliFolder: path.join(root, 'cli'),
        preload: path.join(root, 'preload.js'),
      };
    });
    afterEach(() => {
      rmSync(temporary, {recursive: true, force: true});
      rmSync(root, {recursive: true, force: true});
    });

    /** The host whose shell runs here with `temporary` as its temporary folder, and what its exec server was asked. */
    async function hostOnThisMachine(failWrite = false) {
      const tree: HostTree = {
        folders: [],
        removed: [],
        written: {},
        failWrite,
        shell: temporary,
      };
      const host = await hostOf(
        composed(serverOf({USER: 'dev'}, {}, 'linux', [], [], tree)).made,
      );
      return {host, tree};
    }

    it('F-1005 AC-19, AC-40: the Docker configuration of the host is the text of `.docker/config.json` in the home of the host’s user, and none when the file is not there', async () => {
      const {host} = await hostOnThisMachine();
      const absent = await host.dockerConfiguration(NEVER);
      mkdirSync(path.join(temporary, '.docker'));
      writeFileSync(
        path.join(temporary, '.docker', 'config.json'),
        '{"credsStore": "desktop"}',
      );
      deepStrictEqual(
        [absent, await host.dockerConfiguration(NEVER)],
        [undefined, '{"credsStore": "desktop"}'],
      );
    });

    it('F-1302 AC-12: a stand-in is a new folder of the host user alone, made by the host’s shell, never the same twice, never through mkdirp, and removed through the exec server', async () => {
      const {host, tree} = await hostOnThisMachine();
      const first = await host.standIn();
      const second = await host.standIn();
      await first.dispose();
      deepStrictEqual(
        [
          [first.folder, second.folder].map(folder => path.dirname(folder)),
          first.folder === second.folder,
          /^remote-containers-stand-in-[A-Za-z0-9]{8}$/u.test(
            path.basename(first.folder),
          ),
          [first.folder, second.folder].map(
            folder => statSync(folder).mode & 0o777,
          ),
          tree.folders,
          tree.removed,
        ],
        [
          [temporary, temporary],
          false,
          true,
          [0o700, 0o700],
          [],
          [first.folder],
        ],
      );
    });

    it('F-1302 AC-12: a build context holds the Dockerfile, the preload and the CLI folder with its subfolders, in a folder of the host user alone, and is removed by dispose', async () => {
      const {host, tree} = await hostOnThisMachine();
      const context = await host.buildContext(sources);
      await context.dispose();
      const {folder} = context;
      deepStrictEqual(
        [
          path.dirname(folder),
          statSync(path.dirname(folder)).mode & 0o777 ? 'made' : '',
          tree.written,
          tree.removed,
        ],
        [
          temporary,
          'made',
          {
            [`${folder}/Dockerfile`]: 'FROM x',
            [`${folder}/${CONTEXT_NAMES.preload}`]: 'preload',
            [`${folder}/${CONTEXT_NAMES.cliFolder}/main.js`]: 'main',
            [`${folder}/${CONTEXT_NAMES.cliFolder}/lib/inner.js`]: 'inner',
          },
          [folder],
        ],
      );
    });

    it('F-0705 AC-26: the explore definition’s ports are the host’s own storage folder: its files are looked for through the exec server and written under folders made for them', async () => {
      const tree: HostTree = {
        folders: [],
        removed: [],
        written: {},
        failWrite: false,
        shell: temporary,
      };
      const host = await hostOf(
        composed(
          serverOf(
            {USER: 'dev'},
            {'/home/dev/present': ''},
            'linux',
            [],
            [],
            tree,
          ),
          {},
        ).made,
      );
      const storage = await host.exploreStorage();
      await storage.write('/store/a/b.json', '{}');
      deepStrictEqual(
        [
          path.basename(storage.storageFolder),
          storage.join('/a', 'b'),
          await storage.exists('/home/dev/present'),
          await storage.exists('/home/dev/absent'),
          tree.folders,
          tree.written,
        ],
        [
          'remote-containers',
          '/a/b',
          true,
          false,
          ['/store/a'],
          {'/store/a/b.json': '{}'},
        ],
      );
    });

    it('F-1302 AC-12: a write the host refuses removes the context and fails with the refusal', async () => {
      const {host, tree} = await hostOnThisMachine(true);
      const refusal = await host.buildContext(sources).then(
        () => 'resolved',
        (error: unknown) => (error instanceof Error ? error.message : ''),
      );
      deepStrictEqual(
        [refusal, tree.removed.map(folder => path.dirname(folder))],
        ['the host refused the write', [temporary]],
      );
    });
  });

  it('F-1302 AC-12: a volume’s bridge reads the configuration from the volume’s text, not from a file of the host, and places the CLI there', async () => {
    const reads: string[] = [];
    const {made, placements} = composed(
      serverOf({USER: 'dev'}, {}, 'linux', reads),
    );
    const host = await hostOf(made);
    const result = await host
      .volumeBridgeFor(
        {},
        {configText: '{"image":"alpine"}', rewrite: () => undefined},
      )
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      [reads, result.kind, placements.length],
      [[], 'spawnFailed', 1],
    );
  });

  it('F-0413 6.4a (c5999-ssh-volume): a volume’s bridge leaves the editor’s Compose file list as it is, since its files are the volume’s text', async () => {
    deepStrictEqual(
      await composeFileOfRun(
        'linux',
        {},
        host =>
          host.volumeBridgeFor(
            {COMPOSE_FILE: 'a.yml,b.yml', COMPOSE_PATH_SEPARATOR: ','},
            {
              configText: '{"dockerComposeFile": [], "service": "app"}',
              rewrite: () => undefined,
            },
          ),
        TARGET,
      ),
      'a.yml,b.yml',
    );
  });
});
