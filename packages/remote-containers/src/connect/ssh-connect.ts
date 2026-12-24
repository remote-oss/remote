/**
 * @fileoverview The SSH side of the connector: a window reached through Remote - SSH runs the engine and the dev
 * container CLI on the SSH host, over the exec server the editor hands each resolve. Nothing here keeps an exec
 * server: a host is built from the one it is given, for that resolve alone.
 */

import {
  POSIX_DELIMITER,
  WINDOWS_DELIMITER,
} from '../compose/compose-file-list.ts';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import type {DecodedTarget} from 'lib-authority';
import type {PlatformHint} from 'lib-host';
import type {Logger} from 'lib-log';
import {type ExecServer, execServerChannel, hostAlias} from 'lib-server';
import type {CliBridge} from '../cli/cli-bridge.ts';
import {cliBridgeOf} from '../cli/cli-bridge.ts';
import type {CliHost} from '../cli/cli-host.ts';
import {
  execServerCliHost,
  execServerCliPorts,
} from '../cli/exec-server-cli-host.ts';
import {hostOverrideStoreOf} from '../cli/host-override-store.ts';
import {
  installRootOf,
  type PlaceRequest,
  type PlaceResult,
} from '../cli/placed-cli.ts';
import type {PlacedCli} from '../cli/cli-paths.ts';
import type {NodeCliPorts} from '../cli/node-cli-ports.ts';
import {CONTEXT_NAMES} from '../cli/cli-paths.ts';
import type {BuildContext} from '../volumes/bootstrap-start.ts';
import type {ContextSources} from '../volumes/build-context.ts';
import {hostFolderMade, hostStorageFolder} from './host-folder.ts';
import {readDockerFile} from '../personalization/docker-credentials.ts';
import {hostHelperPlaceOf, hostLeaseAcquirer} from '../shutdown/host-lease.ts';
import {
  createWindowLease,
  type ShutdownMessenger,
} from '../shutdown/window-lease.ts';
import type {acquire} from 'lib-helper';
import type {ExploreDefinitionPorts} from '../volumes/explore-definition.ts';
import {definedEntries, type EngineHost} from '../engine/engine-host.ts';
import {execServerEngineHost} from '../engine/exec-server-engine-host.ts';
import {hostFileBytes} from '../exec/host-file-bytes.ts';
import {type SshGnupg, sshGnupgOf} from '../relays/ssh-gnupg.ts';

/** A signal that never aborts, for the override files' calls, which are short and end with the run. */
const NEVER = new AbortController().signal;

/** What the SSH side of the connector is made from. */
export interface SshConnectPorts {
  /** Places the CLI over the request's channel, beside the `node` of the editor's server on the host (`placeCli`). */
  place(request: PlaceRequest): Promise<PlaceResult>;
  /** The CLI the extension carries, with the hashes it was packaged with; none when they can't be read. */
  clientCli(): Promise<PlaceRequest['client'] | undefined>;
  /** The extension's version, which names the CLI's folder on the host. */
  version: string;
  newToken: () => string;
  /** The value of `remote.SSH.serverInstallPath`, as the user set it. */
  installSetting(): unknown;
  /** The window's lease on each SSH host's shutdown helper, kept for as long as the host's exec server is. */
  leases: WeakMap<object, ShutdownMessenger>;
  /** lib-helper's acquire, which the lease on a host's helper is made with. */
  acquireHelper: typeof acquire;
  /** A fresh, unguessable nonce for each helper the window starts. */
  newNonce: () => string;
  logger: Logger;
}

