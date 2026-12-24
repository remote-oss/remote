import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {REGISTER_WAIT_MILLISECONDS} from '../../src/shutdown/helper-request.ts';
import {sameIdentity} from '../../src/shutdown/protocol.ts';
import type {CliTarget} from '../../src/cli/cli-arguments.ts';
import type {EngineRunOutcome} from '../../src/engine/engine-host.ts';
import {containerSetupFailed} from '../../src/connect/failures.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';
import {
  inputOf,
  preparedAroundRegister,
  leaveRebuildIntent,
  READY,
  type Scene,
  sceneOf,
} from './connector.fixture.ts';

const EXPLORED_PAYLOAD = volumePayloadOf({
  kind: 'volume',
  repositoryPath: '',
  volumeName: 'data',
  folder: 'volume',
  inspectVolume: true,
});

const VOLUME_PAYLOAD = volumePayloadOf({
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: '__UNIQUE__',
  folder: 'r',
  cloneInfo: {urlToClone: 'https://github.com/o/r'},
  inspectVolume: false,
});

/** An engine answer that exited with `status`. */
function exited(status: number, stdout = ''): EngineRunOutcome {
  return {kind: 'ran', status, stdout, stderr: ''};
}

/** The bootstrap's answers of a plain pass, with `changes` first: a new volume, the container boot1, an empty folder. */
function plainPass(
  changes: (argv: readonly string[]) => EngineRunOutcome | undefined = () =>
    undefined,
): (argv: readonly string[]) => EngineRunOutcome | undefined {
  return argv => {
    const changed = changes(argv);
    if (changed !== undefined) {
      return changed;
    }
    const line = argv.join(' ');
    if (line.startsWith('volume inspect') || line.includes('ls -A')) {
      return exited(1);
    }
    if (argv[0] === 'run') {
      return exited(0, 'boot1\n');
    }
    return argv.includes('cat') ? exited(0, '{"image": "alpine"}') : undefined;
  };
}

/** A scene with the volume dependencies on a client of `clientPlatform`, its bootstrap answering by `answer`. */
function volumeScene(
  answer = plainPass(),
  overrides: Partial<Pick<Scene, 'dockerPath'>> = {},
  clientPlatform = 'linux',
): Scene {
  const scene = sceneOf(overrides, {volumes: true, clientPlatform});
  scene.bootstrapAnswer = answer;
  return scene;
}

/** The engine calls of a scene, as command lines. */
function linesOf(scene: Scene): string[] {
  return scene.engineCalls.map(call => call.argv.join(' '));
}

/** A recovery payload for the volume `r-volume`, and a scene whose user picks that volume. */
function pickedRecoveryScene(): {
  recovery: ReturnType<typeof volumePayloadOf>;
  scene: Scene;
} {
  const recovery = volumePayloadOf({
    kind: 'volume',
    repositoryPath: 'https://github.com/o/r',
    volumeName: 'r-volume',
    folder: 'r',
    inspectVolume: true,
    recovery: true,
  });
  const scene = volumeScene(argv =>
    ['build', 'volume'].includes(String(argv[0])) ? exited(0) : undefined,
  );
  scene.recoveryPicks.push('r-volume');
  return {recovery, scene};
}

/** Connects the clone of `https://github.com/o/r` whose settings give `text` as the external configuration at `file`. */
async function connectedExternal(file: string, text: string) {
  const scene = volumeScene(
    plainPass(argv => (argv.includes('test') ? exited(1) : undefined)),
  );
  scene.derived['https://github.com/o/r'] = {file, text};
  const connected = await scene.connector.connect(
    inputOf(
      volumePayloadOf({
        kind: 'volume',
        repositoryPath: 'https://github.com/o/r',
        volumeName: '__UNIQUE__',
        folder: 'r',
        cloneInfo: {urlToClone: 'https://github.com/o/r'},
        externalConfiguration: file,
        inspectVolume: false,
      }),
    ),
  );
  await new Promise(setImmediate);
  return {scene, connected: 'connectionToken' in connected};
}

