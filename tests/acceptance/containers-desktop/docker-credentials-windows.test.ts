/**
 * @fileoverview F-1005's Windows client row on Docker Desktop with its WSL integration off (AC-23), card #5927.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  expectedReading,
  readConnection,
} from '../windows/docker-credentials-windows-support.ts';

describe('Docker credentials on a Windows client with Docker Desktop (F-1005, card #5927)', function () {
  this.timeout(900_000);

  it('F-1005 AC-23 (c5927-desktop): with no Docker configuration made, reopening the folder in its container from a plain local window leaves `~/.docker`, a fresh helper, and a helper that answers as AC-15', async () => {
    const folder = devContainerFolder('c5927-desktop', {
      name: 'c5927-desktop',
    });
    let name: string | undefined;
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId] = await devContainersOf(folder);
      if (containerId === undefined) {
        throw new Error('no container of the run is labelled for the folder');
      }
      const reading = await readConnection(name, containerId);
      deepStrictEqual(reading, expectedReading());
    } finally {
      if (name !== undefined) {
        await closeWindow(name);
      }
      await removeContainers(folder);
    }
  });
});
