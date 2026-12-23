import {deepStrictEqual} from 'node:assert';
import type {Connected, DecodedTarget, Failed} from 'lib-authority';
import type {ExecServer} from 'lib-server';
import type {SshHost} from '../../src/connect/ssh-connect.ts';
import type {ShutdownRequest} from '../../src/shutdown/protocol.ts';
import type {NodeCliPorts} from '../../src/cli/node-cli-ports.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';
import {attachedPayloadOf} from '../../src/attach/payload.ts';
import {attachPickKeyOf} from '../../src/attach/pick-record.ts';
import {attachedAnswerOf} from './attach.fixture.ts';
import {
  inputOf,
  leaveRebuildIntent,
  PAYLOAD,
  sceneOf,
} from './connector.fixture.ts';
import {handoffFolderOf} from './handoff-kinds.fixture.ts';

/** What a connect's failure is, or `connected`. */
function failedKind(result: Connected | Failed): string {
  return 'kind' in result ? result.kind : 'connected';
}

const OUTER: DecodedTarget = {
  family: 'ssh-remote',
  target: {kind: 'plain', text: 'devbox'},
  rawHostString: 'devbox',
};

/** What a scene's SSH side saw: the exec servers it was handed, and the docker files its engines were made for. */
interface Seen {
  servers: unknown[];
  dockerPaths: string[];
  /** What the SSH host's shutdown helper was told, in order. */
  hostShutdown: ShutdownRequest[];
}

/** The system calls of the SSH host, which the routed bootstrap's CLI must be started with. */
const HOST_PORTS: NodeCliPorts = {
  spawn: () => Promise.resolve({kind: 'failed', message: 'the host'}),
  killGroup: () => undefined,
};

/** A scene whose SSH side makes a host of each exec server it is given, or fails with `failure`; with volumes, a clone can connect. */
function sshScene(failure?: string, volumes = false, attached = false) {
  const seen: Seen = {servers: [], dockerPaths: [], hostShutdown: []};
  const hostFolders: {
    exists: boolean;
    dockerConfiguration: string | undefined;
  } = {
    exists: true,
    dockerConfiguration: undefined,
  };
  const routeCalls: string[] = [];
  const standIns = {disposeFails: false};
  const scene = sceneOf(
    {},
    {
      volumes,
      attached,
      sshHosts: (engine, bridge) => ({
        hostOf: (server: ExecServer) => {
          seen.servers.push(server);
          if (failure !== undefined) {
            return Promise.resolve({kind: 'failed' as const, detail: failure});
          }
          const host: SshHost = {
            alias: 'devbox',
            shutdown: {
              send: request => {
                seen.hostShutdown.push(request);
                return Promise.resolve();
              },
            },
            engineFor: dockerPath => {
              seen.dockerPaths.push(dockerPath);
              return engine;
            },
            cliPorts: HOST_PORTS,
            pathExists: () => Promise.resolve(hostFolders.exists),
            dockerConfiguration: () =>
              Promise.resolve(hostFolders.dockerConfiguration),
            cliFor: environment => {
              routeCalls.push(
                `cliFor ${String(environment.REMOTE_OSS_INSPECT_VOLUME)}`,
              );
              return bridge;
            },
            volumeBridgeFor: (environment, volume) => {
              routeCalls.push(
                `volumeBridgeFor ${volume.configText} ${JSON.stringify(environment)}`,
              );
              return bridge;
            },
            standIn: () => {
              routeCalls.push('standIn');
              return Promise.resolve({
                folder: '/tmp/host-stand-in',
                dispose: () => {
                  routeCalls.push('standIn disposed');
                  return standIns.disposeFails
                    ? Promise.reject(new Error('the exec server is closed'))
                    : Promise.resolve();
                },
              });
            },
            exploreStorage: () => {
              routeCalls.push('exploreStorage');
              return Promise.resolve({
                storageFolder: '/home/dev/.local/state/remote-oss',
                join: (...parts: string[]) => parts.join('/'),
                exists: () => Promise.resolve(true),
                write: () => Promise.resolve(),
              });
            },
            buildContext: sources => {
              routeCalls.push(`buildContext ${sources.dockerfile}`);
              return Promise.resolve({
                folder: '/tmp/host-context',
                dispose: () => Promise.resolve(),
              });
            },
          };
          return Promise.resolve(host);
        },
        engineSettings: () => ({}),
      }),
    },
  );
  return {scene, seen, hostFolders, routeCalls, standIns};
}

