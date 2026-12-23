import {deepStrictEqual} from 'node:assert';
import {
  cliNotPlaced,
  relayFailed,
  requirementsNotMet,
  serverFailed,
} from '../../src/connect/failures.ts';
import {attachedPayloadOf} from '../../src/attach/payload.ts';
import {attachPickKeyOf} from '../../src/attach/pick-record.ts';
import {attachedAnswerOf, exits} from './attach.fixture.ts';
import {attachedReadyTarget} from '../../src/connect/attached-bridge.ts';
import {
  ATTACH_RUN_COPY,
  connected,
  inputOf,
  type Scene,
  sceneOf,
} from './connector.fixture.ts';

const PAYLOAD = attachedPayloadOf({containerName: '/web'});
const CONTAINER_ID = 'a'.repeat(64);
const PICK_KEY = attachPickKeyOf({containerName: '/web'});
const NAME_FILE = '/storage-of-the-fixture/nameConfigs/web.json';

/** A scene whose engine knows the container `web` in `state` and answers the Alpine step by `alpine`. */
function attachedScene(state: string | undefined, alpine = 1): Scene {
  const scene = sceneOf({}, {attached: true});
  scene.attachPicks.push(PICK_KEY);
  scene.bootstrapAnswer = attachedAnswerOf(state, CONTAINER_ID, alpine);
  return scene;
}

/** Gives `scene` a relay host that has the ipc socket up. */
function withIpcSocket(scene: Scene): void {
  scene.relayHostStart = {
    kind: 'started',
    host: {
      variables: {REMOTE_CONTAINERS_IPC: '/tmp/i.sock'},
      kinds: [],
      dispose: () => undefined,
    },
  };
}

