/**
 * @fileoverview The window's way to the shutdown helper of an SSH host (brief-remote-ssh-engines §3 item 6): the helper
 * runs on the host, on the `node` placed there, and the window's lease is a connection to its socket through the host's
 * exec server. The socket's folder is checked by one script of ours before the helper is bound and before every
 * connection to it; a refusal is no helper and no lease.
 */

import path from 'node:path';
import {
  type acquire as acquireHelper,
  type ClientEnvironment,
  nodeTimer,
} from 'lib-helper';
import type {Logger} from 'lib-log';
import type {ExecServer} from 'lib-server';
import {
  execServerEndpointPort,
  execServerRegistryFiles,
  execServerSpawner,
  textOf,
} from './host-helper-ports.ts';
import {
  SOCKET_FOLDER_SCRIPT,
  socketFolderArguments,
  socketFolderRefusalLine,
  socketFolderVerdictOf,
} from './host-socket-folder.ts';
import {SHUTDOWN_CLIENT_WAITS} from './helper-request.ts';
import {SHUTDOWN_END_POLICY} from './shutdown-handler.ts';
import type {LeaseAcquired} from './window-lease.ts';

/** The registry namespace and the key of the one helper of a host user. */
const HOST_NAMESPACE = 'remote-containers.shutdown';
const HOST_HELPER_KEY = 'host';

/** The name of the helper's log file in the checked folder. */
const HOST_LOG_NAME = 'remote-oss-shutdown-helper.log';

/** Where the helper's programs and its `node` are on the host. */
export interface HostHelperPlace {
  /** The `node` that runs them. */
  node: string;
  /** The helper's script. */
  script: string;
  /** The launcher that starts the helper outside the starter's tree. */
  launcher: string;
}

/** What the window's lease on a host's helper needs. */
export interface HostLeasePorts {
  server: Pick<ExecServer, 'env' | 'fs' | 'spawn'>;
  place: HostHelperPlace;
  /** lib-helper's acquire. */
  acquire: typeof acquireHelper;
  /** A fresh, unguessable nonce for each helper the window starts. */
  newNonce: () => string;
  logger: Logger;
}

/** The place of the helper's programs beside the preload of a placed CLI, which is in the version's folder. */
export function hostHelperPlaceOf(placed: {
  node: string;
  preload: string;
}): HostHelperPlace {
  const folder = path.posix.dirname(placed.preload);
  return {
    node: placed.node,
    script: path.posix.join(folder, 'shutdown-helper.js'),
    launcher: path.posix.join(folder, 'helper-launcher.js'),
  };
}

/** The lease on the host's helper, acquired once, and what its acquire gave. */
export function hostLeaseAcquirer(
  ports: HostLeasePorts,
): () => Promise<LeaseAcquired> {
  const {server, place, logger} = ports;

  /** The script's verdict on the folder and, once it is known, the socket in it. */
  async function checked(
    hostEnvironment: Record<string, string>,
    socketName: string,
  ): Promise<ReturnType<typeof socketFolderVerdictOf>> {
    const spawned = await server.spawn('sh', [
      '-c',
      SOCKET_FOLDER_SCRIPT,
      'remote-oss-shutdown',
      ...socketFolderArguments(hostEnvironment, socketName),
    ]);
    spawned.stdin.end();
    const [output] = await Promise.all([
      textOf(spawned.stdout),
      spawned.onExit,
    ]);
    return socketFolderVerdictOf(output);
  }

  return async () => {
    const host = await server.env();
    if (host.osPlatform === 'win32') {
      return {kind: 'failed', failure: 'a Windows host has no shutdown helper'};
    }
    const verdict = await checked(host.env, '');
    if (verdict.kind !== 'ready') {
      logger.info(socketFolderRefusalLine(verdict));
      return {kind: 'failed', failure: 'the socket folder was refused'};
    }
    const {folder} = verdict;
    const environment: ClientEnvironment = {
      files: execServerRegistryFiles(server),
      endpoints: execServerEndpointPort(server, async endpoint => {
        if (path.posix.dirname(endpoint) !== folder) {
          logger.info(
            `the shutdown helper's record names an endpoint outside ${folder}: no lease`,
          );
          throw new Error('the endpoint is outside the socket folder');
        }
        const again = await checked(host.env, path.posix.basename(endpoint));
        if (again.kind !== 'ready') {
          logger.info(socketFolderRefusalLine(again));
          throw new Error('the socket folder was refused');
        }
      }),
      spawn: execServerSpawner(server),
      timer: nodeTimer,
      clock: Date.now,
      newNonce: ports.newNonce,
      runtime: place.node,
      platform: host.osPlatform,
      endpointFolder: folder,
      processId: process.pid,
      parentEnvironment: host.env,
      ...SHUTDOWN_CLIENT_WAITS,
    };
    const outcome = await ports.acquire(environment, {
      folder,
      namespace: HOST_NAMESPACE,
      helperKey: HOST_HELPER_KEY,
      script: place.script,
      leaveStarterTree: true,
      launcherScript: place.launcher,
      policy: SHUTDOWN_END_POLICY,
      prepare: () =>
        Promise.resolve({
          kind: 'ready',
          options: {logFile: path.posix.join(folder, HOST_LOG_NAME)},
          payload: {},
        }),
      cancellation: new AbortController().signal,
    });
    return outcome.kind === 'acquired'
      ? outcome
      : {kind: 'failed', failure: outcome.failure};
  };
}