/** A connect of the folder's payload nested in `outer`, handed `execServer`. */
function nestedInput(execServer: object | undefined, outer = OUTER) {
  return {
    ...inputOf(PAYLOAD),
    target: {payload: PAYLOAD, outer},
    ...(execServer === undefined ? {} : {execServer}),
  };
}

/** A scene that connected over the SSH host's engine, and one that made the same connect on this machine. */
async function connectedOverSshAndLocally(): Promise<{
  scene: ReturnType<typeof sshScene>['scene'];
  local: ReturnType<typeof sceneOf>;
}> {
  const {scene} = sshScene();
  await scene.connector.connect(nestedInput({}));
  const local = sceneOf();
  await local.connector.connect(inputOf(PAYLOAD));
  return {scene, local};
}

describe('the connector nested in an SSH window (card #3245)', () => {
  it('F-1302 R-89: every resolve takes the exec server it is given, and none is kept: a second resolve uses the second', async () => {
    const {scene, seen} = sshScene();
    const first = {name: 'first'};
    const second = {name: 'second'};
    await scene.connector.connect(nestedInput(first));
    await scene.connector.connect(nestedInput(second));
    deepStrictEqual([seen.servers, scene.engineFiles], [[first, second], []]);
  });

  it('F-1302 BR-5: the engine, the shell and the CLI of a connect are the SSH host’s, the engine made for the docker the settings name and the shell for sh, and the local engine is never asked', async () => {
    const {scene, seen} = sshScene();
    const result = await scene.connector.connect(nestedInput({}));
    deepStrictEqual(
      ['connectionToken' in result, seen.dockerPaths, scene.engineFiles],
      [true, ['docker', 'sh'], []],
    );
  });

  it('F-1302 AC-4, card #4979: the held connection of a connect on the SSH host says its engine runs there, with the program the settings name', async () => {
    const {scene} = sshScene();
    await scene.connector.connect(nestedInput({}));
    const held = scene.connector.heldConnection();
    deepStrictEqual([held?.dockerPath, held?.engineHost], ['docker', 'ssh']);
  });

  it('F-1302 R-89: a connect over the SSH host’s engine registers with the SSH host’s shutdown helper and tells the local one nothing, where the same connect on this machine registers with the local one', async () => {
    const {scene, seen} = sshScene();
    await scene.connector.connect(nestedInput({}));
    const local = sceneOf();
    await local.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        scene.shutdownSent.map(request => request.type),
        seen.hostShutdown.some(request => request.type === 'register'),
        local.shutdownSent.some(request => request.type === 'register'),
        scene.sink.lines.filter(line => line.message.includes('not stopped'))
          .length,
      ],
      [[], true, true, 0],
    );
  });

  it('F-1302 AC-4: a resolve of the nested window takes the rebuild intent left under its whole payload, and runs it over the SSH host’s engine, never this machine’s', async () => {
    const key = `${PAYLOAD}@ssh-remote+devbox`;
    const {scene, seen} = sshScene();
    await leaveRebuildIntent(scene, key);
    const result = await scene.connector.connect({
      ...nestedInput({}),
      rawHostString: key,
    });
    deepStrictEqual(
      [
        'connectionToken' in result,
        scene.prepared.map(request => request.rebuild),
        scene.files.names(handoffFolderOf('rebuild-intent')),
        seen.dockerPaths,
        scene.engineFiles,
      ],
      [true, [{buildNoCache: true}], [], ['docker', 'sh'], []],
    );
  });

  it('F-1302 AC-4: a host that refuses the route at the resolve of a rebuild is the one setup dialog, nothing is built and the intent is not left behind', async () => {
    const key = `${PAYLOAD}@ssh-remote+devbox`;
    const {scene} = sshScene('the host refused the spawn');
    await leaveRebuildIntent(scene, key);
    const result = await scene.connector.connect({
      ...nestedInput({}),
      rawHostString: key,
    });
    deepStrictEqual(
      [
        failedKind(result),
        scene.prepared.length,
        scene.files.names(handoffFolderOf('rebuild-intent')),
      ],
      ['containerSetupFailed', 0, []],
    );
  });

  it('F-1302 AC-23: a connect over the SSH host names the host in the window’s identity, and the same connect on this machine names none', async () => {
    const {scene, local} = await connectedOverSshAndLocally();
    deepStrictEqual(
      [
        scene.connector.heldIdentity()?.sshHost,
        local.connector.heldIdentity()?.sshHost,
      ],
      ['devbox', undefined],
    );
  });

  /** An SSH-routed scene whose relay host started with the `ipc` variable, with the Docker configurations of this machine and the host. */
  function dockerSshScene(local: string | undefined, host: string | undefined) {
    const made = sshScene();
    made.scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {REMOTE_CONTAINERS_IPC: '/tmp/i.sock'},
        kinds: [],
        dispose: () => undefined,
      },
    };
    made.scene.hostDockerConfiguration = local;
    made.hostFolders.dockerConfiguration = host;
    return made;
  }

  it('F-1005 AC-19, AC-40: in a window that goes through an SSH host, a credential source on this machine or on the SSH host is enough, and with neither nothing is made', async () => {
    const SOURCE = '{"credsStore": "desktop"}';
    const results = [];
    for (const [local, host] of [
      [undefined, SOURCE],
      [SOURCE, undefined],
      ['{}', '{"auths": {"r": {"auth": "x"}}}'],
      ['{}', '{}'],
      [undefined, undefined],
    ] as const) {
      const {scene} = dockerSshScene(local, host);
      await scene.connector.connect(nestedInput({}));
      results.push(scene.dockerScripts.length);
    }
    deepStrictEqual(results, [2, 2, 2, 0, 0]);
  });

  it('F-1005 AC-19: a window with no SSH host reads this machine’s configuration alone', async () => {
    const {scene} = dockerSshScene(undefined, '{"credsStore": "desktop"}');
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.dockerScripts, []);
  });

  it('F-1302 BR-4: a folder that is not on the SSH host fails the connect, whatever this machine has', async () => {
    const {scene, hostFolders} = sshScene();
    hostFolders.exists = false;
    const result = await scene.connector.connect(nestedInput({}));
    deepStrictEqual(failedKind(result), 'containerSetupFailed');
  });

  it('F-1302 7.E1: a resolve with no exec server is the remote-engine failure, and no host is made', async () => {
    const {scene, seen} = sshScene();
    const result = await scene.connector.connect(nestedInput(undefined));
    deepStrictEqual([failedKind(result), seen.servers], ['remoteEngine', []]);
  });

  it('F-1302 7.E1: a host that could not be made fails the connect with the setup failure', async () => {
    const {scene} = sshScene('the SSH host names no user');
    const result = await scene.connector.connect(nestedInput({}));
    deepStrictEqual(failedKind(result), 'containerSetupFailed');
  });

  it('F-0705 AC-26: a resolve handed an exec server and a target with no outer hop, as the editor hands it, still makes the SSH host’s route, over the exec server it was given', async () => {
    const {scene, seen} = sshScene();
    const server = {name: 'outer hop'};
    const result = await scene.connector.connect({
      ...inputOf(PAYLOAD),
      execServer: server,
    });
    deepStrictEqual(
      [seen.servers, scene.engineFiles, failedKind(result)],
      [[server], [], 'connected'],
    );
  });

  it('F-0705 AC-26: a connect that throws is logged with its reason before the editor is told, where the log used to end at the phase’s duration', async () => {
    const scene = sceneOf(
      {},
      {
        sshHosts: () => ({
          hostOf: () => Promise.reject(new Error('the exec server closed')),
          engineSettings: () => ({}),
        }),
      },
    );
    const outcome = await scene.connector.connect(nestedInput({})).then(
      () => 'resolved',
      (caught: unknown) => String(caught),
    );
    deepStrictEqual(
      [
        outcome,
        scene.sink.lines.some(line =>
          line.message.endsWith(
            'Resolving Remote failed: the exec server closed',
          ),
        ),
      ],
      ['Error: the exec server closed', true],
    );
  });

  it('F-1302: an outer hop that is a tunnel is still the remote-engine failure, with no host made', async () => {
    const {scene, seen} = sshScene();
    const result = await scene.connector.connect(
      nestedInput(
        {},
        {
          family: 'tunnel',
          target: {tunnelName: 'devbox'},
          rawHostString: 'devbox',
        },
      ),
    );
    deepStrictEqual([failedKind(result), seen.servers], ['remoteEngine', []]);
  });

  it('F-1302: a target nested in a WSL window stays on this machine’s path, whatever exec server the editor handed it: no SSH host is made', async () => {
    const {scene, seen} = sshScene();
    const result = await scene.connector.connect(
      nestedInput(
        {},
        {
          family: 'wsl',
          target: {distro: 'Ubuntu'},
          rawHostString: 'Ubuntu',
        },
      ),
    );
    deepStrictEqual([failedKind(result), seen.servers], ['connected', []]);
  });
});