describe('the connector of an attached container (card containers-163, #2030)', () => {
  it('F-0601 AC-1, AC-12 (c163-connector-ready): a running container is found, set up and connected, trusted, with its id recorded and found again for the recovery picks', async () => {
    const scene = attachedScene('running');
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      {
        trusted: 'trusted' in result && result.trusted,
        connected: 'connectionToken' in result,
        setUps: scene.setUps,
        found: scene.connector.attachedContainer()?.name,
        recorded: scene.attachedIds,
        servers: scene.serverRequests.length,
      },
      {
        trusted: true,
        connected: true,
        setUps: [CONTAINER_ID],
        found: 'web',
        recorded: {[PAYLOAD]: CONTAINER_ID},
        servers: 1,
      },
    );
  });

  it('F-1002 BR-16 (card containers-181): an attach ignores the helper location: the ipc kind is set up and the system helper is written whatever the user’s value, and nothing says it is not enabled', async () => {
    const scene = attachedScene('running');
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    withIpcSocket(scene);
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        scene.helperScripts.length,
        scene.sink.lines.filter(line =>
          line.message.includes('credential helper is not enabled'),
        ),
      ],
      [['ssh-agent', 'ipc'], 2, []],
    );
  });

  it('F-1002 BR-16 (card containers-181): an attach sets the global helper whatever the user’s location, as for global', async () => {
    const scene = attachedScene('running');
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    withIpcSocket(scene);
    await scene.connector.connect(inputOf(PAYLOAD));
    await scene.personalize();
    deepStrictEqual(scene.globalScripts.length, 1);
  });

  it('F-1007 AC-4: an attach hands the background run no dotfiles, with a repository in the user’s settings and in the container’s', async () => {
    const scene = attachedScene('running');
    scene.personalization.dotfilesRepository = 'owner/repo';
    scene.machineSettingsFile = '{"dotfiles.repository": "owner/machine"}';
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.backgroundDotfiles, [undefined]);
  });

  it('F-0411 BR-13 (safe-attached): an attach has no host folder, so phase P never asks Git about a safe directory', async () => {
    const scene = attachedScene('running');
    await scene.connector.connect(inputOf(PAYLOAD));
    await scene.personalize();
    deepStrictEqual([scene.safeScripts, scene.safeRootCalls], [[], []]);
  });

  it('F-1001 AC-3, AC-4 (card containers-181): an attach runs the Git configuration copy in phase P, as for a dev container', async () => {
    const scene = attachedScene('running');
    await scene.connector.connect(inputOf(PAYLOAD));
    await scene.personalize();
    deepStrictEqual([scene.hostConfigAsked, scene.copyScripts.length], [1, 2]);
  });

  it('F-0502 AC-16, F-1001 6.10 (card #5781): an attach to a container without git logs that it has none, and a connect from a configuration logs nothing of it', async () => {
    const attached = attachedScene('running');
    attached.containerHasNoGit = true;
    await attached.connector.connect(inputOf(PAYLOAD));
    await attached.personalize();
    const configured = sceneOf();
    configured.containerHasNoGit = true;
    await connected(configured);
    await configured.personalize();
    const logged = [attached, configured].map(scene =>
      scene.sink.lines.filter(line => line.message.includes('has no git')),
    );
    deepStrictEqual(
      logged.map(lines => lines.map(line => [line.level, line.message])),
      [
        [
          [
            'info',
            "the container has no git: the host's Git configuration is not copied and no credential helper is set",
          ],
        ],
        [],
      ],
    );
  });

  it('F-0601 AC-12, F-0602 BR-4 (c163-connector-server): the server is installed for the merged remote user with no volume, the extensions once for each user and the preview line always; the container keeps no label, mount or volume', async () => {
    const scene = attachedScene('running');
    scene.setUpResult = {
      kind: 'setUp',
      mergedConfiguration: {
        remoteUser: 'node',
        customizations: {vscode: [{extensions: ['a.b']}]},
      },
    };
    const exec = scene.bootstrapAnswer;
    scene.bootstrapAnswer = argv => exec(argv);
    await scene.connector.connect(inputOf(PAYLOAD));
    const [request] = scene.serverRequests;
    deepStrictEqual(
      {
        user: request?.remoteUser,
        volume: request?.volumeMounted,
        created: request?.created,
        extensions: request?.defaultExtensions,
        once: request?.extensionsOncePerUser,
        preview: request?.previewNoteAlways,
        engineCalls: scene.engineCalls
          .map(call => call.argv[0])
          .filter(each =>
            ['run', 'create', 'commit', 'volume'].includes(String(each)),
          ),
      },
      {
        user: 'node',
        volume: false,
        created: false,
        extensions: ['a.b'],
        once: true,
        preview: true,
        engineCalls: [],
      },
    );
  });

  it('F-0601 AC-63, AC-17: a server that cannot be installed ends an attach in the attach failure, and a requirements failure keeps its own', async () => {
    const kinds: Array<string | undefined> = [];
    for (const failed of [
      serverFailed(),
      relayFailed(),
      cliNotPlaced(),
      requirementsNotMet('too old'),
    ]) {
      const scene = attachedScene('running');
      scene.server = () => Promise.resolve({kind: 'failed', failure: failed});
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      kinds.push('kind' in result ? result.kind : undefined);
    }
    deepStrictEqual(kinds, [
      'attachFailed',
      'attachFailed',
      'attachFailed',
      'requirementsNotMet',
    ]);
  });

  it('F-0601 AC-12, F-0602 7.E5 (c163-connector-user): without a merged remote user the container’s own user is the one, and a user the container does not have ends in the set-up failure with nothing installed', async () => {
    const own = attachedScene('running');
    const answer = own.bootstrapAnswer;
    own.bootstrapAnswer = argv =>
      argv[0] === 'exec' && argv.includes('sh')
        ? exits(0, 'app\n')
        : answer(argv);
    await own.connector.connect(inputOf(PAYLOAD));
    const missing = attachedScene('running');
    missing.setUpResult = {
      kind: 'setUp',
      mergedConfiguration: {remoteUser: 'ghost'},
    };
    const known = missing.bootstrapAnswer;
    missing.bootstrapAnswer = argv =>
      argv.includes('id') ? exits(1) : known(argv);
    const result = await missing.connector.connect(inputOf(PAYLOAD));
    const silent = attachedScene('running');
    const quiet = silent.bootstrapAnswer;
    silent.bootstrapAnswer = argv =>
      argv[0] === 'exec' && argv.includes('sh') ? exits(1) : quiet(argv);
    const unknown = await silent.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        own.serverRequests[0]?.remoteUser,
        'kind' in result ? result.kind : undefined,
        missing.serverRequests.length,
        'kind' in unknown ? unknown.kind : undefined,
      ],
      ['app', 'attachFailed', 0, 'attachFailed'],
    );
  });

  it('F-0601 AC-1 (c163-connector-missing): a name no container has ends in the failure that offers another container, and nothing is found', async () => {
    const scene = attachedScene(undefined);
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        'kind' in result ? result.kind : undefined,
        scene.setUps,
        scene.connector.attachedContainer(),
      ],
      ['attachedNotFound', [], undefined],
    );
  });

  it('F-0601 AC-1 (c163-connector-stopped): a container that does not run is never started by the connect, and its recovery starts it through the engine it was found with', async () => {
    const scene = attachedScene('exited');
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    const started = await scene.connector.startAttachedContainer();
    deepStrictEqual(
      [
        'kind' in result ? result.kind : undefined,
        scene.setUps,
        started,
        scene.engineCalls.some(call => call.argv[0] === 'start'),
      ],
      ['attachedNotRunning', [], true, true],
    );
  });

  it('F-0601 AC-1 (c163-connector-nothing-found): with no container found the recovery has nothing to start', async () => {
    const scene = attachedScene(undefined);
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(await scene.connector.startAttachedContainer(), false);
  });

  it('F-0601 AC-1 (c163-connector-engine): an engine program the settings cannot name ends the connect before the container is looked for', async () => {
    const scene = attachedScene('running');
    scene.dockerPath = 'tools/docker';
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        'kind' in result ? result.kind : undefined,
        scene.engineCalls.length,
        scene.setUps,
      ],
      ['engineCheckFailed', 0, []],
    );
  });

  it('F-0601 AC-1 (c163-connector-no-dependencies): without the attach dependencies an attached payload is no authority the connector reads', async () => {
    const scene = sceneOf({});
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      'kind' in result ? result.kind : undefined,
      'malformedAuthority',
    );
  });

  it('F-0601 AC-1 (c163-connector-cancel): a connect cancelled while the container is looked for ends as cancelled, and sets nothing up', async () => {
    const scene = attachedScene('running');
    const answer = scene.bootstrapAnswer;
    scene.bootstrapAnswer = argv => {
      scene.connector.cancel();
      return answer(argv);
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      ['kind' in result ? result.kind : undefined, scene.setUps],
      ['cancelled', []],
    );
  });

  it('F-0601 AC-1 (c163-connector-gate): a target the user never picked meets the attach warning inside the connector, whichever registration called it: Cancel connects nothing and asks the engine nothing, and confirming records it and goes on', async () => {
    const cancelled = attachedScene('running');
    cancelled.attachPicks.length = 0;
    cancelled.confirmAnswer = false;
    const first = await cancelled.connector.connect(inputOf(PAYLOAD));
    const confirmed = attachedScene('running');
    confirmed.attachPicks.length = 0;
    await confirmed.connector.connect(inputOf(PAYLOAD));
    await confirmed.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      {
        refused: 'kind' in first ? first.kind : undefined,
        engineAsked: cancelled.engineCalls.length,
        recorded: cancelled.attachPicks,
        confirmedPicks: confirmed.attachPicks,
        questions: confirmed.confirmations,
        setUps: confirmed.setUps.length,
      },
      {
        refused: 'attachWarningRefused',
        engineAsked: 0,
        recorded: [],
        confirmedPicks: [PICK_KEY],
        questions: 1,
        setUps: 2,
      },
    );
  });

  it('F-0601 AC-1 (c163-connector-cancel-user): a connect cancelled while the remote user is looked for ends as cancelled, and installs nothing', async () => {
    const scene = attachedScene('running');
    const answer = scene.bootstrapAnswer;
    scene.bootstrapAnswer = argv => {
      if (argv[0] === 'exec' && argv.includes('sh')) {
        scene.connector.cancel();
        return exits(1);
      }
      return answer(argv);
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      ['kind' in result ? result.kind : undefined, scene.serverRequests.length],
      ['cancelled', 0],
    );
  });

  it('F-0602 AC-11 (c163-connector-hooks): the blocking commands run on the container before the server starts and the rest after the connect, and the window registers as one that does not own, with nothing to stop', async () => {
    const scene = attachedScene('running');
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        scene.lifecycleRuns,
        scene.shutdownSent.map(request => ({...request, connectionId: ''})),
      ],
      [
        [
          `adopt ${CONTAINER_ID}`,
          'server files',
          'relay host',
          'blocking {}',
          'server start',
          'background {}',
        ],
        [
          {
            type: 'register',
            connectionId: '',
            identity: {containerName: 'web'},
            engine: {dockerPath: 'docker', environment: {}},
            owning: false,
          },
          {
            type: 'container',
            connectionId: '',
            containerId: CONTAINER_ID,
            action: 'none',
          },
        ],
      ],
    );
  });

  it('F-0602 AC-11, BR-9 (c163-connector-hook-failed): a blocking command that fails ends the connect without a server, and the window’s connection, which told its container, says it failed and does not leave', async () => {
    const scene = attachedScene('running');
    scene.blockingResult = {
      kind: 'lifecycleFailed',
      hook: 'postCreateCommand',
      part: undefined,
      message: 'exit 1',
      containerId: CONTAINER_ID,
      foundContainerId: CONTAINER_ID,
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        'connectionToken' in result,
        scene.lifecycleRuns.includes('server start'),
        scene.shutdownSent.map(request => request.type),
      ],
      [false, false, ['register', 'container', 'failed']],
    );
  });

  it('F-0415 AC-28 (c163-connector-post-start): the attached path adopts with the post-start stage its merged configuration sets, so neither command is no stage and a postStartCommands is one', async () => {
    const none = attachedScene('running');
    await none.connector.connect(inputOf(PAYLOAD));
    const some = attachedScene('running');
    some.setUpResult = {
      kind: 'setUp',
      mergedConfiguration: {postStartCommands: ['x']},
    };
    await some.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [none.adoptedStages, some.adoptedStages],
      [[false], [true]],
    );
  });
});