/** The engine and the CLI of one resolve on the SSH host. */
export interface SshHost {
  /** The host as the settings and the window's title name it. */
  alias: string;
  /** The `docker` named `dockerPath` on the host. */
  engineFor(dockerPath: string): EngineHost;
  /** Whether a file or a folder exists on the host. */
  pathExists(place: string): Promise<boolean>;
  /** The text of `.docker/config.json` in the home of the host's user, none when there is no such file. */
  dockerConfiguration(cancellation: AbortSignal): Promise<string | undefined>;
  /** The system calls of a program started on the host, for the CLI that runs in a container of the host's engine. */
  cliPorts: NodeCliPorts;
  /** The CLI bridge on the host, for the environment its processes get. */
  cliFor(environment: Readonly<Record<string, string | undefined>>): CliBridge;
  /** The CLI bridge on the host for a clone in a volume: its configuration is `volume`'s text, rewritten as `volume` says. */
  volumeBridgeFor(
    environment: Readonly<Record<string, string | undefined>>,
    volume: VolumeConfiguration,
  ): CliBridge;
  /** A fresh, empty folder on the host, removed by `dispose`. */
  standIn(): Promise<BuildContext>;
  /** Where the definition that explores a volume lives on the host: the user's own storage folder there. */
  exploreStorage(): Promise<ExploreDefinitionPorts>;
  /** A build context for our bootstrap image written on the host from this machine's `sources`, removed by `dispose`. */
  buildContext(sources: ContextSources): Promise<BuildContext>;
  /** The shutdown helper of the host, which stops the host's containers once the window's connection to it ends. */
  shutdown: ShutdownMessenger;
  /** The host account's own GnuPG: its home folder, its keyring files and its agent. */
  gnupg: SshGnupg;
}

/** The configuration of a clone in a volume: its text, and the override the CLI reads in place of the file. */
interface VolumeConfiguration {
  configText: string;
  rewrite: (configText: string) => string | undefined;
}

/** Why a host could not be made: what its exec server said. */
export interface SshHostFailed {
  kind: 'failed';
  detail: string;
}

/** The platform the exec server's `osPlatform` names, as the channel's hint. */
function platformHintOf(osPlatform: string): PlatformHint {
  if (osPlatform === 'linux') {
    return 'linux';
  }
  return osPlatform === 'darwin' ? 'macOS' : 'unknown';
}

/** The text of the file at `file` on the host. */
async function hostText(server: ExecServer, file: string): Promise<string> {
  return (await hostFileBytes(server, file)).toString('utf8');
}

/** Writes `bytes` to the file `file` on the host. */
async function writeHostFile(
  server: ExecServer,
  file: string,
  bytes: Uint8Array,
): Promise<void> {
  const {stream, done} = await server.fs.write(file);
  stream.write(bytes);
  stream.end();
  await done;
}

/** Copies the folder `source` of this machine to the folder `target` of the host, with what it holds. */
async function copyTreeToHost(
  server: ExecServer,
  source: string,
  target: string,
): Promise<void> {
  await server.fs.mkdirp(target);
  for (const entry of await readdir(source, {withFileTypes: true})) {
    const from = path.join(source, entry.name);
    const destination = path.posix.join(target, entry.name);
    if (entry.isDirectory()) {
      await copyTreeToHost(server, from, destination);
    } else {
      await writeHostFile(server, destination, await readFile(from));
    }
  }
}

/**
 * The host of `server`, the exec server of this resolve's outer authority `outer`. Its user and platform are read from
 * the server's environment once.
 */
