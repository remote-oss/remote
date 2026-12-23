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
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';

/** The missing-Docker dialog's message (S146). */
const MESSAGE = 'Docker version 17.12.0 or later required.';

/** The page License opens: the vendor's own. */
const LICENCE_PAGE =
  'https://www.docker.com/legal/docker-subscription-service-agreement/';

describe('a window with no docker on its PATH and default settings (card #3644, F-0201 AC-15)', function () {
  this.timeout(600_000);

  it('F-0201 AC-15, F-0203 AC-15 (e15-default-missing): with no docker on the PATH, Reopen in Container shows the missing-Docker dialog with only "Check the license for details." on every trigger, and Cancel closes it with the window local and nothing made, and License opens the vendor’s license page', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    installBrowser();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('e15-default-missing', {
      name: 'e15-default-missing',
    });
    const name = await openFolderWindow(folder);
    try {
      // The row's Given, read in the window itself and said first, so that a PATH that holds docker shows as the folder
      // it holds, not as a dialog that never came.
      const onPath = await dockerFolderInWindow(name);
      if (onPath !== undefined) {
        throw new Error(`the PATH of the window holds docker, in ${onPath}`);
      }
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
      const addresses = openedUrls().length;
      const licensing = inWindow(name, 'remote-containers.reopenInContainer');
      licensing.catch(() => undefined);
      await waitFor(
        `the missing-Docker dialog of ${name}`,
        async () => (await dialogOf(name))?.message === MESSAGE,
        60_000,
      );
      await answerDialog(name, 'License');
      await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor(
        'the license page to be opened',
        () => Promise.resolve(openedUrls().length > addresses),
        30_000,
      );
      await licensing.catch(() => undefined);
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
          licence: openedUrls().slice(addresses),
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
          volumes: await dockerVolumes(),
        },
        {
          onPath: undefined,
          shown: [expected, expected],
          licence: [LICENCE_PAGE],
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