const VOLUME_PAYLOAD = volumePayloadOf({
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: '__UNIQUE__',
  folder: 'r',
  cloneInfo: {urlToClone: 'https://github.com/o/r'},
  inspectVolume: false,
});

const EXPLORED = volumePayloadOf({
  kind: 'volume',
  repositoryPath: '',
  volumeName: 'data',
  folder: 'volume',
  inspectVolume: true,
});

/** A connect of the clone nested in `outer`, handed `execServer`. */
function volumeInput(payload = VOLUME_PAYLOAD) {
  return {
    ...inputOf(payload),
    target: {payload, outer: OUTER},
    execServer: {},
  };
}

/** The bootstrap engine's answers of a clone that starts: its container is boot1. */
function bootstrapStarts(argv: readonly string[]) {
  return argv[0] === 'run'
    ? {kind: 'ran' as const, status: 0, stdout: 'boot1\n', stderr: ''}
    : undefined;
}

/** What the local volume side was asked, which a routed clone must not ask. */
const LOCAL_ONLY = ['standIn', 'buildContext', 'hostBridge'];

/** The calls of the local volume side that a routed clone must never make. */
function localCalls(scene: {volumeCalls: string[]}): string[] {
  return scene.volumeCalls.filter(call =>
    LOCAL_ONLY.some(name => call.startsWith(name)),
  );
}

