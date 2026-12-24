import {deepStrictEqual} from 'node:assert';
import type {Failed} from 'lib-authority';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {BootstrapCli} from '../../src/cli/bootstrap-cli.ts';
import {containerSetupFailed, volumeLeft} from '../../src/connect/failures.ts';
import type {ContainerOutcome} from '../../src/lifecycle/container-lifecycle.ts';
import {
  resolveVolume,
  type VolumeContainerRequest,
  type VolumeResolution,
} from '../../src/volumes/volume-resolve.ts';
import type {ExternalConfiguration} from '../../src/volumes/external-configuration.ts';
import type {DevContainerVolume} from '../../src/volumes/volume-payload.ts';
import {
  type EngineScript,
  exited,
  scriptedEngine,
} from './engine-script.fixture.ts';

const READY: ContainerOutcome = {
  kind: 'ready',
  containerId: 'dev1',
  remoteUser: 'node',
  remoteWorkspaceFolder: '/workspaces/r',
  volumeMounted: true,
  created: true,
};

const TARGET: DevContainerVolume = {
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: '__UNIQUE__',
  folder: 'r',
  cloneInfo: {urlToClone: 'https://github.com/o/r'},
  inspectVolume: false,
};

/** The short form of a call: git by its step and whether its protocols were pinned, the other checks by what they do. */
function shortOf(argv: readonly string[]): string {
  if (argv[0] !== 'exec') {
    return argv.slice(0, 2).join(' ');
  }
  const script = argv.at(-2) ?? '';
  const steps: Array<[boolean, string]> = [
    [script.includes('command -v'), `tool ${String(argv.at(-1))}`],
    [script.includes('ls -A'), 'holds'],
    [argv.includes('--tags'), 'deepen'],
    [
      argv.includes('clone'),
      argv.includes('protocol.allow=never') ? 'clone pinned' : 'clone',
    ],
    [script.includes('mkdir'), 'mkdir'],
    [argv.includes('cat'), 'cat'],
    [
      argv.includes('test'),
      `test ${String(argv.at(-1)).replace(/^\/workspaces\/[^/]+\//, '')}`,
    ],
  ];
  return steps.find(([matches]) => matches)?.[1] ?? argv.join(' ');
}

/** The answers of a plain pass: a new volume, a running bootstrap, an empty folder, the folder's configuration. */
function plainPass(short: string): ReturnType<EngineScript> {
  const failing = ['volume inspect', 'holds'];
  return failing.includes(short) ? exited(1) : undefined;
}

/** The answers of a pass whose clone holds no configuration: every look for a file of it fails. */
function noConfiguration(short: string): ReturnType<EngineScript> {
  return short.startsWith('test') ? exited(1) : undefined;
}

/** What a scene did. */
interface SceneRecord {
  calls: string[];
  /** Every engine call whole, in order. */
  argv: string[][];
  logLines: string[];
  record: string[];
  requests: VolumeContainerRequest[];
  resolution: VolumeResolution;
}

/** Resolves `target` with the engine answering by `script` before the plain pass, and `prepare` giving `outcome`. */
async function sceneOf(
  options: {
    script?: EngineScript;
    typed?: boolean;
    /** Whether the record says the command made the volume of the payload. */
    template?: boolean;
    target?: DevContainerVolume;
    outcome?: ContainerOutcome;
    /** What the user does when the clone has no configuration. */
    added?: 'written' | 'left';
    /** The `dev.containers.bootstrapImage` value; empty for our built image. */
    image?: string;
    /** How placing the CLI in a custom image's bootstrap ends. */
    placed?: BootstrapCli;
    /** Whether the credential relay starts. */
    relay?: boolean;
    /** Collects each engine call's arguments, as given. */
    argvs?: string[][];
    /** The external configuration the settings give for the clone's URL. */
    derived?: ExternalConfiguration | undefined;
    /** How copying the external configuration into the bootstrap container ends. */
    copied?: {file: string} | {detail: string};
  } = {},
): Promise<SceneRecord> {
  const sink = new MemorySink();
  const record: string[] = [];
  const requests: VolumeContainerRequest[] = [];
  const argv: string[][] = [];
  const scripted = scriptedEngine(
    call => {
      argv.push([...call]);
      options.argvs?.push([...call]);
      return shortOf(call);
    },
    short => options.script?.(short) ?? plainPass(short),
    short => {
      if (short === 'run --detach') {
        return 'boot1\n';
      }
      return short === 'cat' ? '{"image": "alpine"}' : '';
    },
  );
  const resolution = await resolveVolume(
    {
      ...scripted,
      deepenStallMilliseconds: 60_000,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      cloneBase: 'https://github.com',
      settings: () => ({
        image: options.image ?? '',
        pull: false,
        socketPath: '/var/run/docker.sock',
      }),
      buildContext: () =>
        Promise.resolve({folder: '/ctx', dispose: () => Promise.resolve()}),
      fileUriText: posixPath => `uri:${posixPath}`,
      typed: payload => {
        record.push(`read ${payload}`);
        return options.typed ?? true;
      },
      clearTyped: payload => {
        record.push(`cleared ${payload}`);
        return Promise.resolve();
      },
      template: () => options.template ?? false,
      clearTemplate: () => {
        record.push('template cleared');
        return Promise.resolve();
      },
      onCloning: () => record.push('cloning'),
      stageGitConfig: bootstrap => {
        scripted.calls.push(`stage in ${bootstrap}`);
        return Promise.resolve();
      },
      startRelay: (bootstrap, node) => {
        scripted.calls.push(`relay in ${bootstrap} on ${node}`);
        return Promise.resolve(
          options.relay === true
            ? {
                environment: {REMOTE_CONTAINERS_IPC: '/tmp/r/ipc.sock'},
                helperArguments: [
                  '-c',
                  'credential.helper=!node /x git-credential',
                ],
                dispose: () => {
                  scripted.calls.push('relay ended');
                },
              }
            : undefined,
        );
      },
      addConfiguration: (bootstrap, folder) => {
        record.push(`add in ${bootstrap} ${folder}`);
        return Promise.resolve(options.added ?? 'written');
      },
      bootstrapCli: (bootstrap, nodeFound) => {
        record.push(`place in ${bootstrap}, node found ${String(nodeFound)}`);
        return Promise.resolve(
          options.placed ?? {
            kind: 'placed',
            placedCli: {
              node: '/root/.server/node',
              entry: '/root/cli/devcontainer.js',
              preload: '/root/cli/cli-preload.js',
              editorModules: ['/root/.server/node_modules'],
            },
          },
        );
      },
      externalConfiguration: () => Promise.resolve(options.derived),
      copyConfiguration: (bootstrap, external) => {
        record.push(`copy ${external.file} into ${bootstrap}`);
        return Promise.resolve(options.copied ?? {file: COPIED_FILE});
      },
      standInFolder: '/standin',
      prepareOnHost: (request, configText) => {
        record.push(`prepare on the host with ${configText}`);
        requests.push(request);
        return Promise.resolve(options.outcome ?? READY);
      },
      prepare: (bootstrap, request, configText) => {
        record.push(
          `prepare in ${bootstrap.container} on ${bootstrap.placedCli.node} with ${configText}`,
        );
        requests.push(request);
        return Promise.resolve(options.outcome ?? READY);
      },
    },
    'payload1',
    options.target ?? TARGET,
  );
  return {
    calls: scripted.calls,
    argv,
    logLines: sink.lines.map(line => line.message),
    record,
    requests,
    resolution,
  };
}

