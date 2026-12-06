import {deepStrictEqual} from 'node:assert';
import type {Connected, DecodedTarget, Failed} from 'lib-authority';
import type {ExecServer} from 'lib-server';
import type {SshHost} from '../../src/connect/ssh-connect.ts';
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
}

/** A scene whose SSH side makes a host of each exec server it is given, or fails with `failure`. */
function sshScene(failure?: string) {
  const seen: Seen = {servers: [], dockerPaths: []};
  const hostFolders: {exists: boolean} = {exists: true};
  const scene = sceneOf(
    {},
    {
      sshHosts: (engine, bridge) => ({
        hostOf: (server: ExecServer) => {
          seen.servers.push(server);
          if (failure !== undefined) {
            return Promise.resolve({kind: 'failed' as const, detail: failure});
          }
          const host: SshHost = {
            alias: 'devbox',
            engineFor: dockerPath => {
              seen.dockerPaths.push(dockerPath);
              return engine;
            },
            pathExists: () => Promise.resolve(hostFolders.exists),
            cliFor: () => bridge,
          };
          return Promise.resolve(host);
        },
        engineSettings: () => ({}),
      }),
    },
  );
  return {scene, seen, hostFolders};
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

  it('F-1302 R-89: a connect over the SSH host’s engine tells the local shutdown helper nothing, where the same connect on this machine registers its connection, container and project', async () => {
    const {scene, local} = await connectedOverSshAndLocally();
    deepStrictEqual(
      [
        scene.shutdownSent.map(request => request.type),
        local.shutdownSent.some(request => request.type === 'register'),
        scene.sink.lines.filter(line => line.message.includes('not stopped'))
          .length,
      ],
      [[], true, 1],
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

  it('F-1302: an outer hop that is no SSH host is still the remote-engine failure, with no host made', async () => {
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
    deepStrictEqual([failedKind(result), seen.servers], ['remoteEngine', []]);
  });
});
