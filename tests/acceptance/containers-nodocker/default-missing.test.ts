/**
 * @fileoverview F-0201 AC-15 with no `docker` on the editor's PATH and default settings (card #3644): Reopen in
 * Container shows the missing-Docker dialog on every trigger, and Cancel closes it with the window local and nothing
 * made. Windows has its own dialog for an absent Docker (7.E10), so this row runs on Linux and macOS.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  dockerVolumes,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogKindOf,
  dialogOf,
  primaryButtonOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {dockerFolderOnPath, putDockerBack} from '../windows/docker-on-path.ts';

/** The missing-Docker dialog's message (S146). */
const MESSAGE = 'Docker version 17.12.0 or later required.';

describe('a window with no docker on its PATH and default settings (card #3644, F-0201 AC-15)', function () {
  this.timeout(600_000);

  it('F-0201 AC-15 (e15-default-missing): with no docker on the PATH, Reopen in Container shows the missing-Docker dialog with only "Check the license for details." on every trigger, and Cancel closes it with the window local and nothing made', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // The row's Given: the run's PATH, as the editor was started with it, holds no docker.
    const onPath = dockerFolderOnPath();
    // Said first, so that a PATH the editor took back from the user's shell (macOS and Linux resolve it when the editor
    // is not started from a command line) shows as the folder it holds, not as a dialog that never came.
    if (onPath !== undefined) {
      throw new Error(`the PATH of the window holds docker, in ${onPath}`);
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('e15-default-missing', {
      name: 'e15-default-missing',
    });
    const name = await openFolderWindow(folder);
    try {
      const volumes = await dockerVolumes();
      const shown = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        if (attempt === 0) {
          await waitForDialog(name);
          await answerDialog(name, 'Trust Folder & Continue');
        }
        await waitFor(
          `the missing-Docker dialog of ${name}`,
          async () => (await dialogOf(name))?.message === MESSAGE,
          60_000,
        );
        const dialog = await waitForDialog(name);
        shown.push({
          message: dialog.message,
          details: dialog.details,
          buttons: [...dialog.buttons],
          primary: await primaryButtonOf(name),
          kind: await dialogKindOf(name),
        });
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
      }
      const expected = {
        message: MESSAGE,
        details: 'Check the license for details.',
        buttons: coreButtons(['License', 'Cancel', 'Install']),
        primary: 'Install',
        kind: 'error',
      };
      deepStrictEqual(
        {
          onPath,
          shown,
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
          volumes: await dockerVolumes(),
        },
        {
          onPath: undefined,
          shown: [expected, expected],
          remoteName: null,
          containers: [],
          volumes,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
