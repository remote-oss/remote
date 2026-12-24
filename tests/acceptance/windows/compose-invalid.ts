/**
 * @fileoverview What a connect of a Compose folder whose project name is not valid comes to (F-0413 AC-57): the dialog it
 * ends in, how long that took, and what it left behind.
 */

import {
  closeWindow,
  containersLog,
  devContainersOf,
  reopenStarted,
} from './harness.ts';
import {openFolderWindow} from './folder-windows.ts';
import {waitForDialog} from './renderer.ts';
import {forbiddenShown} from './compose-forbidden.ts';
import {
  composeContainersOfRun,
  composeNetworks,
  derivedImageIds,
  FEW_SECONDS,
} from './compose-support.ts';

/** The generic dialog of a setup that fails (F-0410's). */
export const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** Opens `folder` and runs Reopen in Container: the details of the failure dialog (empty when none shows), whether it took more than a few seconds, the containers, networks and derived images the attempt made, and whether a forbidden text showed. */
export async function failedConnectOf(
  folder: string,
): Promise<[string, boolean, string[], boolean]> {
  const imagesBefore = await derivedImageIds();
  const window = await openFolderWindow(folder);
  try {
    const began = Date.now();
    const mark = containersLog().length;
    await reopenStarted(window);
    // A connect that goes on instead shows no dialog, which reads as empty details for the comparison to decide.
    const dialog = await waitForDialog(window, 90_000).catch(() => undefined);
    return [
      dialog?.details ?? '',
      Date.now() - began > FEW_SECONDS,
      [
        ...(await devContainersOf(folder)),
        ...(await composeContainersOfRun()),
        ...(await composeNetworks()),
        ...(await derivedImageIds()).filter(
          each => !imagesBefore.includes(each),
        ),
      ],
      await forbiddenShown(window, mark, dialog),
    ];
  } finally {
    await closeWindow(window).catch(() => undefined);
  }
}