describe('the connector of a clone in a volume (card containers-151)', () => {
  /** The account id update a clone into a volume asks for on a client of `clientPlatform`. */
  async function uidUpdateOn(clientPlatform: string): Promise<unknown[]> {
    const scene = volumeScene(plainPass(), {}, clientPlatform);
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    scene.backgroundStages[0]?.ended();
    return scene.prepared.map(request => request.updateRemoteUserUidDefault);
  }

  it('F-0411 BR-13 (safe-volume): a clone in a volume has no host folder, so phase P never asks Git about a safe directory', async () => {
    const scene = volumeScene(plainPass(), {}, 'linux');
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    await scene.personalize();
    deepStrictEqual(
      [scene.hostConfigAsked > 0, scene.safeScripts, scene.safeRootCalls],
      [true, [], []],
    );
  });

  it('F-0416 AC-41, platform table (#4107): a clone into a volume asks for no account id update at all, even when its configuration asks for one, on Windows, macOS and Linux clients alike', async () => {
    deepStrictEqual(
      [
        await uidUpdateOn('win32'),
        await uidUpdateOn('darwin'),
        await uidUpdateOn('linux'),
      ],
      [['never'], ['never'], ['never']],
    );
  });

  /** The Compose workspace mount the volume request carries for a clone whose configuration is `configText`, the volume's name replaced by VOLUME. */
  async function composeMountOf(
    configText: string,
  ): Promise<Array<string | undefined>> {
    const scene = volumeScene(
      plainPass(argv =>
        argv.includes('cat') ? exited(0, configText) : undefined,
      ),
    );
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    scene.backgroundStages[0]?.ended();
    return scene.prepared.map(request =>
      request.composeWorkspaceMount?.replace(
        /source=r-[0-9a-f]+/,
        'source=VOLUME',
      ),
    );
  }

  it('F-0413 AC-48: the volume request of a Compose clone carries the volume at /workspaces as an external mount, and that of an image clone none', async () => {
    deepStrictEqual(
      [
        await composeMountOf(
          '{"dockerComposeFile": "docker-compose.yml", "service": "app"}',
        ),
        await composeMountOf('{"image": "alpine"}'),
      ],
      [
        ['type=volume,source=VOLUME,target=/workspaces,external=true'],
        [undefined],
      ],
    );
  });

  it('F-0302 AC-16: the volume request carries the URI label and the former labels, and the labels the lifecycle chose stay on the up target', async () => {
    const scene = volumeScene();
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    const stage = scene.backgroundStages[0];
    const chosen = ['vsch.local.repository.volume=old'];
    const request = scene.prepared[0];
    stage?.ended();
    deepStrictEqual(
      {
        current: request?.idLabels?.at(-1),
        former: request?.formerIdLabels?.at(-1),
        kept: stage?.targetOf({
          workspaceFolder: '/workspaces/r',
          configFile: '/workspaces/r/.devcontainer/devcontainer.json',
          dockerPath: 'docker',
          idLabels: chosen,
          mountWorkspaceGitRoot: true,
          mountGitWorktreeCommonDir: false,
          features: {defaultFeatures: {}, lockfile: true},
          mounts: [],
          logLevel: 'info',
        }).idLabels,
      },
      {
        current:
          'devcontainer.config_file=file:///workspaces/r/.devcontainer/devcontainer.json',
        former:
          'devcontainer.config_file=/workspaces/r/.devcontainer/devcontainer.json',
        kept: chosen,
      },
    );
  });

  it('F-0701 5.0, ADR-0009: a typed source clones in the bootstrap, reads on the host CLI, connects trusted, registers its volume with the shutdown helper, and removes the bootstrap', async () => {
    const scene = volumeScene();
    const connected = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    const stage = scene.backgroundStages[0];
    const upTarget: CliTarget = {
      workspaceFolder: '/workspaces/r',
      configFile: '/workspaces/r/.devcontainer/devcontainer.json',
      dockerPath: 'docker',
      idLabels: [],
      mountWorkspaceGitRoot: true,
      mountGitWorktreeCommonDir: false,
      features: {defaultFeatures: {}, lockfile: true},
      mounts: [],
      logLevel: 'info',
    };
    stage?.ended();
    deepStrictEqual(
      {
        trusted: 'trusted' in connected && connected.trusted,
        calls: scene.volumeCalls.map(call =>
          call.replace(/source=r-[0-9a-f]+/, 'source=VOLUME'),
        ),
        prepared: scene.prepared.map(request => [
          request.folder,
          request.configFile,
          request.dockerPath,
          request.idLabels?.length,
        ]),
        read: scene.configurationReads.map(read => [
          read.target.workspaceFolder,
          read.target.configFile,
          read.target.dockerPath,
        ]),
        background: stage?.targetOf(upTarget).workspaceFolder,
        removed: linesOf(scene).includes('rm --force -- boot1'),
        shutdown: JSON.stringify(scene.shutdownSent).replace(
          /r-[0-9a-f]{64}/g,
          'VOLUME',
        ),
      },
      {
        trusted: true,
        calls: [
          'consent',
          'standIn',
          'typed 7b227265',
          'buildContext',
          'clearTyped',
          'hostBridge {"image": "alpine"} type=volume,source=VOLUME,target=/workspaces',
          'bootstrapBridge boot1 node /workspaces/r docker',
          'hostBridge {"image": "alpine"} type=volume,source=VOLUME,target=/workspaces',
          'standIn disposed',
        ],
        prepared: [
          [
            '/workspaces/r',
            '/workspaces/r/.devcontainer/devcontainer.json',
            'docker',
            4,
          ],
        ],
        read: [
          [
            '/tmp/stand-in',
            path.join('/tmp/stand-in', '.devcontainer', 'devcontainer.json'),
            'docker',
          ],
        ],
        background: '/tmp/stand-in',
        removed: true,
        shutdown: JSON.stringify([
          {
            type: 'register',
            connectionId: 'connection-1',
            identity: {volumeName: 'VOLUME', folder: 'r'},
            engine: {dockerPath: 'docker', environment: {}},
          },
          {
            type: 'container',
            connectionId: 'connection-1',
            containerId: 'c1c1c1c1c1c1c1c1',
            action: 'stop',
          },
        ]),
      },
    );
  });

  it('card #4183 (F-0704 6.1): a custom image gets the CLI placed over its bootstrap’s channel after the tool check and before the clone, builds no image, and up runs on the placed node', async () => {
    const scene = volumeScene();
    scene.bootstrapSettings = {
      ...scene.bootstrapSettings,
      image: 'example/custom:1',
    };
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    const lines = linesOf(scene);
    deepStrictEqual(
      {
        calls: scene.volumeCalls.filter(
          call => !call.startsWith('hostBridge') && !call.startsWith('standIn'),
        ),
        placedBeforeClone:
          lines.findIndex(line => line.includes(' clone ')) >
          lines.findIndex(line => line.includes('command -v')),
      },
      {
        calls: [
          'consent',
          'typed 7b227265',
          'bootstrapCli boot1 true',
          'clearTyped',
          'bootstrapBridge boot1 /root/.server/node /workspaces/r docker',
        ],
        placedBeforeClone: true,
      },
    );
  });

  it('card #4183 (F-0704 7.E3, BR-9a): a CLI that can’t be placed ends the attempt with its failure, removes the bootstrap, and clones and prepares nothing', async () => {
    const scene = volumeScene();
    scene.bootstrapSettings = {
      ...scene.bootstrapSettings,
      image: 'example/custom:1',
    };
    scene.bootstrapCli = {kind: 'failed', failure: containerSetupFailed()};
    const failed = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    const lines = linesOf(scene);
    deepStrictEqual(
      {
        failure: 'kind' in failed && failed.kind,
        removed: lines.includes('rm --force -- boot1'),
        cloned: lines.some(line => line.includes(' clone ')),
        prepared: scene.prepared.length,
      },
      {
        failure: 'containerSetupFailed',
        removed: true,
        cloned: false,
        prepared: 0,
      },
    );
  });

  it("F-0417 BR-5, F-0701 AC-14: the clone counts for the shutdown helper before its container is looked up, so an earlier window's check cannot stop the container it reuses", async () => {
    const scene = volumeScene();
    const ready = scene.outcome;
    let atPrepare: string[] = [];
    scene.outcome = () => {
      atPrepare = scene.shutdownSent.map(request => request.type);
      return Promise.resolve(typeof ready === 'function' ? ready() : ready);
    };
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    deepStrictEqual(
      [
        atPrepare,
        scene.shutdownSent.filter(request => request.type === 'register')
          .length,
      ],
      [['register'], 1],
    );
  });

  it('F-1002 6.4 step 5 (card containers-181): the clone’s relay host runs in the bootstrap as root with the ipc and ssh-agent kinds, whatever the helper location, and only the clone’s git calls carry its socket', async () => {
    const scene = volumeScene();
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {REMOTE_CONTAINERS_IPC: '/tmp/remote-oss-abc123/ipc.sock'},
        kinds: [],
        dispose: () => undefined,
      },
    };
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    const inBootstrap = scene.relayHostRequests.filter(
      request => request.containerId === 'boot1',
    );
    const [request] = inBootstrap;
    const carrying = linesOf(scene).filter(line =>
      line.includes('REMOTE_CONTAINERS_IPC='),
    );
    deepStrictEqual(
      [
        inBootstrap.length,
        request?.containerId,
        request?.remoteUser,
        request?.kinds.map(kind => kind.kind),
        carrying.map(line => line.includes(' git ')),
        carrying.some(line => line.includes(' clone ')),
      ],
      [1, 'boot1', 'root', ['ipc', 'ssh-agent'], [true, true], true],
    );
  });

  it('F-0417 BR-5: the clone looks its container up only once the helper has answered its register, which comes after a stop already running', async () => {
    deepStrictEqual(
      await preparedAroundRegister(volumeScene(), VOLUME_PAYLOAD),
      [0, 1],
    );
  });

  it('F-0417 BR-5: an answer to the register that came after a stop held it is logged with its wait', async () => {
    const scene = volumeScene();
    await preparedAroundRegister(scene, VOLUME_PAYLOAD, () => {
      scene.clockNow += 9300;
    });
    deepStrictEqual(
      scene.sink.lines.some(line =>
        line.message.includes(
          'the shutdown helper answered the register after 9.3 s',
        ),
      ),
      true,
    );
  });

  it('F-0417 BR-5: a helper that never answers the register holds the clone for the bound only, and the log says so', async () => {
    const scene = volumeScene();
    scene.registerAnswer = () => new Promise<void>(() => undefined);
    const connecting = scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise(setImmediate);
    }
    const waited = scene.timerDelays.includes(REGISTER_WAIT_MILLISECONDS);
    for (const timer of scene.timers.splice(0)) {
      timer();
    }
    await connecting;
    deepStrictEqual(
      [
        waited,
        scene.prepared.length,
        scene.sink.lines.some(line =>
          line.message.includes('did not answer the register in time'),
        ),
      ],
      [true, 1, true],
    );
  });

  it('F-0303 AC-14: a recovery window runs up on the host from the synthetic file, with no bootstrap and no clone, and follows core’s trust', async () => {
    const recovery = volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://github.com/o/r',
      volumeName: 'r-volume',
      folder: 'r',
      inspectVolume: true,
      recovery: true,
    });
    const scene = volumeScene(argv => {
      if (argv[0] === 'build') {
        return exited(0);
      }
      return argv[0] === 'volume' ? exited(0) : undefined;
    });
    scene.recoveryPicks.push('r-volume');
    const connected = await scene.connector.connect(inputOf(recovery));
    await new Promise(setImmediate);
    deepStrictEqual(
      {
        trusted: 'trusted' in connected && connected.trusted,
        prepared: scene.prepared.map(request => [
          request.folder,
          request.configFile,
          request.idLabels,
        ]),
        read: scene.configurationReads.map(read => [
          read.target.workspaceFolder,
          read.target.configFile,
        ]),
        bridges: scene.volumeCalls.filter(call =>
          call.startsWith('bootstrapBridge'),
        ),
        removed: linesOf(scene).some(line => line.startsWith('rm ')),
      },
      {
        trusted: false,
        prepared: [
          [
            '/tmp/stand-in',
            '/tmp/recovery/r-volume/.devcontainer.json',
            [
              'vsch.local.volume=r-volume',
              'devcontainer.config_file=/tmp/recovery/r-volume/.devcontainer.json',
            ],
          ],
        ],
        read: [['/tmp/stand-in', '/tmp/recovery/r-volume/.devcontainer.json']],
        bridges: [],
        removed: false,
      },
    );
  });

  it('F-0410 AC-31 (card #4403): a recovery window tells the shutdown helper about its connection before its volume, its image or its container is asked of the engine, so a reload that finds the container running holds it before the old connection’s check', async () => {
    const {recovery, scene} = pickedRecoveryScene();
    await scene.connector.connect(inputOf(recovery));
    const registerAt = scene.shutdownSent.findIndex(
      request => request.type === 'register',
    );
    const before = scene.engineCalls
      .slice(0, scene.engineCallsAtShutdown[registerAt])
      .map(call => String(call.argv[0]));
    deepStrictEqual(
      [registerAt >= 0, before.includes('volume'), before.includes('build')],
      [true, false, false],
    );
  });

  it('F-0410 6.1 step 5, AC-30 (card #6075): a recovery window names the recovery container by its own volume and file, and a clone window on the same volume names its dev container, two identities the shutdown helper keeps apart', async () => {
    const {recovery, scene} = pickedRecoveryScene();
    await scene.connector.connect(inputOf(recovery));
    const clone = volumeScene();
    await clone.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    clone.backgroundStages[0]?.ended();
    const identities = [scene, clone].map(each =>
      each.shutdownSent.find(request => request.type === 'register'),
    );
    const [recoveryIdentity, cloneIdentity] = identities.map(request =>
      request !== undefined && 'identity' in request
        ? request.identity
        : undefined,
    );
    deepStrictEqual(
      {
        recovery: recoveryIdentity,
        cloneHasFolder:
          cloneIdentity !== undefined && 'folder' in cloneIdentity,
        same:
          recoveryIdentity !== undefined &&
          cloneIdentity !== undefined &&
          sameIdentity(recoveryIdentity, cloneIdentity),
      },
      {
        recovery: {
          volumeName: 'r-volume',
          configFile: '/tmp/recovery/r-volume/.devcontainer.json',
        },
        cloneHasFolder: true,
        same: false,
      },
    );
  });

  it('F-0410 AC-14 (ruling-2162-recovery-gate): a recovery payload for a volume the user never asked to recover is refused, with no up, no container and no engine call', async () => {
    const crafted = volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://github.com/o/r',
      volumeName: 'someone-elses-volume',
      folder: 'r',
      inspectVolume: true,
      recovery: true,
    });
    const scene = volumeScene();
    const result = await scene.connector.connect(inputOf(crafted));
    deepStrictEqual(
      {
        connected: 'connectionToken' in result,
        prepared: scene.prepared.length,
        writes: scene.volumeCalls.filter(call =>
          call.startsWith('writeRecoveryFile'),
        ),
        volumeOrImageCalls: linesOf(scene).filter(line =>
          /^(volume|build|pull|run|create)/.test(line),
        ),
      },
      {connected: false, prepared: 0, writes: [], volumeOrImageCalls: []},
    );
  });

  it('F-0410 AC-16b (ruling-2162-recovery-gate): a picked recovery reconnects on a reload, and its payload is the same', async () => {
    const {recovery, scene} = pickedRecoveryScene();
    const first = await scene.connector.connect(inputOf(recovery));
    const second = await scene.connector.connect(inputOf(recovery));
    deepStrictEqual(
      [first, second].map(result => 'connectionToken' in result),
      [true, true],
    );
  });

  it('F-0106 BR-13: a clone opens trusted, and a payload that explores a volume isn’t connected by a clone’s resolve at all', async () => {
    const inspected = volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://github.com/o/r',
      volumeName: '__UNIQUE__',
      folder: 'r',
      cloneInfo: {urlToClone: 'https://github.com/o/r'},
      inspectVolume: true,
    });
    const results = [
      await volumeScene().connector.connect(inputOf(VOLUME_PAYLOAD)),
      await volumeScene().connector.connect(inputOf(inspected)),
    ];
    deepStrictEqual(
      results.map(result =>
        'connectionToken' in result ? result.trusted : result.kind,
      ),
      [true, 'containerSetupFailed'],
    );
  });

  it('F-0705 5.0, BR-5, BR-7 (card containers-155): an explored volume runs the host CLI over the shared definition with the volume in the variable of the run, asks no consent and makes no bootstrap or stand-in, connects untrusted, and registers its volume and the definition with the shutdown helper', async () => {
    const scene = volumeScene();
    const connected = await scene.connector.connect(
      inputOf(
        volumePayloadOf({
          kind: 'volume',
          repositoryPath: '',
          volumeName: 'data',
          folder: 'volume',
          inspectVolume: true,
        }),
      ),
    );
    const definition = '/t/inspect-volume/1/.devcontainer/devcontainer.json';
    deepStrictEqual(
      {
        trusted: 'trusted' in connected && connected.trusted,
        calls: scene.volumeCalls,
        prepared: scene.prepared.map(request => [
          request.folder,
          request.configFile,
          request.idLabels,
          request.workspaceMount,
        ]),
        variable: scene.cliEnvironments.at(-1)?.REMOTE_OSS_INSPECT_VOLUME,
        shutdown: scene.shutdownSent.map(each =>
          'identity' in each ? each.identity : each.type,
        ),
        label: scene.connector.heldIdentity()?.explored,
        asked: linesOf(scene).filter(line => line.startsWith('volume inspect')),
      },
      {
        trusted: false,
        calls: ['exploreDefinition'],
        prepared: [
          [
            '/t/inspect-volume/1',
            definition,
            [
              'vsch.local.volume=data',
              `devcontainer.config_file=${definition}`,
            ],
            'source=${localEnv:REMOTE_OSS_INSPECT_VOLUME},target=/volume,type=volume',
          ],
        ],
        variable: 'data',
        shutdown: [{volumeName: 'data', configFile: definition}, 'container'],
        label: true,
        asked: ['volume inspect --format {{.Name}} -- data'],
      },
    );
  });

  it('F-0705 BR-6, AC-15 (card #4200): with the bootstrap setting unset an explored volume makes no image ready and opens the default definition with no image in the variables of the run', async () => {
    const scene = volumeScene();
    await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    deepStrictEqual(
      {
        calls: scene.volumeCalls,
        images: linesOf(scene).filter(
          line => line.startsWith('build') || line.startsWith('pull'),
        ),
        variable: scene.cliEnvironments.at(-1)?.REMOTE_OSS_INSPECT_IMAGE,
      },
      {calls: ['exploreDefinition'], images: [], variable: undefined},
    );
  });

  it('F-0705 BR-6, AC-15 (card #4200): with a configured bootstrap image an explored volume pulls it when the pull setting asks, then opens the custom definition with the image in the variables of the run', async () => {
    const scene = volumeScene();
    scene.bootstrapSettings = {
      image: 'alpine:3.20',
      pull: true,
      socketPath: '/var/run/docker.sock',
    };
    await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    deepStrictEqual(
      {
        calls: scene.volumeCalls,
        pulls: linesOf(scene).filter(line => line.startsWith('pull')),
        variable: scene.cliEnvironments.at(-1)?.REMOTE_OSS_INSPECT_IMAGE,
        prepared: scene.prepared.length,
      },
      {
        calls: ['exploreDefinition alpine:3.20'],
        pulls: ['pull -- alpine:3.20'],
        variable: 'alpine:3.20',
        prepared: 1,
      },
    );
  });

  it('F-0705 7.E, AC-15 (card #4200): a configured bootstrap image whose pull fails ends an explored volume with S034 before the definition or any container, and the log says why', async () => {
    const scene = volumeScene(
      plainPass(argv => (argv[0] === 'pull' ? exited(1) : undefined)),
    );
    scene.bootstrapSettings = {
      image: '127.0.0.1:9/absent:1',
      pull: true,
      socketPath: '/var/run/docker.sock',
    };
    const failed = await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    deepStrictEqual(
      {
        reason: 'reason' in failed ? failed.reason : undefined,
        calls: scene.volumeCalls,
        prepared: scene.prepared.length,
        logged: scene.sink.lines.some(line =>
          line.message.startsWith('the explore image is not ready: '),
        ),
      },
      {reason: {id: 'S034'}, calls: [], prepared: 0, logged: true},
    );
  });

  it('F-0705 5.0 (card containers-155): an explored volume that exists is said to exist, and one that does not is said to be created by the mount', async () => {
    const present = volumeScene(
      plainPass(argv =>
        argv.join(' ').startsWith('volume inspect') ? exited(0) : undefined,
      ),
    );
    const absent = volumeScene();
    for (const scene of [present, absent]) {
      await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    }
    deepStrictEqual(
      [present, absent].map(scene =>
        scene.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the volume data')),
      ),
      [
        ['the volume data exists'],
        ['the volume data does not exist yet, so the mount creates it'],
      ],
    );
  });

  it('F-0504 AC-10, AC-11 (card #5810): a clone tells the connector whether its connect created the volume, and a connect that begins again forgets it', async () => {
    const fresh = volumeScene();
    const present = volumeScene(
      plainPass(argv =>
        argv.join(' ').startsWith('volume inspect') ? exited(0) : undefined,
      ),
    );
    const before = fresh.connector.volumeFacts();
    await fresh.connector.connect(inputOf(VOLUME_PAYLOAD));
    await present.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [before, fresh.connector.volumeFacts(), present.connector.volumeFacts()],
      [
        undefined,
        {kind: 'clone', created: true},
        {kind: 'clone', created: false},
      ],
    );
  });

  it('F-0504 AC-12, AC-13 (card #5810): an explored volume is told empty by a listing of nothing, not empty by one that names anything, and unread by a listing that fails', async () => {
    function listing(answer: EngineRunOutcome): Scene {
      return volumeScene(
        plainPass(argv =>
          argv.join(' ').endsWith('ls -A /volume') ? answer : undefined,
        ),
      );
    }
    const scenes = [
      listing(exited(0, '')),
      listing(exited(0, 'README.md\n')),
      listing(exited(127)),
    ];
    for (const scene of scenes) {
      await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    }
    deepStrictEqual(
      scenes.map(scene => scene.connector.volumeFacts()),
      [
        {kind: 'explore', empty: true},
        {kind: 'explore', empty: false},
        {kind: 'explore', empty: undefined},
      ],
    );
  });

  it('F-0502 (card containers-155): the rebuild an explored volume’s window asked for goes to its preparation, and the same holds for a clone’s', async () => {
    const explored = volumeScene();
    const cloned = volumeScene();
    await leaveRebuildIntent(explored, EXPLORED_PAYLOAD);
    await leaveRebuildIntent(cloned, VOLUME_PAYLOAD);
    await explored.connector.connect(inputOf(EXPLORED_PAYLOAD));
    await cloned.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [explored, cloned].map(scene =>
        scene.prepared.map(request => request.rebuild?.buildNoCache),
      ),
      [[true], [true]],
    );
  });

  it('F-0705 5.0 (card containers-155): an explored volume whose container is not ready fails as a folder’s does', async () => {
    const scene = volumeScene();
    scene.outcome = {
      kind: 'setupFailed',
      message: 'm',
      description: 'd',
      containerId: undefined,
    };
    const failed = await scene.connector.connect(inputOf(EXPLORED_PAYLOAD));
    deepStrictEqual('reason' in failed ? failed.reason : undefined, {
      id: 'S034',
    });
  });

  it('F-0705 AC-8b (card containers-155): an explored volume asks for the vscode volume whatever dev.containers.cacheVolume says', async () => {
    const scene = volumeScene();
    scene.cacheVolumeInspect = {globalValue: false};
    await scene.connector.connect(
      inputOf(
        volumePayloadOf({
          kind: 'volume',
          repositoryPath: '',
          volumeName: 'vscode',
          folder: 'volume',
          inspectVolume: true,
        }),
      ),
    );
    deepStrictEqual(
      scene.prepared.map(request => request.cacheVolume),
      [true],
    );
  });

  it('F-0705 BR-2 (card containers-155): an explored volume with a name Docker refuses is refused before the definition is touched', async () => {
    const scene = volumeScene();
    const refused = await scene.connector.connect(
      inputOf(
        volumePayloadOf({
          kind: 'volume',
          repositoryPath: '',
          volumeName: 'a,b',
          folder: 'volume',
          inspectVolume: true,
        }),
      ),
    );
    deepStrictEqual(
      ['kind' in refused && refused.kind, scene.volumeCalls, scene.prepared],
      ['containerSetupFailed', [], []],
    );
  });

  it('F-0106 BR-13 (reading-1973-resolve-consent): a refused confirmation ends the resolve silently, as a window that is leaving, before any engine call; a crafted Inspect Volume payload isn’t asked, and never creates a volume, clones or starts anything', async () => {
    const refused = volumeScene();
    refused.consentGiven = false;
    const failed = await refused.connector.connect(inputOf(VOLUME_PAYLOAD));
    const inspected = volumeScene();
    inspected.consentGiven = false;
    await inspected.connector.connect(
      inputOf(
        volumePayloadOf({
          kind: 'volume',
          repositoryPath: 'https://github.com/o/r',
          volumeName: '__UNIQUE__',
          folder: 'r',
          cloneInfo: {urlToClone: 'https://github.com/o/r'},
          inspectVolume: true,
        }),
      ),
    );
    deepStrictEqual(
      [
        'kind' in failed && failed.kind,
        'silent' in failed && failed.silent,
        'userAlreadyNotified' in failed && failed.userAlreadyNotified,
        'leaving' in failed && failed.leaving,
        refused.engineCalls.length,
        refused.volumeCalls,
        inspected.volumeCalls.includes('consent'),
        linesOf(inspected).filter(
          line =>
            line.startsWith('volume create') ||
            line.includes(' clone ') ||
            line.startsWith('run '),
        ),
      ],
      ['cloneConsentRefused', true, true, true, 0, ['consent'], false, []],
    );
  });

  const TEMPLATE_PAYLOAD = volumePayloadOf({
    kind: 'volume',
    repositoryPath: '',
    volumeName: 'alpine',
    folder: 'alpine',
    inspectVolume: false,
  });

  it('F-0806 BR-10 (card #1979): a volume the command recorded as its own holds an applied template, so its resolve asks for no trust confirmation', async () => {
    const scene = volumeScene();
    scene.consentGiven = false;
    scene.templateRecorded = true;
    await scene.connector.connect(inputOf(TEMPLATE_PAYLOAD));
    deepStrictEqual(
      [
        scene.volumeCalls.includes('consent'),
        scene.volumeCalls.includes('template'),
      ],
      [false, true],
    );
  });

  it('F-0806 BR-10, F-0106 BR-13 (card #1979): a payload of the template’s shape with no record of the command is asked like any other volume, and refused it ends before any engine call', async () => {
    const scene = volumeScene();
    scene.consentGiven = false;
    const failed = await scene.connector.connect(inputOf(TEMPLATE_PAYLOAD));
    deepStrictEqual(
      [
        'kind' in failed && failed.kind,
        scene.engineCalls.length,
        scene.volumeCalls,
      ],
      ['cloneConsentRefused', 0, ['template', 'consent']],
    );
  });

  it('F-0701 6.1: a clone with no configuration asks for one through the bootstrap, then goes on', async () => {
    let lookups = 0;
    const scene = volumeScene(
      plainPass(argv => {
        if (!argv.includes('test')) {
          return undefined;
        }
        lookups += 1;
        return exited(lookups <= 2 ? 1 : 0);
      }),
    );
    const connected = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [
        scene.volumeCalls.filter(call => call.startsWith('addConfiguration')),
        'connectionToken' in connected,
      ],
      [['addConfiguration boot1 /workspaces/r'], true],
    );
  });

  it('F-0102 AC-12: a clone whose payload carries a file of the host runs up on the host from that file as given, with the bootstrap removed and no picker', async () => {
    const file = '/roots/github.com/o/r/.devcontainer/devcontainer.json';
    const {scene, connected} = await connectedExternal(
      file,
      '{"image": "external"}',
    );
    deepStrictEqual(
      {
        connected,
        prepared: scene.prepared.map(request => [
          request.folder,
          request.configFile,
        ]),
        read: scene.configurationReads.map(read => [
          read.target.workspaceFolder,
          read.target.configFile,
        ]),
        added: scene.volumeCalls.filter(call =>
          call.startsWith('addConfiguration'),
        ),
        bridges: scene.volumeCalls.filter(call =>
          call.startsWith('bootstrapBridge'),
        ),
        removed: linesOf(scene).some(line => line.startsWith('rm ')),
      },
      {
        connected: true,
        prepared: [['/tmp/stand-in', file]],
        read: [['/tmp/stand-in', file]],
        added: [],
        bridges: [],
        removed: true,
      },
    );
  });

  it('F-0413 6.4a (c6013-connector): a clone whose external configuration names no Compose file runs up in the bootstrap from the copy with the clone’s folder as the workspace, keeps the bootstrap until connected, and reads the host’s file with the stand-in for the runs after', async () => {
    const file = '/roots/github.com/o/r/.devcontainer/devcontainer.json';
    const {scene, connected} = await connectedExternal(
      file,
      '{"dockerComposeFile": [], "service": "app"}',
    );
    deepStrictEqual(
      {
        connected,
        copied: scene.volumeCalls.filter(call =>
          call.startsWith('copyConfiguration'),
        ),
        prepared: scene.prepared.map(request => [
          request.folder,
          request.configFile,
        ]),
        read: scene.configurationReads.map(read => [
          read.target.workspaceFolder,
          read.target.configFile,
        ]),
        bridges: scene.volumeCalls.filter(call =>
          call.startsWith('bootstrapBridge'),
        ).length,
      },
      {
        connected: true,
        copied: [`copyConfiguration boot1 ${file}`],
        prepared: [
          [
            '/workspaces/r',
            '/tmp/external-configuration/.devcontainer/devcontainer.json',
          ],
        ],
        read: [['/tmp/stand-in', file]],
        bridges: 1,
      },
    );
  });

  it('F-0102 AC-12: a clone whose payload names a file of the host that the settings do not give for its URL is not built from it: nothing is prepared on the host', async () => {
    const scene = volumeScene(
      plainPass(argv => (argv.includes('test') ? exited(1) : undefined)),
    );
    scene.derived['https://github.com/o/r'] = {
      file: '/roots/github.com/o/r/.devcontainer/devcontainer.json',
      text: '{"image": "external"}',
    };
    await scene.connector.connect(
      inputOf(
        volumePayloadOf({
          kind: 'volume',
          repositoryPath: 'https://github.com/o/r',
          volumeName: '__UNIQUE__',
          folder: 'r',
          cloneInfo: {urlToClone: 'https://github.com/o/r'},
          externalConfiguration: '/elsewhere/devcontainer.json',
          inspectVolume: false,
        }),
      ),
    );
    await new Promise(setImmediate);
    deepStrictEqual(
      scene.prepared.some(request => request.configFile.startsWith('/roots')),
      false,
    );
  });

  it('F-0704 7.E2: a resolve that fails ends with its failure and disposes of the stand-in, with no lifecycle made', async () => {
    const scene = volumeScene(
      plainPass(argv => (argv.at(-1) === 'git' ? exited(1) : undefined)),
    );
    const failed = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [
        'reason' in failed ? failed.reason : undefined,
        scene.volumeCalls.at(-1),
        scene.backgroundStages.length,
      ],
      [{id: 'S345'}, 'standIn disposed', 0],
    );
  });

  it('F-0417 BR-9 (#3779): a container that isn’t ready fails as a folder’s does, the bootstrap is removed, and the connection, which named no container, says it failed', async () => {
    const scene = volumeScene();
    scene.outcome = {
      kind: 'setupFailed',
      message: 'm',
      description: 'd',
      containerId: undefined,
    };
    const failed = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [
        'reason' in failed ? failed.reason : undefined,
        linesOf(scene).includes('rm --force -- boot1'),
        scene.volumeCalls.at(-1),
        scene.shutdownSent.map(request => request.type),
      ],
      [{id: 'S034'}, true, 'standIn disposed', ['register', 'failed']],
    );
  });

  it('a clone whose history wasn’t fetched connects, and says so once; the preparation’s steps are logged', async () => {
    const scene = volumeScene(
      plainPass(argv => (argv.includes('--tags') ? exited(128) : undefined)),
    );
    scene.steps = ['startingContainer', 'containerReady'];
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    const logged = scene.sink.lines.map(line => line.message);
    deepStrictEqual(
      [
        scene.volumeCalls.filter(call => call.startsWith('showShallow')),
        logged.includes('Starting container') &&
          logged.includes('containerReady'),
      ],
      [['showShallow https://github.com/o/r'], true],
    );
  });

  it('F-0201: a Docker program the setting can’t name, or a second check that fails, ends before the bootstrap', async () => {
    const unnamed = volumeScene(plainPass(), {dockerPath: './docker'});
    const unchecked = volumeScene();
    unchecked.version = {status: 1, stderr: 'permission denied'};
    const results = [
      await unnamed.connector.connect(inputOf(VOLUME_PAYLOAD)),
      await unchecked.connector.connect(inputOf(VOLUME_PAYLOAD)),
    ];
    deepStrictEqual(
      [
        results.map(result => ('kind' in result ? result.kind : 'connected')),
        unnamed.volumeCalls,
        unchecked.volumeCalls,
      ],
      [['engineCheckFailed', 'engineCheckFailed'], ['consent'], ['consent']],
    );
  });

  /** The answers that tell the ids of the user `node`: 1000 and 1001. */
  function idsOfNode(argv: readonly string[]): EngineRunOutcome | undefined {
    if (argv[1] === '-u' && argv.includes('id')) {
      return exited(0, argv.includes('-g') ? '1001\n' : '1000\n');
    }
    return undefined;
  }

  /** The calls the connect made as root in the dev container. */
  function asRootLines(scene: Scene): string[] {
    return linesOf(scene).filter(line => line.startsWith('exec -u root'));
  }

  it('F-0701 BR-19: a dev container made for the clone gives /workspaces and the clone to the remote user and its group, links not followed, before any lifecycle command runs', async () => {
    const scene = volumeScene(plainPass(idsOfNode));
    const result = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(
      [
        'connectionToken' in result,
        asRootLines(scene),
        linesOf(scene).findLastIndex(line => line.startsWith('exec -u root')) <
          (scene.callsBeforeBlocking[0] ?? 0),
        scene.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('now belongs')),
      ],
      [
        true,
        [
          'exec -u root c1c1c1c1c1c1c1c1 id -u -- node',
          'exec -u root c1c1c1c1c1c1c1c1 id -g -- node',
          'exec -u root c1c1c1c1c1c1c1c1 chown -h 1000:1001 -- /workspaces',
          'exec -u root c1c1c1c1c1c1c1c1 chown -hR 1000:1001 -- /workspaces/proj',
        ],
        true,
        ['/workspaces/proj now belongs to node (1000:1001)'],
      ],
    );
  });

  it('F-0701 BR-19: a container the connect found and started is left as it is, with no call as root', async () => {
    const scene = volumeScene(plainPass(idsOfNode));
    scene.outcome = {...READY, created: false};
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual(asRootLines(scene), []);
  });

  it('F-0701 BR-19: ids that can’t be read, or a chown that fails, are logged and the connect still goes on', async () => {
    const unread = volumeScene(
      plainPass(argv => (argv.includes('id') ? exited(1, '') : undefined)),
    );
    const refused = volumeScene(
      plainPass(argv =>
        argv.includes('chown')
          ? {kind: 'ran', status: 1, stdout: '', stderr: 'read-only'}
          : idsOfNode(argv),
      ),
    );
    const results = [
      await unread.connector.connect(inputOf(VOLUME_PAYLOAD)),
      await refused.connector.connect(inputOf(VOLUME_PAYLOAD)),
    ];
    // The scene's relay host has no credential socket, which is the relay's own line and not this row's.
    const warnings = [unread, refused].map(scene =>
      scene.sink.lines
        .filter(
          line =>
            line.level === 'warn' && !line.message.startsWith('the relay host'),
        )
        .map(line => line.message),
    );
    deepStrictEqual(
      [results.map(result => 'connectionToken' in result), warnings],
      [
        [true, true],
        [
          [
            'the owner of /workspaces/proj was not changed: the ids of node could not be read: docker exec exited with 1',
          ],
          ['the owner of /workspaces was not changed: read-only'],
        ],
      ],
    );
  });

  it('without the volume dependencies a volume payload is no authority the connector reads', async () => {
    const scene = sceneOf();
    const failed = await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    deepStrictEqual('kind' in failed && failed.kind, 'malformedAuthority');
  });

  it('coverage-4387: the prepared connect supplies a channelAs that runs a script as the owner it is given, over the prepared container', async () => {
    const scene = volumeScene();
    scene.outcome = {...READY, volumeMounted: true};
    await scene.connector.connect(inputOf(VOLUME_PAYLOAD));
    await new Promise(setImmediate);
    scene.backgroundStages[0]?.ended();
    const request = scene.serverRequests[0];
    const owner = request?.channelAs?.('1000:1000');
    const outcome = await owner?.runScript(
      {
        script: 'true\n',
        interpreter: 'posixShell',
        environment: {},
        input: {kind: 'text', text: ''},
        cancellation: new AbortController().signal,
      },
      () => undefined,
    );
    const spawned = scene.engineCalls.filter(call => call.argv[0] === 'exec');
    deepStrictEqual(
      [spawned.at(-1)?.argv.slice(0, 5), outcome],
      [
        ['exec', '-i', '--user', '1000:1000', 'c1c1c1c1c1c1c1c1'],
        {kind: 'exited', status: 0},
      ],
    );
  });
});
