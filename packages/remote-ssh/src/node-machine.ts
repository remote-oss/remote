/**
 * @fileoverview The machine a connect runs on, over Node: its processes, files, loopback ports, timers and the
 * download, and the folders and bundles the extension names. The editor side is not here; the extension passes the
 * folders it owns and the editor's `fetch`.
 */

import {randomBytes, randomInt} from 'node:crypto';
import {existsSync} from 'node:fs';
import {type AddressInfo, createServer} from 'node:net';
import path from 'node:path';
import {nodeLocalPort, nodePortProber} from 'lib-forwarding';
import {nodeClientEnvironment, nodeTimer, runtimeFolder} from 'lib-helper';
import type {ProductProfile} from 'lib-product';
import {
  downloadPortOf,
  type HttpGet,
  nodeClientFiles,
  nodeCredentialsPort,
  nodeLockFiles,
} from 'lib-server';
import {
  type ClientEnvironment,
  clientPlatformOf,
  nodeLocalFiles,
  nodeProcessSpawner,
} from 'lib-ssh';
import {
  HELD_SERVER_CHECK_MILLISECONDS,
  HELPER_CLIENT_WAITS,
} from './pipeline/bounds.ts';
import type {ConnectMachine} from './connect-ports.ts';
import {HeldClientLocks} from './pipeline/client-lock-step.ts';
import {nodePreconnectFiles} from './preconnect/node-files.ts';

/** What the extension knows of its own place: its folder, its storage, the editor's runtime and product. */
export interface MachinePlaces {
  /** The extension's own folder, which holds the bundled programs under `dist`. */
  extensionFolder: string;
  /** The extension's global storage folder of this profile. */
  storageFolder: string;
  /** The editor's executable, which runs the bundled programs as Node. */
  runtime: string;
  profile: ProductProfile;
  /** The editor's `fetch`, which follows its proxy settings. */
  httpGet: HttpGet;
}

/** What the machine reads of Node itself. */
export interface MachineFacts {
  /** `process.platform`. */
  platform: string;
  /** `process.env`. */
  environment: Readonly<Record<string, string | undefined>>;
  homeFolder: string;
  temporaryFolder: string;
  /** `process.cwd()`. */
  workingDirectory: string;
}

/** The places the client search reads from the environment. */
export function clientSearchOf(
  environment: Readonly<Record<string, string | undefined>>,
): ClientEnvironment {
  return {
    searchPath: environment.PATH ?? environment.Path ?? '',
    programFilesFolder: environment.ProgramFiles ?? '',
    systemRootFolder: environment.SystemRoot ?? environment.SYSTEMROOT ?? '',
  };
}

/** A free loopback port, bound and released at once: the helper's SOCKS port, which the helper binds itself. */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      // A TCP listener's address is always an address object, never a pipe name.
      const {port} = server.address() as AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

/** A token no other window or transfer shares: the process and a random part. */
export function newTemporaryToken(): string {
  return `${String(process.pid)}-${randomBytes(6).toString('hex')}`;
}

/** A cryptographic random integer in 1..999999999, which names an agent link. */
export function drawLinkNumber(): number {
  return randomInt(1, 1_000_000_000);
}

/**
 * The status the server on this machine's `address` answers a plain request carrying `connectionToken` with, over the
 * editor's own `httpGet`; none when nothing answers within `boundMilliseconds`, or the connect is cancelled.
 */
export function serverStatusOver(
  httpGet: HttpGet,
  boundMilliseconds = HELD_SERVER_CHECK_MILLISECONDS,
): ConnectMachine['serverStatus'] {
  return async (address, connectionToken, cancellation) => {
    try {
      const reply = await httpGet(
        `http://${address.host}:${String(address.port)}/?tkn=${encodeURIComponent(connectionToken)}`,
        {
          redirect: 'manual',
          signal: AbortSignal.any([
            cancellation,
            AbortSignal.timeout(boundMilliseconds),
          ]),
        },
      );
      return reply.status;
    } catch {
      return undefined;
    }
  };
}

/** The machine over Node, from the extension's `places` and Node's `facts`. */
export function nodeMachineOf(
  places: MachinePlaces,
  facts: MachineFacts,
): ConnectMachine {
  const bundles = path.join(places.extensionFolder, 'dist');
  return {
    profile: places.profile,
    platform: clientPlatformOf(facts.platform),
    homeFolder: facts.homeFolder,
    workingDirectory: facts.workingDirectory,
    preconnectFiles: nodePreconnectFiles,
    processEnvironment: facts.environment,
    clientSearch: clientSearchOf(facts.environment),
    fileExists: existsSync,
    spawner: nodeProcessSpawner,
    helpers: nodeClientEnvironment(
      places.runtime,
      HELPER_CLIENT_WAITS,
      facts.platform,
    ),
    freeSocksPort: freeLoopbackPort,
    bundles: {
      helperScript: path.join(bundles, 'connection-helper.js'),
      askpassProgram: path.join(bundles, 'askpass.js'),
      runtime: places.runtime,
    },
    folders: {
      registry: path.join(places.storageFolder, 'registry'),
      runtime: runtimeFolder(
        facts.platform,
        facts.environment,
        facts.temporaryFolder,
      ),
      clientTemporary: facts.temporaryFolder,
    },
    files: nodeLocalFiles,
    clientFiles: nodeClientFiles,
    download: downloadPortOf(places.httpGet),
    credentials: nodeCredentialsPort({
      environment: facts.environment,
      platform: facts.platform,
      homeFolder: facts.homeFolder,
    }),
    scheduler: {setTimer: nodeTimer},
    clock: {
      now: Date.now,
      wait: milliseconds =>
        new Promise(resolve => {
          setTimeout(resolve, milliseconds);
        }),
    },
    lockFiles: nodeLockFiles,
    clientLocks: new HeldClientLocks((path, modified) => {
      nodeLockFiles.removeNow(path, modified);
    }),
    local: nodeLocalPort(),
    prober: nodePortProber(),
    newTemporaryToken,
    drawLinkNumber,
    serverStatus: serverStatusOver(places.httpGet),
  };
}
