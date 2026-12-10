/**
 * @fileoverview The dev container CLI in the bootstrap container of a custom image, which holds neither the CLI nor,
 * perhaps, a `node`: the CLI and its preload are placed over the container's channel as root, on the image's own
 * `node` when the tool check found one, else on the `node` of the editor's server, installed there for the running
 * commit and checked to run within a bound before the clone.
 */

import path from 'node:path';
import type {Failed} from 'lib-authority';
import type {HostChannel} from 'lib-host';
import {CONTAINERS_CLI_FOLDER} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import {cliNotPlaced, containerSetupFailed} from '../connect/failures.ts';
import type {PlacedCli} from './cli-paths.ts';
import type {
  CliFolders,
  ClientCli,
  PlaceRequest,
  PlaceResult,
} from './placed-cli.ts';

/** How long the installed `node` has to answer its version before the attempt ends. */
export const NODE_CHECK_MILLISECONDS = 30_000;

/** Where the CLI goes in a container whose image has its own `node`: root's home, one folder for each version. */
const OWN_NODE_CLI_FOLDER = `/root/${CONTAINERS_CLI_FOLDER}`;

/** What placing the CLI needs: the placement steps, the packaged CLI and the extension's version. */
export interface BootstrapCliPorts {
  /** Installs the server's `node` on the channel's host and places the CLI beside it. */
  place(request: PlaceRequest): Promise<PlaceResult>;
  /** Places the CLI in `folders` on the channel's host, with no server. */
  placeFiles(
    request: Omit<PlaceRequest, 'installRoot'>,
    folders: CliFolders,
  ): Promise<Failed | undefined>;
  /** The packaged CLI on the client, undefined when the package holds none. */
  clientCli(): Promise<ClientCli | undefined>;
  version: string;
  newToken(): string;
  /** How long the installed `node` has to answer its version. */
  nodeCheckMilliseconds: number;
  logger: Logger;
}

/** The bootstrap container to place the CLI in: its channel as root, and whether its image has a `node`. */
export interface BootstrapCliRequest {
  channel: HostChannel;
  nodeFound: boolean;
  cancellation: AbortSignal;
}

/** The CLI placed and the `node` that runs it, or why the attempt ends. */
export type BootstrapCli =
  {kind: 'placed'; placedCli: PlacedCli} | {kind: 'failed'; failure: Failed};

/**
 * Why `node` did not answer `--version` with status 0 within the bound, with what it printed; undefined when it did.
 */
async function nodeProblem(
  channel: HostChannel,
  node: string,
  bound: {cancellation: AbortSignal; milliseconds: number},
): Promise<string | undefined> {
  const timeout = AbortSignal.timeout(bound.milliseconds);
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: '"$NODE" --version 2>&1\n',
      interpreter: 'posixShell',
      environment: {NODE: node},
      input: {kind: 'text', text: ''},
      cancellation: AbortSignal.any([bound.cancellation, timeout]),
    },
    line => {
      lines.push(line);
    },
  );
  if (outcome.kind === 'exited') {
    if (outcome.status === 0) {
      return undefined;
    }
    const printed = lines.length === 0 ? '' : `: ${lines.join(' ')}`;
    return `exited with status ${String(outcome.status)}${printed}`;
  }
  return timeout.aborted
    ? `did not answer its version within ${String(bound.milliseconds)} ms`
    : `could not be run: ${outcome.failure.detail}`;
}

/** Places the CLI in the bootstrap container of a custom image, installing the server's `node` when it has none. */
export async function bootstrapCliOf(
  ports: BootstrapCliPorts,
  request: BootstrapCliRequest,
): Promise<BootstrapCli> {
  const {logger} = ports;
  const client = await ports.clientCli();
  if (client === undefined) {
    logger.info(
      'the extension holds no CLI to place in the bootstrap container',
    );
    return {kind: 'failed', failure: cliNotPlaced()};
  }
  const placing = {
    channel: request.channel,
    remoteUser: 'root',
    version: ports.version,
    client,
    newToken: () => ports.newToken(),
    onPhase: () => undefined,
    onDownloadPercent: () => undefined,
    cancellation: request.cancellation,
  };
  if (request.nodeFound) {
    const versionFolder = `${OWN_NODE_CLI_FOLDER}/${ports.version}`;
    const failure = await ports.placeFiles(placing, {
      cliFolder: OWN_NODE_CLI_FOLDER,
      versionFolder,
    });
    return failure === undefined
      ? {
          kind: 'placed',
          placedCli: {
            node: 'node',
            entry: `${versionFolder}/devcontainer.js`,
            preload: `${versionFolder}/${path.basename(client.preload)}`,
            editorModules: [],
          },
        }
      : {kind: 'failed', failure};
  }
  logger.info('Installing VS Code Server');
  const placed = await ports.place({...placing, installRoot: ''});
  if (placed.kind === 'failed') {
    return placed;
  }
  const problem = await nodeProblem(request.channel, placed.placed.node, {
    cancellation: request.cancellation,
    milliseconds: ports.nodeCheckMilliseconds,
  });
  if (problem !== undefined) {
    logger.info(`the installed node ${placed.placed.node} ${problem}`);
    return {kind: 'failed', failure: containerSetupFailed()};
  }
  return {kind: 'placed', placedCli: placed.placed};
}
