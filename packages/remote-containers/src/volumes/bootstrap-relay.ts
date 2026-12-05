/**
 * @fileoverview The credential relay of a clone in a volume: one relay host with the `ipc` kind in the bootstrap
 * container, as root, for the git calls that reach the network. The host's own Git answers them, so a repository whose
 * credential is only in the host's helper clones without a prompt. The helper is given as options of those calls and
 * the socket as their environment alone, so no Git file of the container is written and no other process of it has
 * either. A step that fails is logged and the clone goes on without the relay.
 */

import {type HostChannel, posixQuote} from 'lib-host';
import type {Logger} from 'lib-log';
import {BOOTSTRAP_NODE} from '../cli/cli-paths.ts';
import type {EngineHost} from '../engine/engine-host.ts';
import {IPC_VARIABLE} from '../relays/credential-relay.ts';
import type {
  RelayHostRequest,
  RelayHostStart,
  RelayKind,
} from '../relays/relay-host.ts';
import {installRelayIpcScript} from '../relays/relay-ipc-script.ts';
import type {CloneRelay} from './git-arguments.ts';

/** The folder of the bootstrap image where our files are, the CLI's among them. */
const RELAY_FOLDER = '/usr/local/share/remote-oss';

/** What the relay is made from. */
export interface BootstrapRelayDependencies {
  engine: EngineHost;
  /** The channel into the container `container`, as root. */
  channelOf(container: string): HostChannel;
  startRelayHost(request: RelayHostRequest): Promise<RelayHostStart>;
  /** The `ipc` kind. */
  kind: RelayKind;
  logger: Logger;
}

/** A relay that runs: what a git call takes, and its end. */
export interface BootstrapRelay extends CloneRelay {
  dispose(): void;
}

/** Starts the relay in `bootstrap`; none when a step failed, which is logged. */
export async function startBootstrapRelay(
  dependencies: BootstrapRelayDependencies,
  bootstrap: string,
  cancellation: AbortSignal,
): Promise<BootstrapRelay | undefined> {
  const {engine, logger} = dependencies;
  const channel = dependencies.channelOf(bootstrap);
  const client = await installRelayIpcScript(
    channel,
    RELAY_FOLDER,
    cancellation,
  );
  if (client.kind === 'failed') {
    logger.warn(
      `the Git credential helper of the clone was not written: ${client.detail}`,
    );
    return undefined;
  }
  const started = await dependencies.startRelayHost({
    engine,
    channel,
    containerId: bootstrap,
    remoteUser: 'root',
    nodePath: BOOTSTRAP_NODE,
    dataFolder: RELAY_FOLDER,
    kinds: [dependencies.kind],
    cancellation,
  });
  if (started.kind === 'failed') {
    logger.warn(`the relay host of the clone did not start: ${started.detail}`);
    return undefined;
  }
  const {host} = started;
  if (!(IPC_VARIABLE in host.variables)) {
    host.dispose();
    logger.warn('the relay host of the clone has no credential socket');
    return undefined;
  }
  return {
    environment: host.variables,
    helperArguments: [
      '-c',
      `credential.helper=!${BOOTSTRAP_NODE} ${posixQuote(client.path)} git-credential`,
    ],
    dispose: () => {
      host.dispose();
    },
  };
}
