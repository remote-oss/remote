/**
 * @fileoverview The reload the open commands end with: the window opens on the dev container authority of a folder and
 * its chosen configuration, at the folder the container will show. A rebuild command leaves its intent for the resolve
 * right before it.
 */

import {posix} from 'node:path';
import {
  type DecodedTarget,
  encodeAuthority,
  openRemote,
  type OpenerHost,
} from 'lib-authority';
import type {Logger} from 'lib-log';
import {
  devContainerPayloadOf,
  type SerializedUri,
} from '../authority/payload.ts';
import type {PreReloadProgress} from './pre-reload-progress.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import {leaveNoRecentEntry, type NoRecentHandoffs} from './no-recent-entry.ts';
import {
  type RebuildHandoffs,
  type RebuildOptions,
  storeRebuildIntent,
} from './rebuild-intent.ts';

/** What the reload reads of the editor and calls. */
export interface ReloadPorts {
  window: {
    /** The editor's URI for a local file, as the payload writes it. */
    serializedFile(file: string): SerializedUri;
  };
  engine: {
    /** The engine the window is pinned to, as the settings and the current context choose it; empty for the default one. */
    pinnedEngine(dockerFile: string): Promise<PinnedEngine>;
  };
  opener: OpenerHost;
  shutdown: {
    /** Tells the shutdown helper that this window leaves the container it holds, before the reload. */
    leave(): Promise<void>;
    /** Tells the shutdown helper that the reload will hold the container of `payload`, before the reload. */
    handOver(payload: string): Promise<void>;
    /** Takes back the hand-over this window made, for a command that ends without the reload. */
    releaseHandOver(): Promise<void>;
  };
  logger: Logger;
}

/** What one reload is made of. */
export interface ReloadRequest {
  /** The title of the command, which the log names. */
  title: string;
  /** The window the container opens in: this one, which leaves the container it holds, or a new one. */
  target: 'current' | 'new';
  /** The host folder the container is for: for a workspace, the folder that holds its `.code-workspace` file. */
  folder: string;
  /** Set in a window reached through another remote: that remote's authority, which the container's carries as its outer hop. */
  outer?: DecodedTarget;
  /** Set to keep the opened folder out of the editor's recent entries: the editor adds none, and the connect leaves its own out. */
  noRecentEntry?: {handoffs: NoRecentHandoffs};
  /** Set for a saved workspace: the path of its `.code-workspace` file relative to `folder`, with `/` separators. */
  workspaceFile?: string;
  /** The Docker executable the context is asked of. */
  dockerFile: string;
  chosen: {configFile: string; workspaceFolder: string};
  /** The progress of the checks, which closes when the reload starts, before the engine is asked. */
  progress: PreReloadProgress;
  /** Set by a rebuild command: the intent to leave, and where. */
  rebuild?: {options: RebuildOptions; intents: RebuildHandoffs};
}

/** The text of a failure, whether or not it is an `Error`. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The payload of `configFile` of `folder`, with the engine the window is pinned to. */
function folderPayloadOf(
  ports: Pick<ReloadPorts, 'window'>,
  folder: string,
  configFile: string,
  engine: PinnedEngine,
): string {
  return devContainerPayloadOf({
    kind: 'folder',
    hostPath: folder,
    localDocker: false,
    ...engine,
    configFile: ports.window.serializedFile(configFile),
  });
}

/**
 * Hands the container of the chosen configuration over to the shutdown helper as soon as the command has chosen it,
 * before its remaining checks and the reload. The helper matches a hand-over by its folder and configuration file
 * alone, so its payload pins no engine, and the command still asks for the engine once, for the reload.
 */
export function handOverChosen(
  ports: Pick<ReloadPorts, 'window' | 'shutdown'>,
  folder: string,
  configFile: string,
): Promise<void> {
  return ports.shutdown.handOver(
    folderPayloadOf(ports, folder, configFile, {}),
  );
}

/**
 * Opens the window of this command on the folder's container, and says whether this window reloaded into it; a refusal
 * or a store that fails is logged, not thrown. A command takes its hand-over back whenever this window did not reload.
 */
export async function reloadIntoContainer(
  ports: ReloadPorts,
  request: ReloadRequest,
): Promise<boolean> {
  const {logger} = ports;
  const {title, folder, chosen, rebuild} = request;
  const unlisted =
    request.noRecentEntry === undefined ? {} : {noRecentEntry: true};
  // The checks before the reload are the reading of the configuration, which ends here; the engine is asked after the
  // progress, which would otherwise outlast the reading by the engine query and the store of a rebuild.
  request.progress.close();
  const payload = folderPayloadOf(
    ports,
    folder,
    chosen.configFile,
    await ports.engine.pinnedEngine(request.dockerFile),
  );
  if (rebuild !== undefined) {
    try {
      await storeRebuildIntent(rebuild.intents, payload, rebuild.options);
    } catch (error) {
      logger.warn(`the rebuild intent could not be stored: ${reasonOf(error)}`);
      return false;
    }
  }
  if (request.noRecentEntry !== undefined) {
    try {
      await leaveNoRecentEntry(request.noRecentEntry.handoffs, payload);
    } catch (error) {
      logger.warn(
        `the hand-off of an open with no recent entry could not be stored: ${reasonOf(error)}`,
      );
    }
  }
  if (request.target === 'current') {
    await ports.shutdown.leave();
    await ports.shutdown.handOver(payload);
  }
  const opened = await openRemote(
    ports.opener,
    encodeAuthority({
      family: 'dev-container',
      target: {
        payload,
        ...(request.outer === undefined ? {} : {outer: request.outer}),
      },
      rawHostString: payload,
    }),
    request.workspaceFile === undefined
      ? {
          path: chosen.workspaceFolder,
          pathKind: 'folder',
          target: request.target,
          ...unlisted,
        }
      : {
          path: posix.join(chosen.workspaceFolder, request.workspaceFile),
          pathKind: 'workspace',
          target: request.target,
          ...unlisted,
        },
  );
  if (opened.kind === 'rejected') {
    logger.warn(`${title} was refused: ${opened.reason}`);
    return false;
  }
  // A new window registers on its own, so this one did not reload into the container.
  return request.target === 'current';
}
