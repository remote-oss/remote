/**
 * @fileoverview The reload the open commands end with: the window opens on the dev container authority of a folder and
 * its chosen configuration, at the folder the container will show. A rebuild command leaves its intent for the resolve
 * right before it.
 */

import {posix} from 'node:path';
import {encodeAuthority, openRemote, type OpenerHost} from 'lib-authority';
import type {Logger} from 'lib-log';
import {
  devContainerPayloadOf,
  type SerializedUri,
} from '../authority/payload.ts';
import type {PreReloadProgress} from './pre-reload-progress.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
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
  /** Set for a saved workspace: the path of its `.code-workspace` file relative to `folder`, with `/` separators. */
  workspaceFile?: string;
  /** The Docker executable the context is asked of. */
  dockerFile: string;
  chosen: {configFile: string; workspaceFolder: string};
  /** The progress of the checks, which closes before the reload. */
  progress: PreReloadProgress;
  /** Set by a rebuild command: the intent to leave, and where. */
  rebuild?: {options: RebuildOptions; intents: RebuildHandoffs};
}

/** Opens the window of this command on the folder's container; a refusal or a store that fails is logged, not thrown. */
export async function reloadIntoContainer(
  ports: ReloadPorts,
  request: ReloadRequest,
): Promise<void> {
  const {logger} = ports;
  const {title, folder, chosen, rebuild} = request;
  const engine = await ports.engine.pinnedEngine(request.dockerFile);
  const payload = devContainerPayloadOf({
    kind: 'folder',
    hostPath: folder,
    localDocker: false,
    ...engine,
    configFile: ports.window.serializedFile(chosen.configFile),
  });
  if (rebuild !== undefined) {
    try {
      await storeRebuildIntent(rebuild.intents, payload, rebuild.options);
    } catch (error) {
      logger.warn(
        `the rebuild intent could not be stored: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
  }
  request.progress.close();
  if (request.target === 'current') {
    await ports.shutdown.leave();
    await ports.shutdown.handOver(payload);
  }
  const opened = await openRemote(
    ports.opener,
    encodeAuthority({
      family: 'dev-container',
      target: {payload},
      rawHostString: payload,
    }),
    request.workspaceFile === undefined
      ? {
          path: chosen.workspaceFolder,
          pathKind: 'folder',
          target: request.target,
        }
      : {
          path: posix.join(chosen.workspaceFolder, request.workspaceFile),
          pathKind: 'workspace',
          target: request.target,
        },
  );
  if (opened.kind === 'rejected') {
    logger.warn(`${title} was refused: ${opened.reason}`);
  }
}
