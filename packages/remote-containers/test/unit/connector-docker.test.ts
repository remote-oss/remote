import {deepStrictEqual} from 'node:assert';
import {inputOf, PAYLOAD, type Scene, sceneOf} from './connector.fixture.ts';

const HELPER =
  '/usr/local/bin/docker-credential-dev-containers-3526aaa4-84e7-483c-9907-b150715f1e47';

/** A scene whose relay host started with the `ipc` variable, whose host Docker configuration has a `credsStore`. */
function dockerScene(): Scene {
  const scene = sceneOf();
  scene.relayHostStart = {
    kind: 'started',
    host: {
      variables: {REMOTE_CONTAINERS_IPC: '/tmp/i.sock'},
      dispose: () => undefined,
    },
  };
  scene.hostDockerConfiguration = '{"credsStore": "desktop"}';
  return scene;
}

async function connected(scene: Scene) {
  const result = await scene.connector.connect(inputOf(PAYLOAD));
  if (!('connectionToken' in result)) {
    throw new Error(`the connect failed: ${JSON.stringify(result)}`);
  }
  return result;
}

/** The lines the connector logged at `level`, as their messages. */
function loggedAt(scene: Scene, level: string): string[] {
  return scene.sink.lines
    .filter(line => line.level === level)
    .map(line => line.message);
}

describe('the Docker credential helper in the connect (F-1005, card #5712)', () => {
  it('F-1005 AC-1: with the setting on, a host credential source and a docker in the container, phase E makes the helper as root, then writes the remote user’s file, with the connection’s fresh value', async () => {
    const scene = dockerScene();
    await connected(scene);
    const [helper, file] = scene.dockerScripts;
    deepStrictEqual(
      [
        scene.dockerScripts.length,
        helper?.includes('--user root'),
        helper?.includes(`"REMOTE_OSS_HELPER":"${HELPER}"`),
        helper?.includes('docker-credential "$1"'),
        file?.includes('--user node'),
        file?.includes('"REMOTE_OSS_FILE":"/home/node/.docker/config.json"'),
        file?.includes(
          '{\n\t"credsStore": "dev-containers-3526aaa4-84e7-483c-9907-b150715f1e47"\n}\n\n',
        ),
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        loggedAt(scene, 'info').filter(
          message => message === 'the Docker credential helper is set',
        ).length,
      ],
      [2, true, true, true, true, true, true, ['ssh-agent', 'ipc'], 1],
    );
  });

  it('F-1005 AC-2: with the user’s setting false nothing is asked or written, and the ipc kind stays only for Git’s helper', async () => {
    const scene = dockerScene();
    scene.personalization.dockerCredentialHelper = false;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerChecks,
        scene.dockerScripts,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
      ],
      [0, [], ['ssh-agent', 'ipc']],
    );
  });

  it('F-1005 AC-42: with the container’s own machine file saying false nothing is asked or written', async () => {
    const scene = dockerScene();
    scene.machineSettingsFile =
      '{"dev.containers.dockerCredentialHelper": false}';
    await connected(scene);
    deepStrictEqual([scene.dockerChecks, scene.dockerScripts], [0, []]);
  });

  it('F-1005 AC-3, AC-28: a host configuration with no usable source asks nothing of the container and writes nothing, and with Git’s helper off the ipc kind is not set up', async () => {
    const results = [];
    for (const text of [undefined, '{}', '{"credsStore": ""}', 'not json']) {
      const scene = dockerScene();
      scene.hostDockerConfiguration = text;
      scene.personalization.gitCredentialHelperConfigLocation = 'none';
      await connected(scene);
      results.push([
        scene.dockerChecks,
        scene.dockerScripts.length,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
      ]);
    }
    deepStrictEqual(
      results,
      [0, 1, 2, 3].map(() => [0, 0, ['ssh-agent']]),
    );
  });

  it('F-1005 AC-4: a container with no docker on the remote user’s PATH gets nothing written, and the ipc kind is not set up when Git’s helper is off', async () => {
    const scene = dockerScene();
    scene.dockerStatus = 1;
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerChecks,
        scene.dockerScripts,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
      ],
      [1, [], ['ssh-agent']],
    );
  });

  it('F-1005 AC-6: a foreign credsStore in the container’s file writes nothing', async () => {
    const scene = dockerScene();
    scene.dockerConfigFile = '{"credsStore": "existing-fake"}';
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts,
        loggedAt(scene, 'info').includes('the Docker credential helper is set'),
      ],
      [[], false],
    );
  });

  it('F-1005 AC-1 with Git’s helper off: the ipc kind is set up for Docker alone, and no system Git step runs', async () => {
    const scene = dockerScene();
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    await connected(scene);
    deepStrictEqual(
      [
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        scene.dockerScripts.length,
        scene.helperScripts.some(script =>
          script.includes('git config --system'),
        ),
        scene.userIdReads,
      ],
      [['ssh-agent', 'ipc'], 2, false, 0],
    );
  });

  it('F-1005 7.E7: a helper that can’t be made is logged at warn, the file is not written and the connect completes', async () => {
    const scene = dockerScene();
    scene.dockerHelperStatus = 1;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts.length,
        loggedAt(scene, 'warn').includes(
          'the Docker credential helper was not made (exit 1)',
        ),
      ],
      [1, true],
    );
  });

  it('F-1005 7.E6: a file that can’t be written is logged at warn after the helper was made, and the connect completes', async () => {
    const scene = dockerScene();
    scene.dockerFileStatus = 1;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts.length,
        loggedAt(scene, 'warn').includes(
          'the Docker configuration was not written (exit 1)',
        ),
      ],
      [2, true],
    );
  });

  it('F-1005 7.E4: a configuration file that can’t be read is logged at warn and nothing is made', async () => {
    const scene = dockerScene();
    scene.dockerReadStatus = 3;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts,
        loggedAt(scene, 'warn').some(message =>
          message.startsWith('the Docker configuration was not read'),
        ),
      ],
      [[], true],
    );
  });

  it('F-1005 BR-15: the docker check and the writes come before the first lifecycle command, so a docker a hook installs is seen from the next connection on', async () => {
    const scene = dockerScene();
    await connected(scene);
    deepStrictEqual(scene.lifecycleRuns.slice(0, 3), [
      'server files',
      'relay host',
      'blocking {"REMOTE_CONTAINERS_IPC":"/tmp/i.sock"}',
    ]);
  });

  it('F-1005 AC-37: with no ipc socket, because the relay host did not start, nothing is written', async () => {
    const scene = sceneOf();
    scene.hostDockerConfiguration = '{"credsStore": "desktop"}';
    await connected(scene);
    deepStrictEqual(scene.dockerScripts, []);
  });

  it('F-1005 AC-4: a docker check that can’t be made is logged at warn and counts as no docker', async () => {
    const scene = dockerScene();
    scene.dockerStatus = undefined;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts,
        loggedAt(scene, 'warn').some(message =>
          message.startsWith('the docker program was not looked for: '),
        ),
      ],
      [[], true],
    );
  });

  it('F-1005 7.E7: a client that is not written is logged at warn, and nothing of the Docker step runs', async () => {
    const scene = dockerScene();
    scene.clientStatus = 1;
    await connected(scene);
    deepStrictEqual(
      [
        scene.dockerScripts,
        loggedAt(scene, 'warn').filter(message =>
          message.startsWith('the Docker credential helper was not written: '),
        ),
      ],
      [
        [],
        [
          'the Docker credential helper was not written: relay-ipc script not written (exit 1)',
        ],
      ],
    );
  });
});
