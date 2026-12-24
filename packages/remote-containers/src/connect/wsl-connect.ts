/**
 * @fileoverview What a command needs to run its engine and CLI in a WSL distro, put together: before each run the CLI
 * is placed in the distro over its channel, beside the `node` of the editor's server there (its files hashed against
 * the list the extension was packaged with), and run by `wslCliHost`. The run's override file goes in the distro's own
 * file system, and its configuration is read through the distro's share.
 */

import {POSIX_DELIMITER} from '../compose/compose-file-list.ts';
import {
  createWslHostChannel,
  distroToShare,
  type PathMapper,
  shareHostFor,
  type WslRunner,
} from 'lib-wsl';
import type {Logger} from 'lib-log';
import {cliBridgeOf} from '../cli/cli-bridge.ts';
import type {CliHost} from '../cli/cli-host.ts';
import type {PlacedCli} from '../cli/cli-paths.ts';
import {hostOverrideStoreOf} from '../cli/host-override-store.ts';
import type {PlaceRequest, PlaceResult} from '../cli/placed-cli.ts';
import {wslCliHost} from '../cli/wsl-cli-host.ts';
import type {EngineEnvironment} from '../engine/effective-engine.ts';
import type {EngineWslSettings} from '../engine/engine-host-of.ts';
import type {RegisteredDistro} from '../engine/wsl-distro-check.ts';
import type {WslConnectDependencies} from './connector.ts';

/** What the WSL side of the connector is made from. */
export interface WslConnectPorts {
  runner: WslRunner;
  mapper: PathMapper;
  settings(): EngineWslSettings;
  /** The engine variables the user's settings set, without the editor's environment. */
  engineSettings(): EngineEnvironment;
  /** Places the CLI over the request's channel, beside the `node` of the editor's server there (`placeCli`). */
  place(request: PlaceRequest): Promise<PlaceResult>;
  /** The CLI the extension carries, with the hashes it was packaged with; none when they can't be read. */
  clientCli(): Promise<PlaceRequest['client'] | undefined>;
  /** The extension's version, which names the CLI's folder in the distro. */
  version: string;
  newToken(): string;
  /** The text of a file of this machine, by a path Windows reads. */
  readText(file: string): Promise<string>;
  logger: Logger;
}

/** A signal that never aborts, for the override files' calls, which are short and end with the run. */
const NEVER = new AbortController().signal;

/** The WSL side of the connector over `ports`. */
export function wslConnectDependenciesOf(
  ports: WslConnectPorts,
): WslConnectDependencies {
  const {runner, mapper, logger} = ports;

  /** The name of the distro's default user, which names the install's lock; none when the distro gives none. */
  async function userOf(
    distro: RegisteredDistro,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const lines: string[] = [];
    const outcome = await runner.exec(
      {
        distro,
        program: 'id',
        programArguments: ['-un'],
        environment: {},
        input: {kind: 'none'},
        cancellation,
      },
      line => lines.push(line),
    );
    const user = lines[0]?.trim();
    return outcome.kind === 'exited' && outcome.status === 0 && user !== ''
      ? user
      : undefined;
  }

  /** The CLI placed in `distro` for this run, or none, with the reason logged. */
  async function placedIn(
    distro: RegisteredDistro,
    channel: PlaceRequest['channel'],
    cancellation: AbortSignal,
  ): Promise<PlacedCli | undefined> {
    const client = await ports.clientCli();
    if (client === undefined) {
      logger.error("the dev container CLI's packaged hashes could not be read");
      return undefined;
    }
    const remoteUser = await userOf(distro, cancellation);
    if (remoteUser === undefined) {
      logger.error(`the default user of the WSL distro ${distro} is unknown`);
      return undefined;
    }
    const placement = await ports.place({
      channel,
      remoteUser,
      version: ports.version,
      installRoot: '',
      client,
      newToken: () => ports.newToken(),
      onPhase: () => undefined,
      onDownloadPercent: () => undefined,
      cancellation,
    });
    if (placement.kind === 'failed') {
      logger.error(
        `the dev container CLI was not placed in the WSL distro ${distro}`,
      );
      return undefined;
    }
    return placement.placed;
  }

  return {
    runner,
    mapper,
    settings: () => ports.settings(),
    engineSettings: () => ports.engineSettings(),
    cliFor: (distro, environment) => {
      const channel = createWslHostChannel({
        runner,
        mapper,
        distro,
        logLine: logger.info.bind(logger),
      });
      const host: CliHost = {
        onClient: false,
        run: async (cliArguments, onLine, cancellation, onStdin, extra) => {
          const placed = await placedIn(distro, channel, cancellation);
          return placed === undefined
            ? {
                kind: 'spawnFailed',
                message: `the dev container CLI could not be placed in the WSL distro ${distro}`,
              }
            : wslCliHost(runner, distro, placed).run(
                cliArguments,
                onLine,
                cancellation,
                onStdin,
                extra,
              );
        },
      };
      return cliBridgeOf(
        host,
        {
          readText: file =>
            ports.readText(
              distroToShare(distro, file, shareHostFor(undefined)),
            ),
        },
        hostOverrideStoreOf(channel, () => ports.newToken(), NEVER),
        environment,
        logger,
        undefined,
        POSIX_DELIMITER,
      );
    },
  };
}