export async function sshHostOf(
  ports: SshConnectPorts,
  server: ExecServer,
  outer: DecodedTarget | undefined,
): Promise<SshHost | SshHostFailed> {
  const {logger} = ports;
  let hostEnvironment;
  try {
    hostEnvironment = await server.env();
  } catch (caught) {
    return {
      kind: 'failed',
      detail: caught instanceof Error ? caught.message : String(caught),
    };
  }
  const named = hostEnvironment.env.USER ?? hostEnvironment.env.LOGNAME;
  if (named === undefined || named === '') {
    return {kind: 'failed', detail: 'the SSH host names no user'};
  }
  const remoteUser: string = named;
  const delimiter =
    hostEnvironment.osPlatform === 'win32'
      ? WINDOWS_DELIMITER
      : POSIX_DELIMITER;
  const alias =
    outer !== undefined && 'kind' in outer.target
      ? hostAlias(outer.target)
      : 'the SSH host';
  const channel = execServerChannel(
    server,
    alias,
    platformHintOf(hostEnvironment.osPlatform),
  );

  /** The CLI placed on the host for this run, or none, with the reason logged. */
  async function placed(
    cancellation: AbortSignal,
  ): Promise<PlacedCli | undefined> {
    const client = await ports.clientCli();
    if (client === undefined) {
      logger.error("the dev container CLI's packaged hashes could not be read");
      return undefined;
    }
    const placement = await ports.place({
      channel,
      remoteUser,
      version: ports.version,
      installRoot: installRootOf(outer, ports.installSetting(), logger),
      client,
      newToken: ports.newToken,
      onPhase: () => undefined,
      onDownloadPercent: () => undefined,
      cancellation,
    });
    if (placement.kind === 'failed') {
      logger.error(
        `the dev container CLI was not placed on the SSH host ${alias}`,
      );
      return undefined;
    }
    return placement.placed;
  }

  /** The CLI bridge on the host; a volume's configuration is read from its text and rewritten for its workspace. */
  function bridgeOf(
    environment: Readonly<Record<string, string | undefined>>,
    volume: VolumeConfiguration | undefined,
  ): CliBridge {
    const host: CliHost = {
      onClient: false,
      run: async (cliArguments, onLine, cancellation, onStdin, extra) => {
        const found = await placed(cancellation);
        return found === undefined
          ? {
              kind: 'spawnFailed',
              message: `the dev container CLI could not be placed on the SSH host ${alias}`,
            }
          : execServerCliHost(server, found).run(
              cliArguments,
              onLine,
              cancellation,
              onStdin,
              {...definedEntries(environment), ...extra},
            );
      },
    };
    return cliBridgeOf(
      host,
      {
        readText:
          volume === undefined
            ? file => hostText(server, file)
            : () => Promise.resolve(volume.configText),
      },
      hostOverrideStoreOf(channel, ports.newToken, NEVER),
      environment,
      logger,
      volume?.rewrite,
      volume === undefined ? delimiter : undefined,
    );
  }

  /** A new folder on the host, its name beginning with `prefix`, removed by `dispose`. */
  async function hostFolderOf(prefix: string): Promise<BuildContext> {
    const folder = await hostFolderMade(channel, prefix, NEVER);
    return {folder, dispose: () => server.fs.rm(folder)};
  }

  /** The window's lease on the host's helper, made once for the host's exec server, with the helper's programs placed first. */
  function shutdownMessenger(): ShutdownMessenger {
    const kept = ports.leases.get(server);
    if (kept !== undefined) {
      return kept;
    }
    const made = createWindowLease({
      acquire: async () => {
        const found = await placed(NEVER);
        return found === undefined
          ? {
              kind: 'failed',
              failure:
                'the helper programs could not be placed on the SSH host',
            }
          : hostLeaseAcquirer({
              server,
              place: hostHelperPlaceOf(found),
              acquire: ports.acquireHelper,
              newNonce: ports.newNonce,
              logger,
            })();
      },
      helperLog: `remote-oss-shutdown-helper.log in the socket folder of ${alias}`,
      logger,
    });
    ports.leases.set(server, made);
    return made;
  }

  return {
    alias,
    shutdown: shutdownMessenger(),
    gnupg: sshGnupgOf(server, channel),
    engineFor: dockerPath => execServerEngineHost(server, dockerPath),
    cliPorts: execServerCliPorts(server),
    dockerConfiguration: cancellation => readDockerFile(channel, cancellation),
    pathExists: place =>
      server.fs.stat(place).then(
        () => true,
        () => false,
      ),
    cliFor: environment => bridgeOf(environment, undefined),
    volumeBridgeFor: (environment, volume) => bridgeOf(environment, volume),
    standIn: () => hostFolderOf('remote-containers-stand-in-'),
    exploreStorage: async () => ({
      storageFolder: await hostStorageFolder(channel, NEVER),
      join: (...parts) => path.posix.join(...parts),
      exists: file =>
        server.fs.stat(file).then(
          () => true,
          () => false,
        ),
      write: async (file, text) => {
        await server.fs.mkdirp(path.posix.dirname(file));
        await writeHostFile(server, file, Buffer.from(text, 'utf8'));
      },
    }),
    buildContext: async sources => {
      const context = await hostFolderOf('vsc-volume-bootstrap-');
      try {
        await writeHostFile(
          server,
          path.posix.join(context.folder, 'Dockerfile'),
          await readFile(sources.dockerfile),
        );
        await writeHostFile(
          server,
          path.posix.join(context.folder, CONTEXT_NAMES.preload),
          await readFile(sources.preload),
        );
        await copyTreeToHost(
          server,
          sources.cliFolder,
          path.posix.join(context.folder, CONTEXT_NAMES.cliFolder),
        );
      } catch (error: unknown) {
        await context.dispose();
        throw error;
      }
      return context;
    },
  };
}