/** The reason of a failed resolution, or its kind for any other. */
function reasonOf(resolution: VolumeResolution): Failed['reason'] | string {
  return resolution.kind === 'failed'
    ? resolution.failure.reason
    : resolution.kind;
}

const UNIQUE_NAME = /^r-[0-9a-f]{64}$/;

/** Where the copy of an external configuration puts its configuration file in the bootstrap container. */
const COPIED_FILE =
  '/tmp/external-configuration/.devcontainer/devcontainer.json';

/** The text of an external Compose configuration that names no Compose file. */
const EMPTY_COMPOSE = '{"dockerComposeFile": [], "service": "app"}';

describe('the resolve of a clone in a volume (card containers-151)', () => {
  it('F-0701 5.0, F-0704: a typed source clones unpinned into a new volume, clears its record, and runs up in the bootstrap', async () => {
    const scene = await sceneOf();
    const request = scene.requests[0];
    const volumeName = request?.workspace.workspaceMount.split(/[=,]/)[3] ?? '';
    deepStrictEqual(
      {
        calls: scene.calls,
        record: scene.record,
        request: {
          ...request,
          idLabels: request?.idLabels.map(label =>
            label.replace(volumeName, 'VOLUME'),
          ),
          formerIdLabels: request?.formerIdLabels?.map(label =>
            label.replace(volumeName, 'VOLUME'),
          ),
        },
        named: UNIQUE_NAME.test(volumeName),
        resolution:
          scene.resolution.kind === 'prepared'
            ? {...scene.resolution, request: undefined}
            : scene.resolution,
      },
      {
        calls: [
          'volume inspect',
          'volume create',
          'build --tag',
          'run --detach',
          'tool docker',
          'tool git',
          'tool node',
          'tool ssh',
          'tool git-lfs',
          'stage in boot1',
          'relay in boot1 on node',
          'holds',
          'mkdir',
          'clone',
          'test .devcontainer/devcontainer.json',
          'deepen',
          'cat',
        ],
        record: [
          'read payload1',
          'cloning',
          'cleared payload1',
          'prepare in boot1 on node with {"image": "alpine"}',
        ],
        request: {
          volumeName,
          folder: '/workspaces/r',
          configFile: '/workspaces/r/.devcontainer/devcontainer.json',
          idLabels: [
            'vsch.local.repository=https://github.com/o/r',
            'vsch.local.repository.volume=VOLUME',
            'vsch.local.repository.folder=r',
            'devcontainer.config_file=uri:/workspaces/r/.devcontainer/devcontainer.json',
          ],
          formerIdLabels: [
            'vsch.local.repository=https://github.com/o/r',
            'vsch.local.repository.volume=VOLUME',
            'vsch.local.repository.folder=r',
            'devcontainer.config_file=/workspaces/r/.devcontainer/devcontainer.json',
          ],
          workspace: {
            workspaceMount: `type=volume,source=${volumeName},target=/workspaces`,
            workspaceFolder: '/workspaces/r',
          },
        },
        named: true,
        resolution: {
          kind: 'prepared',
          outcome: READY,
          bootstrap: 'boot1',
          volumeName,
          volumeCreated: true,
          request: undefined,
          configText: '{"image": "alpine"}',
          shallow: false,
        },
      },
    );
  });

  it('F-0703 AC-7, BR-2: a pull request’s volume is named and labelled from the segment as typed, and holds a clone of the base repository', async () => {
    const argvs: string[][] = [];
    const typed = 'HTTPS://github.com/o/r/pull/1abc/files';
    const scene = await sceneOf({
      argvs,
      target: {
        ...TARGET,
        repositoryPath: typed,
        cloneInfo: {
          urlToClone: 'https://github.com/o/r',
          pullRequestId: '1abc',
        },
      },
    });
    const created = argvs.find(argv => argv[1] === 'create') ?? [];
    const cloned = argvs.find(argv => argv.includes('clone')) ?? [];
    deepStrictEqual(
      [
        created.filter(argument => argument.includes('=')),
        /^r-pull-1abc-[0-9a-f]{64}$/.test(created.at(-1) ?? ''),
        cloned.includes('https://github.com/o/r'),
        scene.calls.includes('clone pinned'),
        scene.record[0],
      ],
      [
        [
          `vsch.local.repository=${typed}`,
          'vsch.local.repository.unique=true',
          'vsch.local.repository.pullRequestId=1abc',
        ],
        true,
        true,
        true,
        'cloning',
      ],
    );
  });

  it('F-0703 AC-25: the same pull request typed two ways is two volumes, each with its own digest', async () => {
    const names = await Promise.all(
      ['https://github.com/o/r/pull/161', 'github.com/o/r/pull/161'].map(
        async repositoryPath => {
          const argvs: string[][] = [];
          await sceneOf({
            argvs,
            target: {
              ...TARGET,
              repositoryPath,
              cloneInfo: {
                urlToClone: 'https://github.com/o/r',
                pullRequestId: '161',
              },
            },
          });
          return (argvs.find(argv => argv[1] === 'create') ?? []).at(-1) ?? '';
        },
      ),
    );
    deepStrictEqual(
      [
        names.every(name => /^r-pull-161-[0-9a-f]{64}$/.test(name)),
        new Set(names).size,
      ],
      [true, 2],
    );
  });

  it('F-0703: a pull request payload whose base address is refused as a link is refused before any step', async () => {
    const scene = await sceneOf({
      target: {
        ...TARGET,
        repositoryPath: 'github.com/o/r/pull/1',
        cloneInfo: {urlToClone: 'file:///etc', pullRequestId: '1'},
      },
    });
    deepStrictEqual(
      [scene.calls, reasonOf(scene.resolution)],
      [[], {id: 'S034'}],
    );
  });

  it('a source with no typed record is read as one from a link: its clone is pinned, and a local path is refused before any step', async () => {
    const [linked, local] = await Promise.all([
      sceneOf({typed: false}),
      sceneOf({typed: false, target: {...TARGET, repositoryPath: '/home/u/r'}}),
    ]);
    deepStrictEqual(
      [
        linked.calls.includes('clone pinned'),
        local.calls,
        reasonOf(local.resolution),
        local.logLines,
      ],
      [
        true,
        [],
        {id: 'S034'},
        ["the window's source can't be cloned: notAllowed"],
      ],
    );
  });

  it('a folder that is no plain name is refused before any step', async () => {
    const scenes = await Promise.all(
      ['..', 'a/b', 'a\u0007'].map(folder =>
        sceneOf({target: {...TARGET, folder}}),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [scene.calls.length, reasonOf(scene.resolution)]),
      Array.from({length: 3}, () => [0, {id: 'S034'}]),
    );
  });

  it('F-0704 7.E1, 7.E2, 7.E5: a missing tool is S344 or S345, and a bootstrap that can’t start is S034', async () => {
    const scenes = await Promise.all([
      sceneOf({
        script: short => (short === 'tool git' ? exited(1) : undefined),
      }),
      sceneOf({
        script: short => (short === 'tool docker' ? exited(1) : undefined),
      }),
      sceneOf({
        script: short =>
          short === 'build --tag' ? exited(1, '', 'no space') : undefined,
      }),
    ]);
    deepStrictEqual(
      [
        ...scenes.map(scene => reasonOf(scene.resolution)),
        scenes[2].logLines.at(-1),
      ],
      [
        {id: 'S345'},
        {id: 'S344'},
        {id: 'S034'},
        'the bootstrap container could not start: no space',
      ],
    );
  });

  it('card #4183 (F-0704 5.0 steps 4 and 5, 6.1, BR-12): a custom image gets the CLI placed after the tool check and before the clone, told whether it has a node; our image gets none and runs on its own', async () => {
    const [withNode, withoutNode, builtIn] = await Promise.all([
      sceneOf({image: 'example/custom:1'}),
      sceneOf({
        image: 'example/custom:1',
        script: short => (short === 'tool node' ? exited(1) : undefined),
      }),
      sceneOf(),
    ]);
    function order(scene: SceneRecord): string[] {
      return scene.calls.filter(call =>
        ['tool git-lfs', 'clone', 'build --tag', 'pull --'].includes(call),
      );
    }
    deepStrictEqual(
      {
        withNode: [order(withNode), withNode.record.slice(1, 3)],
        withoutNode: withoutNode.record.slice(1, 3),
        builtIn: [order(builtIn), builtIn.record.slice(1, 3)],
        prepared: withNode.record.at(-1),
      },
      {
        withNode: [
          ['tool git-lfs', 'clone'],
          ['cloning', 'place in boot1, node found true'],
        ],
        withoutNode: ['cloning', 'place in boot1, node found false'],
        builtIn: [
          ['build --tag', 'tool git-lfs', 'clone'],
          ['cloning', 'cleared payload1'],
        ],
        prepared:
          'prepare in boot1 on /root/.server/node with {"image": "alpine"}',
      },
    );
  });

  it('card #4183 (F-0704 7.E3, BR-9a): a CLI that can’t be placed ends the resolve with its failure before the clone, and removes the bootstrap', async () => {
    const scene = await sceneOf({
      image: 'example/custom:1',
      placed: {kind: 'failed', failure: containerSetupFailed()},
    });
    deepStrictEqual(
      {
        reason: reasonOf(scene.resolution),
        tail: scene.calls.slice(-1),
        cloned: scene.calls.includes('clone'),
        prepared: scene.requests.length,
      },
      {
        reason: {id: 'S034'},
        tail: ['rm --force'],
        cloned: false,
        prepared: 0,
      },
    );
  });

  it('F-1002 6.4 step 5, card #4183: the credential relay runs on the node the CLI was placed with, our image’s own on it, and a CLI that can’t be placed starts no relay', async () => {
    const [custom, builtIn, unplaced] = await Promise.all([
      sceneOf({image: 'example/custom:1'}),
      sceneOf(),
      sceneOf({
        image: 'example/custom:1',
        placed: {kind: 'failed', failure: containerSetupFailed()},
      }),
    ]);
    function relays(scene: SceneRecord): string[] {
      return scene.calls.filter(call => call.startsWith('relay in '));
    }
    deepStrictEqual(
      {
        custom: relays(custom),
        builtIn: relays(builtIn),
        unplaced: relays(unplaced),
      },
      {
        custom: ['relay in boot1 on /root/.server/node'],
        builtIn: ['relay in boot1 on node'],
        unplaced: [],
      },
    );
  });

  it('F-0701 7.E2, 7.E3: a failed clone or checkout removes the bootstrap and keeps the record for a retry', async () => {
    const commit = {
      ...TARGET,
      repositoryPath: `https://github.com/o/r/commit/${'a'.repeat(40)}`,
    };
    const [noClone, noCheckout] = await Promise.all([
      sceneOf({
        script: short =>
          short === 'clone' ? exited(128, '', 'fatal: no') : undefined,
      }),
      sceneOf({
        target: commit,
        script: short =>
          short.includes(' fetch ')
            ? exited(128, '', 'not our ref')
            : undefined,
      }),
    ]);
    deepStrictEqual(
      [
        reasonOf(noClone.resolution),
        noClone.calls.at(-1),
        noClone.record.some(entry => entry.startsWith('cleared')),
        reasonOf(noCheckout.resolution),
      ],
      [
        {id: 'S193', values: ['fatal: no']},
        'rm --force',
        false,
        {
          id: 'S193',
          values: [
            {
              id: 'errorPrefixed',
              values: [{id: 'S176', values: ['https://github.com/o/r']}],
            },
          ],
        },
      ],
    );
  });

  it('F-1002 6.4 step 5 (card containers-181): the relay starts in the bootstrap after the tool checks and before the clone, the clone’s git calls carry it, and it ends when the clone does, before up', async () => {
    const scene = await sceneOf({relay: true});
    const relayed = scene.argv.filter(call =>
      call.includes('REMOTE_CONTAINERS_IPC=/tmp/r/ipc.sock'),
    );
    const names = scene.calls;
    deepStrictEqual(
      [
        names.indexOf('relay in boot1 on node') > names.indexOf('tool git'),
        names.indexOf('relay in boot1 on node') < names.indexOf('holds'),
        names.filter(name => name === 'relay ended').length,
        names.indexOf('relay ended') > names.indexOf('deepen'),
        names.indexOf('relay ended') < names.indexOf('cat'),
        relayed.map(call => call.includes('clone') || call.includes('--tags')),
      ],
      [true, true, 1, true, true, [true, true]],
    );
  });

  it('F-1001, F-0704 5.0 step 6 (card #2088 part F): the host’s Git configuration is staged into the bootstrap once, after the tool checks and the placed CLI and before the clone, and a folder that holds files is staged too', async () => {
    const [cloning, holding] = await Promise.all([
      sceneOf({image: 'example/custom:1'}),
      sceneOf({
        script: short => (short === 'holds' ? exited(0) : undefined),
      }),
    ]);
    function order(scene: SceneRecord): string[] {
      return scene.calls.filter(call =>
        ['tool git-lfs', 'stage in boot1', 'holds', 'clone'].includes(call),
      );
    }
    deepStrictEqual(
      {
        cloning: [order(cloning), cloning.record.slice(1, 3)],
        holding: order(holding),
      },
      {
        cloning: [
          ['tool git-lfs', 'stage in boot1', 'holds', 'clone'],
          ['cloning', 'place in boot1, node found true'],
        ],
        holding: ['tool git-lfs', 'stage in boot1', 'holds'],
      },
    );
  });

  it('F-1001 (card #2088 part F): nothing is staged when a tool is missing or the CLI cannot be placed, because the clone never starts', async () => {
    const [missing, unplaced] = await Promise.all([
      sceneOf({
        script: short => (short === 'tool git' ? exited(1) : undefined),
      }),
      sceneOf({
        image: 'example/custom:1',
        placed: {kind: 'failed', failure: containerSetupFailed()},
      }),
    ]);
    deepStrictEqual(
      [missing, unplaced].map(scene =>
        scene.calls.filter(call => call.startsWith('stage in ')),
      ),
      [[], []],
    );
  });

  it('F-1002 6.4 step 5 (card containers-181): with no relay the clone is the plain one, and a failed clone ends the relay before the bootstrap is removed', async () => {
    const plain = await sceneOf();
    const failed = await sceneOf({
      relay: true,
      script: short =>
        short === 'clone' ? exited(128, '', 'fatal: no') : undefined,
    });
    deepStrictEqual(
      [
        plain.argv.some(call => call.join(' ').includes('credential')),
        failed.calls.slice(-2),
      ],
      [false, ['relay ended', 'rm --force']],
    );
  });

  it('F-0701 6.1, 7.E4: a clone with no configuration asks for one; leaving ends silently, and a written one goes on to up', async () => {
    let lookups = 0;
    const [left, written, stillNone] = await Promise.all([
      sceneOf({
        added: 'left',
        script: short => (short.startsWith('test') ? exited(1) : undefined),
      }),
      sceneOf({
        script: short => {
          if (!short.startsWith('test')) {
            return undefined;
          }
          lookups += 1;
          return lookups <= 2 ? exited(1) : undefined;
        },
      }),
      sceneOf({
        script: short => (short.startsWith('test') ? exited(1) : undefined),
      }),
    ]);
    deepStrictEqual(
      [
        left.resolution.kind === 'failed' && left.resolution.failure.kind,
        left.resolution.kind === 'failed' && left.resolution.failure.silent,
        left.resolution.kind === 'failed' && left.resolution.failure.leaving,
        left.calls.at(-1),
        left.record.filter(entry => entry.startsWith('add')),
        written.resolution.kind,
        reasonOf(stillNone.resolution),
        stillNone.calls.at(-1),
        stillNone.logLines.includes(
          'the clone holds no dev container configuration',
        ),
      ],
      [
        'volumeLeft',
        true,
        true,
        'rm --force',
        ['add in boot1 /workspaces/r'],
        'prepared',
        {id: 'S034'},
        'rm --force',
        true,
      ],
    );
  });

  it('F-0102 AC-12, 7.E4: a clone with no configuration whose payload carries a file of the host builds on the host from it, with no picker and the bootstrap removed', async () => {
    const mirrored =
      '/roots/two/github.com/o/r/.devcontainer/devcontainer.json';
    const found = await sceneOf({
      script: noConfiguration,
      target: {...TARGET, externalConfiguration: mirrored},
      derived: {file: mirrored, text: '{"image": "external"}'},
    });
    const request = found.requests[0];
    deepStrictEqual(
      {
        kind: found.resolution.kind,
        bootstrap:
          found.resolution.kind === 'prepared' && found.resolution.bootstrap,
        configText:
          found.resolution.kind === 'prepared' && found.resolution.configText,
        record: found.record.filter(entry => /^(add|prepare)/.test(entry)),
        removed: found.calls.filter(call => call === 'rm --force').length,
        request: {
          folder: request?.folder,
          configFile: request?.configFile,
          hostConfigFile: request?.hostConfigFile,
          workspace: request?.workspace.workspaceFolder,
          label: request?.idLabels.some(label => label.includes(mirrored)),
        },
      },
      {
        kind: 'prepared',
        bootstrap: undefined,
        configText: '{"image": "external"}',
        record: ['prepare on the host with {"image": "external"}'],
        removed: 1,
        request: {
          folder: '/standin',
          configFile: mirrored,
          hostConfigFile: true,
          workspace: '/workspaces/r',
          label: true,
        },
      },
    );
  });

  it('F-0413 6.4a (c6013-bootstrap-route): an external configuration that names no Compose file is copied into the bootstrap container and built there with the clone’s folder as the workspace, the host keeping its own file for the runs after', async () => {
    const mirrored =
      '/roots/two/github.com/o/r/.devcontainer/devcontainer.json';
    const scene = await sceneOf({
      script: noConfiguration,
      target: {...TARGET, externalConfiguration: mirrored},
      derived: {file: mirrored, text: EMPTY_COMPOSE},
    });
    const request = scene.requests[0];
    deepStrictEqual(
      {
        kind: scene.resolution.kind,
        bootstrap:
          scene.resolution.kind === 'prepared' && scene.resolution.bootstrap,
        record: scene.record.filter(entry => /^(add|copy|prepare)/.test(entry)),
        removed: scene.calls.filter(call => call === 'rm --force').length,
        request: {
          folder: request?.folder,
          configFile: request?.configFile,
          hostConfigFile: request?.hostConfigFile,
          bootstrapConfiguration: request?.bootstrapConfiguration,
          workspace: request?.workspace.workspaceFolder,
          label: request?.idLabels.some(label => label.includes(mirrored)),
        },
      },
      {
        kind: 'prepared',
        bootstrap: 'boot1',
        record: [
          `copy ${mirrored} into boot1`,
          `prepare in boot1 on node with ${EMPTY_COMPOSE}`,
        ],
        removed: 0,
        request: {
          folder: '/standin',
          configFile: mirrored,
          hostConfigFile: true,
          bootstrapConfiguration: {
            folder: '/workspaces/r',
            configFile: COPIED_FILE,
          },
          workspace: '/workspaces/r',
          label: true,
        },
      },
    );
  });

  it('F-0413 6.4a (c6013-host-route): an external configuration that names a Compose file, an image, or no service is still built on the host from its own file, with the bootstrap removed', async () => {
    const mirrored =
      '/roots/two/github.com/o/r/.devcontainer/devcontainer.json';
    const texts = [
      '{"dockerComposeFile": ["../compose.yml"], "service": "app"}',
      '{"dockerComposeFile": "../compose.yml", "service": "app"}',
      '{"dockerComposeFile": [], "image": "alpine", "service": "app"}',
      '{"dockerComposeFile": []}',
    ];
    const scenes = await Promise.all(
      texts.map(text =>
        sceneOf({
          script: noConfiguration,
          target: {...TARGET, externalConfiguration: mirrored},
          derived: {file: mirrored, text},
        }),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [
        scene.record.filter(entry => /^(copy|prepare)/.test(entry)),
        scene.calls.filter(call => call === 'rm --force').length,
        scene.requests[0]?.bootstrapConfiguration,
      ]),
      texts.map(text => [[`prepare on the host with ${text}`], 1, undefined]),
    );
  });

  it('F-0413 6.4a (c6013-copy-failed): an external configuration that cannot be copied into the bootstrap container ends the clone with the generic failure, the bootstrap removed and the reason logged', async () => {
    const mirrored =
      '/roots/two/github.com/o/r/.devcontainer/devcontainer.json';
    const scene = await sceneOf({
      script: noConfiguration,
      target: {...TARGET, externalConfiguration: mirrored},
      derived: {file: mirrored, text: EMPTY_COMPOSE},
      copied: {detail: 'the disk is full'},
    });
    deepStrictEqual(
      [
        reasonOf(scene.resolution),
        scene.record.filter(entry => /^(copy|prepare)/.test(entry)),
        scene.calls.filter(call => call === 'rm --force').length,
        scene.logLines.includes(
          'the external configuration could not be copied into the bootstrap container: the disk is full',
        ),
      ],
      [{id: 'S034'}, [`copy ${mirrored} into boot1`], 1, true],
    );
  });

  it('F-0413 6.4a (c6013-not-ready): a container that is not ready from the copied configuration is handed back as it is, and the bootstrap is removed', async () => {
    const mirrored =
      '/roots/two/github.com/o/r/.devcontainer/devcontainer.json';
    const outcome: ContainerOutcome = {
      kind: 'setupFailed',
      message: 'm',
      description: 'd',
      containerId: undefined,
    };
    const scene = await sceneOf({
      script: noConfiguration,
      target: {...TARGET, externalConfiguration: mirrored},
      derived: {file: mirrored, text: EMPTY_COMPOSE},
      outcome,
    });
    deepStrictEqual(
      [
        scene.resolution,
        scene.calls.filter(call => call === 'rm --force').length,
      ],
      [{kind: 'notReady', outcome}, 1],
    );
  });

  it('F-0102 AC-12: a clone with none of its own builds from the setting’s file on the host, and a container that isn’t ready there is handed back as it is', async () => {
    const file = '/roots/one/github.com/o/r/.devcontainer/devcontainer.json';
    const outcome: ContainerOutcome = {
      kind: 'setupFailed',
      message: 'm',
      description: 'd',
      containerId: undefined,
    };
    const scene = await sceneOf({
      script: noConfiguration,
      target: {...TARGET, externalConfiguration: file},
      derived: {file, text: 'external'},
      outcome,
    });
    deepStrictEqual(scene.resolution, {kind: 'notReady', outcome});
  });

  it('F-0102 AC-12: a clone with its own configuration ignores the payload’s file, and one with none builds from it only when the settings give that same file', async () => {
    const file = '/roots/one/github.com/o/r/.devcontainer/devcontainer.json';
    const derived = {file, text: 'external'};
    const [own, none] = await Promise.all([
      sceneOf({target: {...TARGET, externalConfiguration: file}, derived}),
      sceneOf({
        script: noConfiguration,
        target: {...TARGET, externalConfiguration: file},
        derived,
      }),
    ]);
    deepStrictEqual(
      [own, none].map(scene =>
        scene.record.filter(entry => /^(add|prepare)/.test(entry)),
      ),
      [
        ['prepare in boot1 on node with {"image": "alpine"}'],
        ['prepare on the host with external'],
      ],
    );
  });

  it('F-0102 AC-12: a payload whose file is not the one the settings give for the URL (another file, a file under no root, or none given) is never built from: the clone takes the picker’s path and the log says so', async () => {
    const file = '/roots/one/github.com/o/r/.devcontainer/devcontainer.json';
    const other = {
      file: '/roots/two/github.com/o/r/.devcontainer/devcontainer.json',
      text: 'other',
    };
    const scenes = await Promise.all(
      [
        {payload: '/etc/anywhere/devcontainer.json', derived: other},
        {payload: file, derived: other},
        {payload: file, derived: undefined},
      ].map(given =>
        sceneOf({
          script: noConfiguration,
          target: {...TARGET, externalConfiguration: given.payload},
          derived: given.derived,
        }),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [
        scene.record.filter(entry => /^(add|prepare)/.test(entry)),
        scene.logLines.includes(
          'the clone holds no dev container configuration, and the settings give no matching external one: none is used',
        ),
        scene.requests.some(request => request.hostConfigFile === true),
      ]),
      scenes.map(() => [['add in boot1 /workspaces/r'], true, false]),
    );
  });

  it('a container that isn’t ready removes the bootstrap and hands the outcome back; a failed removal is logged', async () => {
    const outcome: ContainerOutcome = {
      kind: 'setupFailed',
      message: 'm',
      description: 'd',
      containerId: undefined,
    };
    const scene = await sceneOf({
      outcome,
      script: short =>
        short === 'rm --force' ? exited(1, '', 'busy') : undefined,
    });
    deepStrictEqual(
      [scene.resolution, scene.logLines.at(-1)],
      [
        {kind: 'notReady', outcome},
        'the bootstrap container could not be removed: busy',
      ],
    );
  });

  it('F-0702 AC-14, BR-8: a named volume is created with the labels its own clone fixed, and a history that wasn’t fetched marks the pass shallow', async () => {
    const scene = await sceneOf({
      target: {...TARGET, volumeName: 'data'},
      script: short =>
        short === 'deepen' ? exited(128, '', 'early EOF') : undefined,
    });
    deepStrictEqual(
      [
        scene.requests[0]?.workspace.workspaceMount,
        scene.resolution.kind === 'prepared' && scene.resolution.shallow,
        scene.argv.filter(call => call[0] === 'volume' && call[1] === 'create'),
      ],
      [
        'type=volume,source=data,target=/workspaces',
        true,
        [
          [
            'volume',
            'create',
            '--label',
            'vsch.local.repository=https://github.com/o/r',
            '--label',
            'vsch.local.repository.unique=false',
            '--',
            'data',
          ],
        ],
      ],
    );
  });

  it('F-0702 AC-10, AC-17, BR-5, BR-10: a named volume’s folder passes through as typed, traversal included, and a folder that leaves /workspaces skips the holds-files call (16 engine calls, not 17); only an empty one is refused before any step', async () => {
    const scenes = await Promise.all(
      ['', '../../etc', 'a/b'].map(folder =>
        sceneOf({target: {...TARGET, volumeName: 'data', folder}}),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [scene.calls.length, scene.resolution.kind]),
      [
        [0, 'failed'],
        [16, 'prepared'],
        [17, 'prepared'],
      ],
    );
  });

  it('a payload that says it explores a volume is refused before any engine call, whether its volume is missing or empty, so it never clones', async () => {
    const explored = {...TARGET, inspectVolume: true};
    const [missing, empty] = await Promise.all([
      sceneOf({target: explored}),
      sceneOf({
        target: explored,
        script: short => (short === 'volume inspect' ? exited(0) : undefined),
      }),
    ]);
    deepStrictEqual(
      [missing, empty].map(scene => [
        scene.calls,
        scene.record,
        reasonOf(scene.resolution),
      ]),
      [
        [[], [], {id: 'S034'}],
        [[], [], {id: 'S034'}],
      ],
    );
  });
  describe('the checkout and the forced extension of a pull request (F-0703, card #1975 part B)', () => {
    const pullRequest = {
      number: 7,
      baseOwner: 'o',
      baseName: 'r',
      head: {
        kind: 'fork',
        login: 'fork',
        cloneUrl: 'https://github.com/fork/r.git',
        branch: 'topic',
      },
    } as const;
    const target: DevContainerVolume = {
      ...TARGET,
      repositoryPath: 'https://github.com/o/r/pull/7',
      cloneInfo: {
        urlToClone: 'https://github.com/o/r',
        pullRequestId: '7abc',
        pullRequest,
      },
    };

    it('F-0703 AC-8, BR-4: the fork’s remote, fetch and checkout run after the clone, with the keys the payload’s number gives', async () => {
      const argvs: string[][] = [];
      await sceneOf({argvs, target});
      const config = argvs.filter(argv => argv.includes('config'));
      deepStrictEqual(
        [
          argvs.filter(argv => argv.includes('remote')).length,
          config.map(argv => argv.slice(-2)),
        ],
        [
          1,
          [
            ['remote.fork.github-pr-remote', 'true'],
            ['branch.topic.github-pr-owner-number', 'o#r#7abc'],
          ],
        ],
      );
    });

    it('F-0703 BR-6: every pull request’s request forces the extension, and a plain clone forces none', async () => {
      const [pull, plain] = await Promise.all([sceneOf({target}), sceneOf()]);
      deepStrictEqual(
        [
          pull.requests.map(request => request.workspace.forcedExtensions),
          plain.requests.map(request => request.workspace.forcedExtensions),
        ],
        [[['GitHub.vscode-pull-request-github']], [undefined]],
      );
    });

    it('F-0703 AC-13, BR-7: the container’s id labels never hold the pull request’s label', async () => {
      const scene = await sceneOf({target});
      deepStrictEqual(
        scene.requests
          .flatMap(request => request.idLabels)
          .filter(label => label.includes('pullRequestId')),
        [],
      );
    });

    it('F-0703 7.E5: a head branch that can’t be fetched is the checkout failure S193, removes the bootstrap and leaves the clone', async () => {
      const argvs: string[][] = [];
      const scene = await sceneOf({
        argvs,
        target,
        script: short =>
          short.includes(' fetch ') ? exited(128, '', 'no ref') : undefined,
      });
      deepStrictEqual(
        [
          reasonOf(scene.resolution),
          scene.calls.at(-1),
          argvs.some(
            argv => argv.includes('-delete') || argv.join(' ').includes('find'),
          ),
        ],
        [
          {
            id: 'S193',
            values: [
              {
                id: 'errorPrefixed',
                values: [{id: 'S176', values: ['https://github.com/o/r']}],
              },
            ],
          },
          'rm --force',
          false,
        ],
      );
    });
  });
});

