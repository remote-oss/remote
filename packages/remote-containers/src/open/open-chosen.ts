/**
 * @fileoverview What the commands that open a path in a container share after the path is picked: the ports they read
 * beside Reopen in Container's, and the choice of the path's configuration followed by the reload of the window onto it.
 */

import {chooseOrAuthor} from './author-first.ts';
import type {NoRecentHandoffs} from './no-recent-entry.ts';
import {reloadIntoContainer} from './reload.ts';
import type {ReopenPorts} from './reopen-ports.ts';

/** The ports of Reopen in Container that the commands opening a picked path use. */
export interface OpenCommandPorts extends Pick<
  ReopenPorts,
  | 'gate'
  | 'config'
  | 'settings'
  | 'engine'
  | 'platformOf'
  | 'dialogs'
  | 'progress'
  | 'clock'
  | 'bridge'
  | 'problematic'
  | 'requirements'
  | 'opener'
  | 'authoring'
  | 'shutdown'
  | 'logger'
> {
  window: Pick<ReopenPorts['window'], 'serializedFile'>;
}

/** What is opened: the command's title, the host folder, the workspace file in it when a workspace is opened, and the engine's program. */
export interface OpenedPath {
  title: string;
  folder: string;
  workspaceFile?: string;
  dockerFile: string;
  /** The window the container opens in; this one when absent. */
  target?: 'current' | 'new';
  /** Set to keep the opened folder out of the editor's recent entries. */
  noRecentEntry?: {handoffs: NoRecentHandoffs};
}

/**
 * Has the configuration of `opened.folder` chosen, or written when it has none, and reloads the window onto its dev
 * container. A path that ends without a reload hands the hand-over back.
 */
export async function reloadOnPath(
  ports: OpenCommandPorts,
  opened: OpenedPath,
): Promise<void> {
  const {choice, progress} = await chooseOrAuthor(
    ports,
    () => Promise.resolve('proceed'),
    {
      title: opened.title,
      folder: opened.folder,
      dockerPath: opened.dockerFile,
      hostRequirements: {
        stage: 'file',
        ports: ports.requirements,
        base: undefined,
      },
    },
  );
  let reloaded = false;
  try {
    if (choice.kind !== 'chosen') {
      return;
    }
    reloaded = await reloadIntoContainer(ports, {
      target: opened.target ?? 'current',
      ...(opened.noRecentEntry === undefined
        ? {}
        : {noRecentEntry: opened.noRecentEntry}),
      title: opened.title,
      folder: opened.folder,
      ...(opened.workspaceFile === undefined
        ? {}
        : {workspaceFile: opened.workspaceFile}),
      dockerFile: opened.dockerFile,
      chosen: choice,
      progress,
    });
  } finally {
    progress.close();
    if (!reloaded) {
      await ports.shutdown.releaseHandOver();
    }
  }
}
