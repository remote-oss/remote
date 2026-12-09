/**
 * @fileoverview F-0201 AC-14 and F-0404 AC-26 with Docker entirely absent from a Windows client (#4954, #5158): with no
 * `docker.exe` on the editor's PATH and default settings, Reopen in Container in a folder trusted for it (7.E10), and
 * Open Workspace in Container before its file dialog, offer Docker in WSL, and Cancel closes it with the window local
 * and nothing made. Other clients have their own dialog for an absent Docker (AC-15), so these rows run on Windows.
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
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  folderDialogOpen,
  notificationCentre,
  waitForDialog,
  waitForDialogReading,
  windowTitle,
} from '../windows/renderer.ts';

describe('a Windows client with no Docker at all and default settings (#4954, F-0201 AC-14)', function () {
  this.timeout(600_000);

  it('F-0201 AC-14 (c4902-no-docker-windows): with no docker.exe on the PATH, Reopen in Container in a folder trusted for it offers Docker in WSL, and Cancel closes it with the window local and nothing made', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('c4902-no-docker-windows', {
      name: 'c4902-no-docker-windows',
    });
    const name = await openFolderWindow(folder);
    try {
      // The row's Given, read in the window itself and said first, so that a PATH that holds docker.exe shows as the
      // folder it holds, not as a dialog that never came.
      const onPath = await dockerFolderInWindow(name);
      if (onPath !== undefined) {
        throw new Error(`the PATH of the window holds docker, in ${onPath}`);
      }
      const volumes = await dockerVolumes();
      const expected = missingDockerReading('docker');
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      await waitFor(
        `the offer of Docker in WSL in ${name}`,
        async () => (await dialogOf(name))?.message === expected.message,
        60_000,
      );
      const dialog = await waitForDialogReading(name);
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          dialog,
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
          volumes: await dockerVolumes(),
        },
        {dialog: expected, remoteName: null, containers: [], volumes},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0404 AC-26 (c3256-no-docker-windows): with no docker.exe on the PATH and default settings, Open Workspace in Container offers Docker in WSL before any file dialog, and Cancel leaves the window as it was', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('c3256-no-docker-windows', {
      name: 'c3256-no-docker-windows',
    });
    const name = await openFolderWindow(folder);
    try {
      const onPath = await dockerFolderInWindow(name);
      if (onPath !== undefined) {
        throw new Error(`the PATH of the window holds docker, in ${onPath}`);
      }
      // A window still settling its title is read after a pause; a failure shows both titles.
      await new Promise(resolve => setTimeout(resolve, 5_000));
      const title = await windowTitle(name);
      const volumes = await dockerVolumes();
      const expected = missingDockerReading('docker');
      const noticesBefore = await notificationCentre(name);
      const outcome = inWindow(name, 'remote-containers.openWorkspace').then(
        () => 'resolved',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
      await waitFor(
        `the offer of Docker in WSL in ${name}`,
        async () => (await dialogOf(name))?.message === expected.message,
        60_000,
      );
      const fileDialogBefore = await folderDialogOpen(name);
      const dialog = await waitForDialogReading(name);
      await answerDialog(name, 'Cancel');
      const finished = await outcome;
      await new Promise(resolve => setTimeout(resolve, 3_000));
      deepStrictEqual(
        {
          dialog,
          finished,
          fileDialogBefore,
          fileDialogAfter: await folderDialogOpen(name),
          after: await dialogOf(name),
          notices: await notificationCentre(name),
          title: await windowTitle(name),
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
          volumes: await dockerVolumes(),
        },
        {
          dialog: expected,
          finished: 'resolved',
          fileDialogBefore: false,
          fileDialogAfter: false,
          after: undefined,
          notices: noticesBefore,
          title,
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
