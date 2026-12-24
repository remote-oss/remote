import type {DecodedTarget} from 'lib-authority';
import type {ExecServer} from 'lib-server';
import type {SshHost} from '../../src/connect/ssh-connect.ts';
import type {ShutdownRequest} from '../../src/shutdown/protocol.ts';
import type {NodeCliPorts} from '../../src/cli/node-cli-ports.ts';
import type {GpgAgentLaunch, HostGnupg} from '../../src/relays/host-gpg.ts';
import type {SshGnupg} from '../../src/relays/ssh-gnupg.ts';
import {inputOf, PAYLOAD, sceneOf} from './connector.fixture.ts';

/** The GnuPG of an SSH host of rows that never read it. */
export function unusedSshGnupg(): SshGnupg {
  function unused(): never {
    throw new Error('these rows do not read the SSH host’s GnuPG');
  }
  return {
    keyring: unused,
    socket: unused,
    connect: unused,
    launch: unused,
    exportKeys: unused,
  };
}

/** The Remote - SSH window the rows nest in. */
export const OUTER: DecodedTarget = {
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
export const HOST_PORTS: NodeCliPorts = {
  spawn: () => Promise.resolve({kind: 'failed', message: 'the host'}),
  killGroup: () => undefined,
};

/** A scene whose SSH side makes a host of each exec server it is given, or fails with `failure`; with volumes, a clone can connect. */
export function sshScene(failure?: string, volumes = false, attached = false) {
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
  const gnupgHost: {
    keyring: HostGnupg;
    launch: GpgAgentLaunch;
    keys: string | undefined;
    asked: string[];
  } = {
    keyring: {
      keyboxd: false,
      files: [{name: 'pubring.gpg', bytes: Buffer.from('ssh host keys')}],
    },
    launch: {kind: 'launched'},
    keys: '-----BEGIN PGP PUBLIC KEY BLOCK-----\nSSH HOST KEYS\n',
    asked: [],
  };
  const gnupg: SshGnupg = {
    keyring: () => {
      gnupgHost.asked.push('keyring');
      return Promise.resolve(gnupgHost.keyring);
    },
    socket: name => {
      gnupgHost.asked.push(name);
      return Promise.resolve(undefined);
    },
    connect: () => Promise.reject(new Error('no host agent in a row')),
    launch: component => {
      gnupgHost.asked.push(`launch ${component}`);
      return Promise.resolve(gnupgHost.launch);
    },
    exportKeys: () => {
      gnupgHost.asked.push('exportKeys');
      return Promise.resolve(gnupgHost.keys);
    },
  };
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
            gnupg,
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
  return {scene, seen, hostFolders, routeCalls, standIns, gnupg, gnupgHost};
}

/** A connect of the folder's payload nested in `outer`, handed `execServer`. */
export function nestedInput(execServer: object | undefined, outer = OUTER) {
  return {
    ...inputOf(PAYLOAD),
    target: {payload: PAYLOAD, outer},
    ...(execServer === undefined ? {} : {execServer}),
  };
}