/** Connects `scene` and runs one lifecycle run through the bridge its lifecycle got; gives what the run read and logged. */
async function attachedRunOf(scene: Scene): Promise<{
  override: Array<string | undefined>;
  copySteps: string[];
  ignoredLines: string[];
}> {
  await scene.connector.connect(inputOf(PAYLOAD));
  await scene.lifecycleBridges.at(-1)?.runUserCommands(
    attachedReadyTarget({
      containerId: CONTAINER_ID,
      dockerPath: 'docker',
      logLevel: 'info',
    }),
    CONTAINER_ID,
    () => undefined,
    new AbortController().signal,
  );
  return {
    override: scene.attachedRuns.map(target => target.overrideConfigFile),
    copySteps: scene.copySteps,
    ignoredLines: scene.sink.lines
      .map(line => `${line.level}: ${line.message}`)
      .filter(line => line.includes('is ignored')),
  };
}

describe('the lifecycle runs of an attached container whose file names a working folder the window ignores (card #4505)', () => {
  it('F-0602 AC-40 (c4505-connector-copy): each run reads a copy of the file without its workspaceFolder, removed once the run ends, and the ignored value is logged once', async () => {
    const scene = attachedScene('running');
    scene.attachConfig = {
      file: NAME_FILE,
      text: '{"workspaceFolder": "tmp", "postAttachCommand": "pwd"}',
    };
    deepStrictEqual(await attachedRunOf(scene), {
      override: [ATTACH_RUN_COPY],
      copySteps: ['copy {"postAttachCommand":"pwd"}', 'removed'],
      ignoredLines: [
        `info: the workspaceFolder "tmp" of ${NAME_FILE} is ignored: it does not start with /`,
      ],
    });
  });

  it('F-0602 AC-40 (c4505-connector-no-copy): an absolute working folder, no file, or a file that can’t be read gives the runs no copy and logs nothing', async () => {
    const absolute = attachedScene('running');
    absolute.attachConfig = {
      file: NAME_FILE,
      text: '{"workspaceFolder": "/root"}',
    };
    const unread = attachedScene('running');
    unread.attachConfig = {file: NAME_FILE, text: undefined};
    const none = attachedScene('running');
    const nothing = {
      override: [undefined],
      copySteps: [],
      ignoredLines: [],
    };
    deepStrictEqual(
      [
        await attachedRunOf(absolute),
        await attachedRunOf(unread),
        await attachedRunOf(none),
      ],
      [nothing, nothing, nothing],
    );
  });
});
