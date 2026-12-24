/**
 * @fileoverview C8, the presenter of a connect that failed: the dialog with Retry, Edit Locally and More Actions..., and the
 * quick pick More Actions... opens. It waits for the user, so the resolve stays open while the dialog
 * shows. A window with no place to download the server from keeps its own two-button dialog.
 */

import type {Failed, FailurePresenter} from 'lib-authority';
import type {Logger} from 'lib-log';
import {distroToShare, shareHostFor} from 'lib-wsl';
import type {DevContainerFolder, SerializedUri} from '../authority/payload.ts';
import type {FailedContainer} from '../connect/failures.ts';
import type {Translate} from './engine-dialogs.ts';
import {chosenButton, type ErrorButton, pickedItem} from './choose.ts';
import {
  type EditOuter,
  failureDialogOf,
  quickPickOf,
  type WindowKind,
} from './failure-dialog.ts';
import {sshEditKey} from '../open/pending-edit.ts';
import {reasonText} from './failure-strings.ts';

/** The page "Open Documentation" opens: when the dev container can't be set up. */
export const CONTAINERS_DOCUMENTATION =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#when-the-dev-container-cant-be-set-up';

/** The page "Learn More" opens when the container doesn't meet the server's requirements . */
export const CONTAINERS_REQUIREMENTS =
  'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md#requirements';

/** The page the "learn more" of the reopen notification opens: the extension's introduction. */
export const CONTAINERS_INTRODUCTION =
  'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md';

/** The section of that page on mount performance and container volumes, which the information about mount performance opens. */
export const MOUNT_PERFORMANCE_PAGE = `${CONTAINERS_INTRODUCTION}#mount-performance-and-container-volumes`;

/** The labels of the buttons of the dialog for a window with no place to download the server from. */
const SERVER_SOURCE_BUTTONS = {
  openSetting: 'Open Setting',
  cancel: 'Cancel',
} as const;

/** The setting whose address a missing server source asks the user to set. */
const DOWNLOAD_SETTING = 'remote.serverDownloadBaseUrl';

/** What the presenter shows and opens. */
export interface RecoveryPorts {
  /**
   * Shows the modal error. The editor adds a Cancel of its own unless a button is the close affordance, which Escape
   * chooses. Resolves with the chosen button's label, or undefined.
   */
  showError(
    message: string,
    detail: string,
    buttons: readonly ErrorButton[],
  ): PromiseLike<string | undefined>;
  /** Shows the quick pick; resolves with the chosen label, or undefined. */
  pick(
    placeholder: string,
    labels: readonly string[],
  ): PromiseLike<string | undefined>;
  /** Whether the file at `file` exists, asked of the editor's file system for the URI's own scheme. */
  fileExists(file: SerializedUri): PromiseLike<boolean>;
  /** Shows the log terminal without taking the focus. */
  revealLogUnfocused(): void;
  /** Writes the failed attempt's log to a file and gives its path; none when it could not be written. */
  writeAttemptLog(): PromiseLike<string | undefined>;
  /** Keeps the configuration file, and the attempt's log file when there is one, for the window that opens `folder` next. */
  keepEdit(
    folder: string,
    configFile: string,
    logFile: string | undefined,
  ): PromiseLike<void>;
  /** Reopens the folder on this machine, in this window. */
  openLocally(folder: string): PromiseLike<unknown>;
  /** Opens the folder `folder` of the SSH host or WSL distro reached through the outer authority `authority`, in this window. */
  openInOuter(authority: string, folder: string): PromiseLike<unknown>;
  reloadWindow(): PromiseLike<unknown>;
  /** Reloads this window into the recovery container of the volume it is a clone in, which shows the failed attempt's log `logFile` when there is one. */
  openRecoveryContainer(logFile: string | undefined): PromiseLike<unknown>;
  /** Closes the remote connection, leaving an empty local window, as core's own command does. */
  closeRemote(): PromiseLike<unknown>;
  openRecent(): PromiseLike<unknown>;
  /** Leaves the retry for the paused container `containerId`, which the connect after the reload takes once. */
  storePausedRetry(containerId: string): PromiseLike<void>;
  /** Runs the command that rebuilds the container: it leaves the rebuild intent and reloads the window. */
  rebuildContainer(): PromiseLike<unknown>;
  openExternal(address: string): PromiseLike<unknown>;
  openSetting(settingId: string): PromiseLike<unknown>;
  /** Runs `task` once the current call stack has unwound. */
  later(task: () => void): void;
  /** Tells that the dialog ended in More Actions..., so the window stays disconnected; Retry and Edit Locally don't. */
  disconnected(): void;
  logger: Logger;
}

/**
 * The presenter over `ports`; `target`, `failedContainer` and what kind of window it is are read each
 * time something is shown.
 */
