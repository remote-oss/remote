/**
 * @fileoverview The Open Workspace in Container command: it checks the engine, asks core's file dialog for a
 * `.code-workspace` file, checks the file's folder list before anything is opened, has the shared root's configuration
 * chosen, and reloads the same window on the workspace file inside that folder's dev container.
 */

import path from 'node:path';
import {checkedProgramOf} from './engine-program.ts';
import {invocationGuardOf} from './invocation-guard.ts';
import {openPathAllowed} from './open-gate.ts';
import {type OpenCommandPorts, reloadOnPath} from './open-chosen.ts';
import type {ReopenPorts} from './reopen-ports.ts';
import {hostFolderOfAuthority} from './window-folder.ts';
import {
  untitledWorkspaceRefusal,
  workspaceFoldersAccepted,
} from './workspace-folders.ts';

/** The title of the command, which the log names. */
const TITLE = 'Open Workspace in Container';

/** The id of the command, which the manifest says in which windows it is offered. */
const COMMAND_ID = 'remote-containers.openWorkspace';

/** What the command reads of the window and the editor, beside what Reopen in Container already uses. */
export interface OpenWorkspacePorts
  extends
    OpenCommandPorts,
    Pick<ReopenPorts, 'readWorkspaceFile' | 'confirmModal' | 'translate'> {
  window: {
    remoteName(): string | undefined;
    /** The window's `vscode-remote` authority, when it has one. */
    remoteAuthority(): string | undefined;
    /** Whether the manifest offers the command in this window. */
    admits(commandId: string): boolean;
    folders(): ReadonlyArray<{scheme: string; fsPath: string}>;
    homeFolder(): string;
    serializedFile: ReopenPorts['window']['serializedFile'];
  };
  /** Core's file dialog: one `.code-workspace` file, opened at `start`, with nothing selected. */
  pickWorkspaceFile(
    start: string,
  ): Promise<{scheme: string; fsPath: string} | undefined>;
}

/** The window's part the starting folder reads. */
type StartWindow = Pick<
  OpenWorkspacePorts['window'],
  'remoteName' | 'remoteAuthority' | 'folders' | 'homeFolder'
>;

/**
 * The folder the file dialog opens at: the first folder of the window that has a host path (a local window's first
 * `file` folder, a dev container window's bind-mounted host folder), and the local home when it has none, as a window on
 * a volume has not.
 */
export function startFolderOf(window: StartWindow): string {
  const own =
    window.remoteName() === 'dev-container'
      ? hostFolderOfAuthority(window.remoteAuthority())
      : window.remoteName() === undefined
        ? window.folders().find(folder => folder.scheme === 'file')?.fsPath
        : undefined;
  return own ?? window.homeFolder();
}

/** The handler of the command over `ports`. A call made while another runs returns at once. */
export function openWorkspaceInContainer(
  ports: OpenWorkspacePorts,
): () => Promise<void> {
  const {window, logger} = ports;
  const guard = invocationGuardOf(logger);

  async function attempt(pass: () => boolean): Promise<void> {
    if (!(await openPathAllowed(ports.gate, TITLE))) {
      return;
    }
    if (!window.admits(COMMAND_ID)) {
      logger.info(`${TITLE} does nothing in this window`);
      return;
    }
    const dockerFile = await checkedProgramOf(ports, undefined);
    if (dockerFile === undefined || !pass()) {
      return;
    }
    if (window.remoteName() === undefined && window.folders().length > 1) {
      await untitledWorkspaceRefusal({
        informModal: text => ports.confirmModal(text),
        translate: ports.translate,
      });
      return;
    }
    const picked = await ports.pickWorkspaceFile(startFolderOf(window));
    if (picked === undefined) {
      logger.info(`${TITLE} was cancelled`);
      return;
    }
    if (picked.scheme !== 'file') {
      logger.info(`${TITLE} needs a local workspace file`);
      return;
    }
    if (!(await workspaceFoldersAccepted(ports, picked.fsPath))) {
      return;
    }
    await reloadOnPath(ports, {
      title: TITLE,
      folder: path.dirname(picked.fsPath),
      workspaceFile: path.basename(picked.fsPath),
      dockerFile,
    });
  }

  return () => guard.invoke(TITLE, attempt);
}
