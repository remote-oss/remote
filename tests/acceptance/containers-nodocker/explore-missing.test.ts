/**
 * @fileoverview F-0705 AC-24 on Linux (card containers-155, #1977): with no `docker` on the editor's PATH and default
 * settings, Explore a Volume in a Dev Container shows the missing-Docker dialog, and Cancel leaves nothing made.
 * Windows has its own dialog for an absent Docker (7.E10), so this row runs on Linux and macOS.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  dockerVolumes,
  startInWindow,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  quickPickOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';

/** The missing-Docker dialog's message (S146). */
const MESSAGE = 'Docker version 17.12.0 or later required.';

describe('Explore a Volume in a Dev Container with no docker on the PATH (card containers-155)', function () {
  this.timeout(600_000);

  it('F-0705 AC-24 (c155-no-docker): with no docker on the PATH the command shows the missing-Docker dialog with only "Check the license for details.", and Cancel leaves no picker, notification, window, container or volume of its own', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('c155-no-docker', {
      name: 'c155-no-docker',
    });
    const name = await openFolderWindow(folder);
    try {
      const onPath = await dockerFolderInWindow(name);
      if (onPath !== undefined) {
        throw new Error(`the PATH of the window holds docker, in ${onPath}`);
      }
      const volumes = await dockerVolumes();
      const windows = windowNames();
      const running = startInWindow(name, 'remote-containers.inspectVolume');
      running.catch(() => undefined);
      await waitFor(
        `the missing-Docker dialog of ${name}`,
        async () => (await dialogOf(name))?.message === MESSAGE,
        60_000,
      );
      const dialog = await waitForDialog(name);
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons],
      };
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          shown,
          picker: await quickPickOf(name),
          // Core's prompt that the folder holds a configuration is the opening of the folder's, not the command's.
          notifications: (await notifications(name)).filter(
            text => !text.startsWith('Folder contains a Dev Container'),
          ),
          dialog: await dialogOf(name),
          windows: windowNames(),
          volumes: await dockerVolumes(),
        },
        {
          shown: {
            message: MESSAGE,
            details: 'Check the license for details.',
            buttons: coreButtons(['License', 'Cancel', 'Install']),
          },
          picker: undefined,
          notifications: [],
          dialog: undefined,
          windows,
          volumes,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
