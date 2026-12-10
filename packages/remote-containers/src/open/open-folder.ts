/**
 * @fileoverview The Open Folder in Container command, Flow B: it checks the engine, asks core's folder dialog, has the
 * folder's configuration chosen and read, and reloads the same window on that folder's dev container. The folder's
 * trust is asked by the resolve that follows, after the window has switched.
 */

import {invocationGuardOf} from './invocation-guard.ts';
import {checkedProgramOf} from './engine-program.ts';
import {openPathAllowed} from './open-gate.ts';
import {hostFolderOfAuthority} from './window-folder.ts';
import {type OpenCommandPorts, reloadOnPath} from './open-chosen.ts';
import type {ReopenPorts} from './reopen-ports.ts';

/** The title of the command, which the log names. */
const TITLE = 'Open Folder in Container';

/** What the command reads of the window and the editor, beside what Reopen in Container already uses. */
export interface OpenFolderPorts
  extends OpenCommandPorts, Pick<ReopenPorts, 'distroRefusal'> {
  window: {
    remoteName(): string | undefined;
    /** The window's `vscode-remote` authority, when it has one. */
    remoteAuthority(): string | undefined;
    folders(): ReadonlyArray<{scheme: string; fsPath: string}>;
    homeFolder(): string;
    /** Whether the window's workspace is trusted now. */
    isTrusted(): boolean;
    serializedFile: ReopenPorts['window']['serializedFile'];
  };
  /** Core's folder dialog: folders only, one, opened at `start`. */
  pickFolder(
    start: string,
  ): Promise<{scheme: string; fsPath: string} | undefined>;
}

/** The handler of the command over `ports`. A call made while another runs returns at once. */
export function openFolderInContainer(
  ports: OpenFolderPorts,
): () => Promise<void> {
  const {window, logger} = ports;
  const guard = invocationGuardOf(logger);

  /** The local folder the window shows: a container window's host folder, or a local window's only folder. */
  function ownFolder(): string | undefined {
    if (window.remoteName() === 'dev-container') {
      return hostFolderOfAuthority(window.remoteAuthority());
    }
    const [only, ...others] = window.folders();
    return window.remoteName() === undefined &&
      only?.scheme === 'file' &&
      others.length === 0
      ? only.fsPath
      : undefined;
  }

  async function attempt(pass: () => boolean): Promise<void> {
    if (!(await openPathAllowed(ports.gate, TITLE))) {
      return;
    }
    const own = ownFolder();
    // A local window's own folder is looked up in its WSL distro first, before any Docker check or folder pick.
    const refusal =
      own === undefined || window.remoteName() !== undefined
        ? undefined
        : await ports.distroRefusal(own);
    if (refusal !== undefined) {
      logger.error(`${TITLE} failed: ${refusal}`);
      throw new Error(refusal);
    }
    // A relative value is the window's own folder's file, which runs only once that folder is trusted.
    const base = window.isTrusted() ? own : undefined;
    const dockerFile = await checkedProgramOf(ports, base);
    if (dockerFile === undefined || !pass()) {
      return;
    }
    const picked = await ports.pickFolder(own ?? window.homeFolder());
    if (picked === undefined) {
      logger.info(`${TITLE} was cancelled`);
      return;
    }
    if (picked.scheme !== 'file') {
      logger.info(`${TITLE} needs a local folder`);
      return;
    }
    if (picked.fsPath === own && window.remoteName() === 'dev-container') {
      logger.info('the folder is already open in this container');
      return;
    }
    await reloadOnPath(ports, {
      title: TITLE,
      folder: picked.fsPath,
      dockerFile,
    });
  }

  return () => guard.invoke(TITLE, attempt);
}
