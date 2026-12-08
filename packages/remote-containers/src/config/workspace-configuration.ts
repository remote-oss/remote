/**
 * @fileoverview "Open Container Configuration File" in a window of several folders: a virtual folder that holds the
 * configuration keeps the command silent, the configurations of the local folders open as in one folder, and a workspace
 * with none is told to be saved (unsaved) or checked and sent to the wizard (saved). It reads files and nothing else.
 */

import path from 'node:path';
import {
  untitledWorkspaceRefusal,
  workspaceFoldersAccepted,
  type WorkspaceFolderPorts,
} from '../open/workspace-folders.ts';
import type {OpenFileOutcome} from './open-configuration-file.ts';

/** A folder of the window, as the editor gives it. */
export interface WorkspaceRoot {
  scheme: string;
  fsPath: string;
  path: string;
}

/** What opening the workspace's configuration asks of its surroundings. */
export interface WorkspaceOpenPorts extends WorkspaceFolderPorts {
  /**
   * Whether the folder at `index` of the window's list holds `.devcontainer/devcontainer.json`. A file system that
   * cannot be read, such as a provider that is not active, reads as a folder without one.
   */
  holdsConfiguration(index: number): Promise<boolean>;
  /** A modal information dialog with the detail `text` and one OK button. */
  informModal(text: string): PromiseLike<unknown>;
  /**
   * Opens the configuration of the local `roots` as one folder does, and calls `whenNone` when they hold none. The
   * user's data and the mirrored folders are read for `folder`.
   */
  openRoots(
    folder: string,
    roots: readonly string[],
    whenNone: () => Promise<void>,
  ): Promise<OpenFileOutcome>;
  /** The wizard that adds configuration files to `folder`, for the workspace's `roots`. */
  wizard(folder: string, roots: readonly string[]): PromiseLike<unknown>;
}

/**
 * Whether the window is a workspace this command reads, rather than one folder: it lists more than one folder, or it is a
 * saved workspace whatever it lists. A window of a remote host is not one.
 */
export function isWorkspaceWindow(
  folders: readonly WorkspaceRoot[],
  workspaceFile: {scheme: string} | undefined,
): boolean {
  return (
    (folders.length > 1 || workspaceFile?.scheme === 'file') &&
    folders.every(folder => folder.scheme !== 'vscode-remote')
  );
}

/**
 * Opens the configuration of a workspace of several folders. A virtual folder that holds the configuration ends it
 * with nothing done and nothing logged. Else the local folders' configurations open; and with none, an unsaved workspace is told to be
 * saved, and a saved one is checked as Reopen in Container checks it, and goes on to the wizard at the folder of its file.
 * Only `.devcontainer/devcontainer.json` of a virtual folder counts: its root `.devcontainer.json` reads as none.
 */
export async function openWorkspaceConfiguration(
  ports: WorkspaceOpenPorts,
  folders: readonly WorkspaceRoot[],
  workspaceFile: {scheme: string; fsPath: string} | undefined,
): Promise<OpenFileOutcome> {
  for (const [index, folder] of folders.entries()) {
    if (folder.scheme !== 'file' && (await ports.holdsConfiguration(index))) {
      return {kind: 'silent'};
    }
  }
  const roots = folders
    .filter(folder => folder.scheme === 'file')
    .map(folder => folder.fsPath);
  const saved =
    workspaceFile?.scheme === 'file'
      ? {
          folder: path.dirname(workspaceFile.fsPath),
          file: workspaceFile.fsPath,
          roots,
        }
      : undefined;
  let none: OpenFileOutcome = {kind: 'silent'};

  async function noConfiguration(): Promise<void> {
    if (saved === undefined) {
      await untitledWorkspaceRefusal(ports);
      none = {kind: 'refused'};
      return;
    }
    if (await workspaceFoldersAccepted(ports, saved.file)) {
      await ports.wizard(saved.folder, saved.roots);
      none = {kind: 'wizard'};
      return;
    }
    none = {kind: 'declined'};
  }

  const [first] = roots;
  if (first === undefined) {
    await noConfiguration();
    return none;
  }
  const opened = await ports.openRoots(
    saved?.folder ?? path.resolve(first),
    roots,
    noConfiguration,
  );
  return opened.kind === 'wizard' ? none : opened;
}
