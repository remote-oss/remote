/**
 * @fileoverview The Reopen in Container command and its rebuild variants, for a local window with one folder or a saved
 * workspace and for a Remote - SSH window with one folder or a saved workspace: it checks the trust and the engine and
 * has a configuration chosen and read, all before the reload, and reloads the same window on a dev-container authority
 * at the folder, or the workspace file, the container will show. It never creates or starts a container; the resolve
 * does.
 */

import {externalSourcesApply} from '../config/external-sources.ts';
import path from 'node:path';
import {executableOf, fileOf} from '../engine/executable.ts';
import {openPathAllowed} from './open-gate.ts';
import {chooseOrAuthor} from './author-first.ts';
import type {RebuildOptions} from './rebuild-intent.ts';
import {invocationGuardOf} from './invocation-guard.ts';
import {reloadIntoContainer} from './reload.ts';
import type {ReopenPorts} from './reopen-ports.ts';
import {
  untitledWorkspaceRefusal,
  workspaceFoldersAccepted,
} from './workspace-folders.ts';

/** The English text of the modal a window whose remote host gave no exec server gets. */
export const HOST_TEMPLATES = {
  refused: 'Dev Containers could not use the remote host of this window.',
} as const;

/** What the command reopens: a folder, or a saved workspace by the folder that holds its file and the file's path in it. */
interface Target {
  folder: string;
  /** The `.code-workspace` file's path relative to `folder`, with `/` separators; none for a folder. */
  workspaceFile?: string;
}

/** The title of the command that runs: Reopen in Container, or one of its two rebuild variants. */
function titleOf(rebuild: RebuildOptions | undefined): string {
  if (rebuild === undefined) {
    return 'Reopen in Container';
  }
  return rebuild.buildNoCache
    ? 'Rebuild Without Cache and Reopen in Container'
    : 'Rebuild and Reopen in Container';
}

/** The id of the command that runs: Reopen in Container, or one of its two rebuild variants. */
function commandIdOf(rebuild: RebuildOptions | undefined): string {
  if (rebuild === undefined) {
    return 'remote-containers.reopenInContainer';
  }
  return rebuild.buildNoCache
    ? 'remote-containers.rebuildNoCacheAndReopenInContainer'
    : 'remote-containers.rebuildAndReopenInContainer';
}

/**
 * The handlers of the command over `ports`: the one it gives for `rebuild` is that rebuild variant, which leaves the
 * intent for the resolve right before the reload. The handlers share one flag, so a call made while any of them runs
 * returns at once.
 */