export function recoveryPresenterOf(
  ports: RecoveryPorts,
  target: () => DevContainerFolder | undefined,
  failedContainer: () => FailedContainer | undefined,
  translate: Translate,
  windowKind: () => WindowKind,
  outer: () => EditOuter | undefined,
): FailurePresenter {
  /** The log file of the attempt whose dialog shows now. */
  let attemptFile: string | undefined;

  /** Keeps `configFile` for the next window of the folder `key` names; a failed keep is only logged. */
  async function keepEdit(key: string, configFile: string): Promise<void> {
    try {
      await ports.keepEdit(key, configFile, attemptFile);
    } catch (caught) {
      ports.logger.warn(
        `the configuration file could not be kept for the next window: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
  }

  /**
   * Keeps the configuration file for the next window, then reopens the folder here: for a window reached through a WSL
   * distro, through the distro's share on this machine.
   */
  async function editLocally(folder: DevContainerFolder): Promise<void> {
    const reached = outer();
    function share(linuxPath: string): string {
      return reached?.kind === 'wsl'
        ? distroToShare(reached.distro, linuxPath, shareHostFor(undefined))
        : linuxPath;
    }
    await keepEdit(
      share(folder.hostPath),
      reached?.kind === 'wsl'
        ? share(folder.configFile.path)
        : (folder.configFile.fsPath ?? folder.configFile.path),
    );
    await ports.openLocally(share(folder.hostPath));
  }

  /** Keeps the configuration file for the window of the folder on the SSH host or WSL distro, then reopens the folder there. */
  async function editInOuter(
    folder: DevContainerFolder,
    authority: string,
  ): Promise<void> {
    await keepEdit(
      sshEditKey(authority, folder.hostPath),
      folder.configFile.path,
    );
    await ports.openInOuter(authority, folder.hostPath);
  }

  /** Leaves the retry for a paused container before the reload; a failed store is only logged. */
  async function keepPausedRetry(): Promise<void> {
    const failed = failedContainer();
    if (failed?.paused !== true) {
      return;
    }
    try {
      await ports.storePausedRetry(failed.containerId);
    } catch (caught) {
      ports.logger.warn(
        `the retry of the paused container could not be kept: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }
  }

  /** The quick pick of More Actions...; Open Documentation shows it again. */
  async function showQuickPick(): Promise<void> {
    const folder = target();
    const pick = quickPickOf(
      folder,
      failedContainer() !== undefined &&
        (folder === undefined || (await ports.fileExists(folder.configFile))),
      translate,
      windowKind(),
      outer(),
    );
    const item = await pickedItem(ports, pick);
    if (item?.action === 'reload') {
      await ports.reloadWindow();
    } else if (item?.action === 'rebuild') {
      await ports.rebuildContainer();
    } else if (item?.action === 'editLocally') {
      await editLocally(item.folder);
    } else if (item?.action === 'editInSsh' || item?.action === 'editInWsl') {
      await editInOuter(item.folder, item.authority);
    } else if (item?.action === 'openRecent') {
      await ports.openRecent();
    } else if (item?.action === 'recovery') {
      await ports.openRecoveryContainer(attemptFile);
    } else if (item?.action === 'openRepository') {
      ports.logger.info('Open Repository opens nothing further');
    } else if (item?.action === 'openDocumentation') {
      await ports.openExternal(CONTAINERS_DOCUMENTATION);
      await showQuickPick();
    }
  }

  async function presentNoServerSource(failed: Failed): Promise<'handled'> {
    const open = translate(SERVER_SOURCE_BUTTONS.openSetting);
    const chosen = await ports.showError(
      '',
      reasonText(failed.reason, translate),
      [
        {title: open},
        {
          title: translate(SERVER_SOURCE_BUTTONS.cancel),
          isCloseAffordance: true,
        },
      ],
    );
    if (chosen === open) {
      await ports.openSetting(DOWNLOAD_SETTING);
    }
    return 'handled';
  }

  return {
    present: async failed => {
      if (failed.kind === 'noServerSource') {
        return presentNoServerSource(failed);
      }
      const folder = target();
      try {
        attemptFile = await ports.writeAttemptLog();
      } catch (caught) {
        attemptFile = undefined;
        ports.logger.warn(
          `the log of the attempt could not be written: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
      }
      ports.revealLogUnfocused();
      const dialog = failureDialogOf(
        failed,
        folder,
        translate,
        windowKind(),
        outer(),
      );
      // Escape chooses the close affordance, More Actions..., which the editor gives back as the choice.
      const button = await chosenButton(
        ports,
        dialog.message,
        dialog.detail,
        dialog.buttons,
      );
      if (button?.action === 'retry') {
        await keepPausedRetry();
        return 'reload';
      }
      if (button?.action === 'editLocally') {
        await editLocally(button.folder);
      } else if (
        button?.action === 'editInSsh' ||
        button?.action === 'editInWsl'
      ) {
        await editInOuter(button.folder, button.authority);
      } else if (button?.action === 'closeRemote') {
        // The host closes the remote and leaves the resolve pending, so that no "Disconnected" state shows.
        return 'closeRemote';
      } else if (button?.action === 'recovery') {
        await ports.openRecoveryContainer(attemptFile);
      } else if (button?.action === 'learnMore') {
        await ports.openExternal(button.address ?? CONTAINERS_REQUIREMENTS);
        ports.disconnected();
        ports.later(() => void showQuickPick());
      } else {
        ports.disconnected();
        ports.later(() => void showQuickPick());
      }
      return 'handled';
    },
  };
}
