import {deepStrictEqual} from 'node:assert';
import {createWslRunner, type PathMapper} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf8Output} from 'lib-wsl/testing/fake-wsl';
import type {WslProcessSpecification} from 'lib-wsl';
import type {CliTarget} from '../../src/cli/cli-arguments.ts';
import type {PlaceRequest, PlaceResult} from '../../src/cli/placed-cli.ts';
import {cliNotPlaced} from '../../src/connect/failures.ts';
import {wslConnectDependenciesOf} from '../../src/connect/wsl-connect.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';

const UBUNTU = 'Ubuntu' as RegisteredDistro;
const NEVER = new AbortController().signal;

const TARGET: CliTarget = {
  workspaceFolder: '/mnt/c/work/proj',
  configFile: '/mnt/c/work/proj/.devcontainer/devcontainer.json',
  dockerPath: 'docker',
  idLabels: [],
  mountWorkspaceGitRoot: true,
  mountGitWorktreeCommonDir: false,
  features: {defaultFeatures: {}, lockfile: true},
  mounts: [],
  logLevel: 'info',
};

const PLACED = {
  node: '/home/u/.server/bin/abc/node',
  entry: '/home/u/.server/data/cli/1.0.0/devcontainer.js',
  preload: '/home/u/.server/data/cli/1.0.0/cli-preload.js',
  editorModules: ['/home/u/.server/bin/abc/node_modules'],
};

const CLIENT = {
  cliFolder: 'C:\\ext\\dist\\devcontainers-cli',
  preload: 'C:\\ext\\dist\\cli-preload.js',
  programs: {},
  hashes: {'devcontainer.js': 'a'.repeat(64)},
};

const UNUSED_MAPPER: PathMapper = {
  toDistro: () => Promise.resolve({kind: 'notTranslatable', detail: 'unused'}),
  toWindows: () => Promise.resolve({kind: 'notTranslatable', detail: 'unused'}),
};

/** What `wsl.exe` does: `id -un` prints `user` (none when undefined), and the CLI prints its group and a result. */
function deciding(user: string | undefined) {
  return (specification: WslProcessSpecification): FakeRun => {
    if (specification.programArguments.includes('id')) {
      return user === undefined
        ? {kind: 'exits', status: 1}
        : {kind: 'exits', stdout: utf8Output(`${user}\n`), status: 0};
    }
    return specification.programArguments.includes('setsid')
      ? {
          kind: 'exits',
          stdout: utf8Output(
            '4242\n{"outcome":"success","configuration":{},"workspace":{"workspaceFolder":"/workspaces/proj"}}\n',
          ),
          status: 0,
        }
      : {kind: 'exits', status: 0};
  };
}

/** The WSL side over fakes, with its records: the placements asked, the files read and the log. */
function composed(options: {
  user?: string | undefined;
  client?: PlaceRequest['client'] | undefined;
  placement?: PlaceResult;
  composeEnv?: string;
}) {
  const fake = fakeWsl(deciding(options.user));
  const placements: PlaceRequest[] = [];
  const read: string[] = [];
  const tokens: string[] = [];
  const sink = new MemorySink();
  const dependencies = wslConnectDependenciesOf({
    runner: createWslRunner(fake),
    mapper: UNUSED_MAPPER,
    settings: () => ({executeInWSL: true, executeInWSLDistro: ''}),
    engineSettings: () => ({DOCKER_CONTEXT: 'from-settings'}),
    place: request => {
      placements.push(request);
      // A placement reports its install and asks for a name, as placeCli does.
      request.onPhase('installing');
      request.onDownloadPercent(50);
      tokens.push(request.newToken());
      return Promise.resolve(
        options.placement ?? {kind: 'placed', placed: PLACED},
      );
    },
    clientCli: () => Promise.resolve(options.client),
    version: '1.0.0',
    newToken: () => 'token',
    readText: file => {
      read.push(file);
      return Promise.resolve(
        options.composeEnv === undefined
          ? '{"image":"alpine"}'
          : file.endsWith('.env')
            ? options.composeEnv
            : '{"dockerComposeFile": [], "service": "app"}',
      );
    },
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
  });
  return {dependencies, fake, placements, read, sink, tokens};
}

/** The messages of the log. */
function messagesOf(sink: MemorySink): string[] {
  return sink.lines.map(line => line.message);
}

describe('the WSL side of the connector, put together (card containers-203, #2156)', () => {
  it('F-0207 BR-15, ADR-0009: a read places the CLI for the distro’s default user with the packaged hashes, runs the placed CLI there, and reads the configuration through the distro’s share', async () => {
    const {dependencies, fake, placements, read, tokens} = composed({
      user: 'ubuntu',
      client: CLIENT,
    });
    const result = await dependencies
      .cliFor(UBUNTU, {DOCKER_CONTEXT: 'default'})
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      [
        result.kind,
        placements.map(each => [
          each.remoteUser,
          each.version,
          each.installRoot,
          each.client,
          each.channel.identity(),
        ]),
        read,
        fake.started.some(each => each.programArguments.includes(PLACED.entry)),
        tokens,
      ],
      [
        'configuration',
        [['ubuntu', '1.0.0', '', CLIENT, 'Ubuntu']],
        [
          '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work\\proj\\.devcontainer\\devcontainer.json',
        ],
        true,
        ['token'],
      ],
    );
  });

  it('F-0413 6.4a (c5999-wsl-delimiter): the Compose file list the CLI in a distro is given is joined with `:`, whatever the Windows client uses', async () => {
    const {dependencies, fake} = composed({
      user: 'ubuntu',
      client: CLIENT,
      composeEnv: 'COMPOSE_FILE=a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n',
    });
    await dependencies
      .cliFor(UBUNTU, {})
      .readConfiguration(TARGET, undefined, () => undefined, NEVER);
    deepStrictEqual(
      fake.started.map(each => each.environment.COMPOSE_FILE),
      [undefined, 'a.yml:b.yml'],
    );
  });

  it('ADR-0009: without the packaged hashes, with no default user, or with a placement that fails, the run is the CLI’s start failure, nothing of the CLI runs, and the log says why', async () => {
    const cases = [
      composed({user: 'ubuntu', client: undefined}),
      composed({user: undefined, client: CLIENT}),
      composed({
        user: 'ubuntu',
        client: CLIENT,
        placement: {kind: 'failed', failure: cliNotPlaced()},
      }),
    ];
    const outcomes = [];
    for (const {dependencies, fake, sink} of cases) {
      const result = await dependencies
        .cliFor(UBUNTU, {})
        .readConfiguration(TARGET, undefined, () => undefined, NEVER);
      outcomes.push([
        result.kind,
        fake.started.some(each => each.programArguments.includes('setsid')),
        messagesOf(sink).find(message => message.startsWith('the ')),
      ]);
    }
    deepStrictEqual(outcomes, [
      [
        'spawnFailed',
        false,
        "the dev container CLI's packaged hashes could not be read",
      ],
      [
        'spawnFailed',
        false,
        'the default user of the WSL distro Ubuntu is unknown',
      ],
      [
        'spawnFailed',
        false,
        'the dev container CLI was not placed in the WSL distro Ubuntu',
      ],
    ]);
  });

  it('F-0207 BR-15, BR-18: the settings and the settings’ engine are the ports’ own, read at each call', () => {
    const {dependencies} = composed({});
    deepStrictEqual(
      [dependencies.settings(), dependencies.engineSettings()],
      [
        {executeInWSL: true, executeInWSLDistro: ''},
        {DOCKER_CONTEXT: 'from-settings'},
      ],
    );
  });
});