export function reopenHandlersOf(
  ports: ReopenPorts,
): (rebuild?: RebuildOptions) => () => Promise<void> {
  const {window, logger} = ports;
  const guard = invocationGuardOf(logger);

  /**
   * What to reopen in this window: its one `file` folder; or, in a saved workspace, whatever its roots, the folder of
   * the workspace file and the file in it, which on a remote window is the host's. An untitled workspace that has no
   * single on-disk folder holding all its roots is told to save first; one with a single on-disk root takes the
   * folder route on that root. Any other window gets nothing.
   */
  async function targetToReopen(title: string): Promise<Target | undefined> {
    const folders = window.folders();
    const [only] = folders;
    const workspaceFile = window.workspaceFile();
    if (window.remoteName() !== undefined) {
      if (workspaceFile?.scheme === 'vscode-remote') {
        return {
          folder: path.posix.dirname(workspaceFile.path),
          workspaceFile: path.posix.basename(workspaceFile.path),
        };
      }
      if (
        only?.scheme === 'vscode-remote' &&
        folders.length === 1 &&
        workspaceFile === undefined
      ) {
        return {folder: only.path};
      }
      logger.info(`${title} does nothing in this window`);
      return undefined;
    }
    if (workspaceFile?.scheme === 'file') {
      const folder = path.dirname(workspaceFile.fsPath);
      return {
        folder,
        workspaceFile: path
          .relative(folder, workspaceFile.fsPath)
          .split(path.sep)
          .join('/'),
      };
    }
    if (workspaceFile?.scheme === 'untitled') {
      if (folders.length > 1 || only?.scheme !== 'file') {
        await untitledWorkspaceRefusal(ports);
        return undefined;
      }
    }
    if (
      (workspaceFile === undefined || workspaceFile.scheme === 'untitled') &&
      folders.length === 1 &&
      only?.scheme === 'file'
    ) {
      return {folder: only.fsPath};
    }
    logger.info(`${title} does nothing in this window`);
    return undefined;
  }

  async function attempt(
    title: string,
    rebuild: RebuildOptions | undefined,
    pass: () => boolean,
  ): Promise<void> {
    if (!(await openPathAllowed(ports.gate, title))) {
      return;
    }
    if (!window.admits(commandIdOf(rebuild))) {
      logger.info(`${title} does nothing in this window`);
      return;
    }
    const retry = rebuild === undefined ? window.recoveryRetry() : undefined;
    if (retry !== undefined) {
      logger.info(
        `${title} builds the volume's dev container again from its working tree`,
      );
      await ports.shutdown.leave();
      await window.reopenAt(retry);
      return;
    }
    // The window's host is reached before anything else, so a refusal leaves the window as it was.
    const remoteName = window.remoteName();
    const hostRouted =
      remoteName === undefined || remoteName === 'wsl'
        ? undefined
        : await ports.hostRoute();
    const routed =
      remoteName === 'wsl' ? await ports.distroRoute() : hostRouted;
    if (routed?.kind === 'refused') {
      await ports.dialogs.showError(
        ports.translate(HOST_TEMPLATES.refused),
        routed.reason,
        [],
      );
      return;
    }
    const active = routed === undefined ? ports : routed.ports;
    const target = await targetToReopen(title);
    if (
      target === undefined ||
      (await active.ensureTrusted(title)) !== 'trusted'
    ) {
      return;
    }
    const {folder} = target;
    if (
      target.workspaceFile !== undefined &&
      !(await workspaceFoldersAccepted(
        active,
        (remoteName === undefined ? ports.clientPath : path.posix).join(
          folder,
          target.workspaceFile,
        ),
      ))
    ) {
      return;
    }
    // The command fails at its first WSL step, before any Docker check; the palette shows the rejection itself.
    const refusal =
      routed === undefined ? await ports.distroRefusal(folder) : undefined;
    if (refusal !== undefined) {
      logger.error(`${title} failed: ${refusal}`);
      throw new Error(refusal);
    }
    const executable = executableOf(
      active.settings.dockerPath(),
      folder,
      active.platformOf(folder),
    );
    const {choice, progress} = await chooseOrAuthor(
      active,
      async (base, dialogs, cancellation) => {
        const checked = await active.engine.firstCheck(
          base,
          dialogs,
          cancellation,
        );
        return checked === 'proceed' && !pass() ? 'stopped' : checked;
      },
      {
        title,
        folder,
        dockerPath: fileOf(executable),
        external: externalSourcesApply(window.folders().length),
        hostRequirements: {
          stage: 'merged',
          ports: active.requirements,
          base: folder,
        },
      },
    );
    let reloaded = false;
    try {
      if (choice.kind !== 'chosen') {
        return;
      }
      reloaded = await reloadIntoContainer(active, {
        title,
        target: 'current',
        folder,
        ...(hostRouted?.kind === 'routed' ? {outer: hostRouted.outer} : {}),
        ...(target.workspaceFile === undefined
          ? {}
          : {workspaceFile: target.workspaceFile}),
        dockerFile: fileOf(executable),
        chosen: choice,
        progress,
        ...(rebuild === undefined
          ? {}
          : {
              rebuild: {options: rebuild, intents: active.intents},
            }),
      });
    } finally {
      progress.close();
      if (!reloaded) {
        await active.shutdown.releaseHandOver();
      }
    }
  }

  return rebuild => {
    const title = titleOf(rebuild);
    return () => guard.invoke(title, pass => attempt(title, rebuild, pass));
  };
}
