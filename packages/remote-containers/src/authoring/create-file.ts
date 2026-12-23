/**
 * @fileoverview The Add Dev Container Configuration Files command and the continuation every entry that adds a
 * configuration shares: the wizard runs, then the written configuration opens in a preview editor and the reopen
 * notification of the folder is offered. A saved workspace is checked as Reopen in Container checks it, an untitled
 * workspace that has no single on-disk folder holding all its roots is told to save it first, and opening the folder
 * in a container is the caller's own continuation.
 */

import path from 'node:path';
import {hostPathOfFolder} from '../host-path.ts';
import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {NotificationVariant} from '../open/reopen-notification.ts';
import {
  untitledWorkspaceRefusal,
  workspaceFoldersAccepted,
  type WorkspaceFolderPorts,
} from '../open/workspace-folders.ts';
import type {WizardOutcome} from './wizard-stages.ts';

/** The English templates of the command's texts, by their string ids. */
const CREATE_FILE_TEMPLATES = {
  S263: 'Open a folder to create the configuration files in first.',
  openFolder: 'Open Folder',
} as const;

/** The title of the command, which the log names. */
const TITLE = 'Add Dev Container Configuration Files';

/** The configuration file among the written paths. */
const CONFIGURATION_PATH = /(^|[\\/])\.?devcontainer\.json$/;

/** What the continuation needs: the wizard and the two things it shows afterwards. */
export interface ContinuationPorts {
  /**
   * The wizard for a folder; `roots` are the listed roots of a saved multi-root workspace whose file `folder` holds,
   * and none for a single folder.
   */
  wizard(folder: string, roots: readonly string[]): Promise<WizardOutcome>;
  /** Opens the file in a preview editor tab. */
  openPreview(file: string): PromiseLike<unknown>;
  /**
   * Offers to reopen the window's folder in its container, when its configuration is there (a configuration newly written
   * to the store is there by definition); not waited for.
   */
  offerReopen(variant: NotificationVariant): void;
  logger: Logger;
}

/** A folder of the window, as the editor gives it. */
interface WindowFolder {
  scheme: string;
  fsPath: string;
  path: string;
}

/**
 * The listed roots of a saved multi-root workspace, as local paths, and the folder its file is in; nothing for a
 * single folder or an untitled workspace.
 */
export function savedWorkspaceOf(
  folders: readonly WindowFolder[],
  workspaceFile: {scheme: string; fsPath: string} | undefined,
): {folder: string; roots: string[]; file: string} | undefined {
  return workspaceFile?.scheme === 'file' && folders.length > 1
    ? {
        folder: path.dirname(workspaceFile.fsPath),
        file: workspaceFile.fsPath,
        roots: folders
          .filter(each => each.scheme === 'file')
          .map(each => each.fsPath),
      }
    : undefined;
}

/** What the command needs of its surroundings. */
export interface CreateFilePorts
  extends ContinuationPorts, WorkspaceFolderPorts {
  window: {
    folders(): readonly WindowFolder[];
    /** The kind of remote the window is connected to; none for a local window. */
    remoteName(): string | undefined;
    /** The window's workspace file; none for a window of one folder opened as such. */
    workspaceFile(): {scheme: string; fsPath: string} | undefined;
  };
  /** A modal with the buttons; gives the one chosen, or nothing for Cancel. */
  showModal(
    message: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  /** A modal information dialog with the detail `text` and one OK button. */
  informModal(text: string): PromiseLike<unknown>;
  /** Runs core's open-folder command. */
  openFolder(): PromiseLike<unknown>;
  translate: Translate;
}

/**
 * Runs the wizard for `folder`; after a write, opens the configuration in a preview editor and offers the reopen
 * notification. Gives the outcome.
 */
export async function addConfiguration(
  ports: ContinuationPorts,
  folder: string,
  roots: readonly string[],
): Promise<WizardOutcome> {
  const outcome = await ports.wizard(folder, roots);
  ports.logger.info(`${TITLE} ended: ${outcome.kind}`);
  if (outcome.kind === 'openStored') {
    await ports.openPreview(outcome.file);
  }
  if (outcome.kind === 'written') {
    const written = outcome.files.find(file => CONFIGURATION_PATH.test(file));
    if (written !== undefined) {
      await ports.openPreview(
        hostPathOfFolder(outcome.target).join(outcome.target, written),
      );
    }
    ports.offerReopen(outcome.place === 'userData' ? 'userData' : 'folder');
  }
  return outcome;
}

/** The handler of the command over `ports`. A call made while another runs returns at once. */
export function createDevContainerFile(
  ports: CreateFilePorts,
): () => Promise<void> {
  let running = false;

  async function attempt(): Promise<void> {
    const folders = ports.window.folders();
    const [only] = folders;
    if (only === undefined) {
      const button = ports.translate(CREATE_FILE_TEMPLATES.openFolder);
      const answer = await ports.showModal(
        ports.translate(CREATE_FILE_TEMPLATES.S263),
        [button],
      );
      if (answer === button) {
        await ports.openFolder();
      }
      return;
    }
    // A dev container window's folder is in the container: the wizard gets its path there.
    const folder =
      only.scheme === 'file'
        ? only.fsPath
        : only.scheme === 'vscode-remote' &&
            ports.window.remoteName() === 'dev-container'
          ? only.path
          : undefined;
    // A saved multi-root workspace gets its configuration beside the workspace file; an untitled one gets none.
    const saved = savedWorkspaceOf(folders, ports.window.workspaceFile());
    if (saved !== undefined) {
      if (await workspaceFoldersAccepted(ports, saved.file)) {
        await addConfiguration(ports, saved.folder, saved.roots);
      }
      return;
    }
    // An untitled workspace with no single on-disk folder holding all its roots is told to save it first.
    if (
      ports.window.workspaceFile()?.scheme === 'untitled' &&
      (folders.length > 1 || only.scheme !== 'file')
    ) {
      await untitledWorkspaceRefusal(ports);
      return;
    }
    if (folders.length !== 1 || folder === undefined) {
      ports.logger.info(`${TITLE} does nothing in this window`);
      return;
    }
    await addConfiguration(ports, folder, []);
  }

  return async () => {
    if (running) {
      ports.logger.info(`${TITLE} is already running`);
      return;
    }
    running = true;
    try {
      await attempt();
    } finally {
      running = false;
    }
  };
}