describe('the connector of an attached container nested in an SSH window (card #5040)', () => {
  const ATTACHED = attachedPayloadOf({containerName: '/web'});
  const CONTAINER_ID = 'a'.repeat(64);

  /** A scene whose SSH host's engine knows the container `web` in `state`. */
  function attachedOverSsh(state: string | undefined) {
    const found = sshScene(undefined, false, true);
    found.scene.attachPicks.push(attachPickKeyOf({containerName: '/web'}));
    found.scene.bootstrapAnswer = attachedAnswerOf(state, CONTAINER_ID);
    return found;
  }

  /** A connect of the attached payload nested in `outer`, handed `execServer`. */
  function attachedInput(execServer: object | undefined) {
    return {
      ...inputOf(ATTACHED),
      target: {payload: ATTACHED, outer: OUTER},
      ...(execServer === undefined ? {} : {execServer}),
    };
  }

  it('F-0601 AC-25: an attached payload handed an exec server connects with the host’s engine, shell and CLI, never this machine’s, and tells the local shutdown helper nothing', async () => {
    const {scene, seen, routeCalls} = attachedOverSsh('running');
    const result = await scene.connector.connect(attachedInput({}));
    deepStrictEqual(
      [
        'connectionToken' in result,
        seen.dockerPaths,
        scene.engineFiles,
        routeCalls.length > 0,
        scene.setUps,
        scene.shutdownSent,
        scene.connector.routedAlias(),
      ],
      [true, ['docker', 'sh'], [], true, [CONTAINER_ID], [], 'devbox'],
    );
  });

  it('F-0601 AC-25, card #4979: the held connection of an attached container on the SSH host says its engine runs there, with the program the settings name, and an attach on this machine says local', async () => {
    const {scene} = attachedOverSsh('running');
    await scene.connector.connect(attachedInput({}));
    const local = attachedOverSsh('running').scene;
    await local.connector.connect(inputOf(ATTACHED));
    deepStrictEqual(
      [scene, local].map(each => {
        const held = each.connector.heldConnection();
        return [held?.dockerPath, held?.engineHost];
      }),
      [
        ['docker', 'ssh'],
        ['docker', 'local'],
      ],
    );
  });

  it('F-0601 AC-25: an attached payload with no exec server is the remote-engine failure, and no host is made', async () => {
    const {scene, seen} = attachedOverSsh('running');
    const result = await scene.connector.connect(attachedInput(undefined));
    deepStrictEqual([failedKind(result), seen.servers], ['remoteEngine', []]);
  });

  it('F-0601 AC-69 (c): a container that is not running on the host fails the connect with the dialog naming the host, never starting it by itself', async () => {
    const {scene} = attachedOverSsh('exited');
    const result = await scene.connector.connect(attachedInput({}));
    deepStrictEqual(
      [
        'reason' in result ? result.reason : undefined,
        scene.setUps,
        scene.engineCalls.some(call => call.argv[0] === 'start'),
      ],
      [{id: 'S054', values: ['alpine:latest', 'web', ' @ devbox']}, [], false],
    );
  });

  it('F-0601 AC-25: an attached payload with no outer hop and no exec server is unchanged: this machine’s engine, and no host asked', async () => {
    const {scene, seen} = attachedOverSsh('running');
    const result = await scene.connector.connect(inputOf(ATTACHED));
    deepStrictEqual(
      [
        'connectionToken' in result,
        seen.servers,
        scene.engineFiles.length > 0,
        scene.connector.routedAlias(),
      ],
      [true, [], true, undefined],
    );
  });
});