describe('the resolve of a volume that holds an applied template (F-0806, card #1979)', () => {
  const template: DevContainerVolume = {
    kind: 'volume',
    repositoryPath: '',
    volumeName: 'alpine',
    folder: 'alpine',
    inspectVolume: false,
  };
  function holding(short: string): ReturnType<EngineScript> {
    return short === 'holds' ? exited(0) : undefined;
  }

  it('F-0806 BR-10: the folder is opened as it is, with no clone, no relay and no clone record, and `up` runs on its configuration', async () => {
    const scene = await sceneOf({
      target: template,
      template: true,
      script: holding,
    });
    const request = scene.requests[0];
    deepStrictEqual(
      {
        calls: scene.calls,
        record: scene.record,
        request,
        resolution: {...scene.resolution, request: undefined},
      },
      {
        calls: [
          'volume inspect',
          'volume create',
          'build --tag',
          'run --detach',
          'tool docker',
          'tool git',
          'tool node',
          'tool ssh',
          'tool git-lfs',
          'holds',
          'test .devcontainer/devcontainer.json',
          'cat',
        ],
        record: ['prepare in boot1 on node with {"image": "alpine"}'],
        request: {
          volumeName: 'alpine',
          folder: '/workspaces/alpine',
          configFile: '/workspaces/alpine/.devcontainer/devcontainer.json',
          idLabels: [
            'vsch.local.repository.volume=alpine',
            'vsch.local.repository.folder=alpine',
            'devcontainer.config_file=uri:/workspaces/alpine/.devcontainer/devcontainer.json',
          ],
          formerIdLabels: [
            'vsch.local.repository.volume=alpine',
            'vsch.local.repository.folder=alpine',
            'devcontainer.config_file=/workspaces/alpine/.devcontainer/devcontainer.json',
          ],
          workspace: {
            workspaceMount: 'type=volume,source=alpine,target=/workspaces',
            workspaceFolder: '/workspaces/alpine',
          },
        },
        resolution: {
          kind: 'prepared',
          outcome: READY,
          bootstrap: 'boot1',
          volumeName: 'alpine',
          volumeCreated: true,
          request: undefined,
          configText: '{"image": "alpine"}',
          shallow: false,
        },
      },
    );
  });

  it('F-0806 BR-10: a folder that is missing or empty is a setup failure, the bootstrap is removed and nothing is cloned', async () => {
    const scene = await sceneOf({target: template, template: true});
    deepStrictEqual(
      [
        scene.resolution.kind === 'failed' ? scene.resolution.failure : '',
        scene.calls.at(-1),
        scene.calls.includes('clone'),
        scene.calls.includes('mkdir'),
        scene.logLines.at(-1),
      ],
      [
        containerSetupFailed(),
        'rm --force',
        false,
        false,
        "the template's folder /workspaces/alpine is missing or empty",
      ],
    );
  });

  it('F-0806 BR-10: a missing tool is the bootstrap’s own failure, as for a clone, and the record stays', async () => {
    const scene = await sceneOf({
      target: template,
      template: true,
      script: short => (short === 'tool git' ? exited(1) : undefined),
    });
    deepStrictEqual(
      [reasonOf(scene.resolution), scene.record.includes('template cleared')],
      [{id: 'S345'}, false],
    );
  });

  it('F-0806 BR-10: a folder that is not one plain name fails before the engine is called', async () => {
    const scenes = await Promise.all(
      ['', '..', 'a/b'].map(folder =>
        sceneOf({
          target: {...template, folder},
          template: true,
          script: holding,
        }),
      ),
    );
    deepStrictEqual(
      scenes.map(scene => [reasonOf(scene.resolution), scene.calls]),
      [
        [containerSetupFailed().reason, []],
        [containerSetupFailed().reason, []],
        [containerSetupFailed().reason, []],
      ],
    );
  });

  it('F-0806 AC-1: a folder without a configuration has the user add one, as a clone does, and leaving there ends the resolve', async () => {
    const scene = await sceneOf({
      target: template,
      template: true,
      added: 'left',
      script: short => (short === 'holds' ? exited(0) : noConfiguration(short)),
    });
    deepStrictEqual(
      [scene.record, reasonOf(scene.resolution), scene.calls.at(-1)],
      [['add in boot1 /workspaces/alpine'], volumeLeft().reason, 'rm --force'],
    );
  });

  it('F-0806 BR-10, F-0106 BR-13: a payload of the template’s shape with no record of the command is no template: nothing is made or run, and nothing is cleared', async () => {
    const scene = await sceneOf({target: template, script: holding});
    deepStrictEqual(
      [
        reasonOf(scene.resolution),
        scene.calls,
        scene.record.includes('template cleared'),
      ],
      [containerSetupFailed().reason, [], false],
    );
  });

  it('F-0806 BR-10: a resolve that prepares the volume keeps the record, so a reload or a recent entry opens it again', async () => {
    const scene = await sceneOf({
      target: template,
      template: true,
      script: holding,
    });
    deepStrictEqual(
      [scene.resolution.kind, scene.record.includes('template cleared')],
      ['prepared', false],
    );
  });

  it('F-0806 BR-10: a folder that is missing or empty drops the record, and a folder that is not a name keeps it', async () => {
    const missing = await sceneOf({target: template, template: true});
    const unnamed = await sceneOf({
      target: {...template, folder: '..'},
      template: true,
      script: holding,
    });
    deepStrictEqual(
      [
        missing.record.includes('template cleared'),
        unnamed.record.includes('template cleared'),
      ],
      [true, false],
    );
  });
});