describe('the connector of a clone in a volume nested in an SSH window (card #4391)', () => {
  it('F-1302 AC-12: the clone is built on the SSH host: its engine, its CLI bridge, its stand-in folder and its build context are the route’s, and none of the local ones is made', async () => {
    const {scene, seen, routeCalls} = sshScene(undefined, true);
    scene.bootstrapAnswer = bootstrapStarts;
    const result = await scene.connector.connect(volumeInput());
    await new Promise(setImmediate);
    scene.backgroundStages[0]?.ended();
    deepStrictEqual(
      {
        connected: 'connectionToken' in result,
        dockerPaths: seen.dockerPaths,
        routed: routeCalls.map(call => call.split(' ')[0]),
        local: localCalls(scene),
        localEngine: scene.engineFiles,
        shutdown: scene.shutdownSent.map(request => request.type),
      },
      {
        connected: true,
        dockerPaths: ['docker'],
        routed: [
          'standIn',
          'buildContext',
          'volumeBridgeFor',
          'volumeBridgeFor',
          'standIn',
        ],
        local: [],
        localEngine: [],
        shutdown: [],
      },
    );
  });

  it('F-1302 AC-12: a routed clone starts no program on this machine: its engine is the host’s, and the CLI that runs in its bootstrap container is started with the host’s system calls', async () => {
    const {scene} = sshScene(undefined, true);
    scene.bootstrapAnswer = bootstrapStarts;
    await scene.connector.connect(volumeInput());
    deepStrictEqual(
      {bridgePorts: scene.bridgePorts, localEngine: scene.engineFiles},
      {bridgePorts: [HOST_PORTS], localEngine: []},
    );
  });

  it('F-1302 AC-12: the routed clone’s stand-in folder is removed when the resolve fails', async () => {
    const {scene, routeCalls} = sshScene(undefined, true);
    scene.bootstrapAnswer = argv =>
      argv.at(-1) === 'git'
        ? {kind: 'ran', status: 1, stdout: '', stderr: ''}
        : argv[0] === 'run'
          ? {kind: 'ran', status: 0, stdout: 'boot1\n', stderr: ''}
          : undefined;
    const failed = await scene.connector.connect(volumeInput());
    deepStrictEqual(
      ['reason' in failed, routeCalls.at(-1), localCalls(scene)],
      [true, 'standIn disposed', []],
    );
  });

  it('F-1302 AC-12: a clone that has no exec server is still the remote-engine failure', async () => {
    const {scene} = sshScene(undefined, true);
    const result = await scene.connector.connect({
      ...inputOf(VOLUME_PAYLOAD),
      target: {payload: VOLUME_PAYLOAD, outer: OUTER},
    });
    deepStrictEqual(failedKind(result), 'remoteEngine');
  });

  it('F-1302 AC-12: a volume target over a route, in a connector made with no volume support, is the remote-engine failure, and no host is asked for its engine', async () => {
    const {scene, seen} = sshScene();
    const result = await scene.connector.connect(volumeInput());
    deepStrictEqual(
      [failedKind(result), seen.dockerPaths, scene.engineFiles],
      ['remoteEngine', [], []],
    );
  });

  it('F-1302 AC-12: a payload that is neither a folder nor a volume target, over a route, is the remote-engine failure, and no host engine is made', async () => {
    const {scene, seen} = sshScene(undefined, true);
    const result = await scene.connector.connect({
      ...inputOf('not-a-target'),
      target: {payload: 'not-a-target', outer: OUTER},
      execServer: {},
    });
    deepStrictEqual(
      [failedKind(result), seen.dockerPaths, scene.engineFiles],
      ['remoteEngine', [], []],
    );
  });

  it('F-0705 AC-26: an explored volume over the SSH host runs its definition from the host’s storage, on the host’s engine and CLI, and registers nothing with the local shutdown helper', async () => {
    const {scene, seen, routeCalls} = sshScene(undefined, true);
    const result = await scene.connector.connect(volumeInput(EXPLORED));
    deepStrictEqual(
      {
        connected: 'connectionToken' in result,
        dockerPaths: seen.dockerPaths,
        routed: routeCalls,
        local: [scene.volumeCalls, scene.cliEnvironments.length],
        localEngine: scene.engineFiles,
        shutdown: scene.shutdownSent.map(request => request.type),
        prepared: scene.prepared.length,
      },
      {
        connected: true,
        dockerPaths: ['docker'],
        routed: ['exploreStorage', 'cliFor data'],
        local: [[], 0],
        localEngine: [],
        shutdown: [],
        prepared: 1,
      },
    );
  });

  it('F-1302 AC-12: a clone connected on this machine is unchanged: the local stand-in, bridge and build context, and nothing of a route', async () => {
    const {scene, routeCalls} = sshScene(undefined, true);
    const result = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      ['connectionToken' in result, routeCalls, localCalls(scene).length > 0],
      [true, [], true],
    );
  });

  it('F-1302 AC-12: a stand-in that cannot be removed once the clone is connected, for the host’s exec server has gone, is logged and the window stays connected', async () => {
    const {scene, standIns} = sshScene(undefined, true);
    standIns.disposeFails = true;
    scene.bootstrapAnswer = bootstrapStarts;
    const result = await scene.connector.connect(volumeInput());
    await new Promise(setImmediate);
    scene.backgroundStages[0]?.ended();
    await new Promise(setImmediate);
    deepStrictEqual(
      [
        'connectionToken' in result,
        scene.sink.lines.some(line =>
          line.message.includes(
            'the stand-in folder was not removed: the exec server is closed',
          ),
        ),
      ],
      [true, true],
    );
  });
});
