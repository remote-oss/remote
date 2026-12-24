/**
 * @fileoverview F-1005's Windows client row on Docker Desktop with its WSL integration on, with `dev.containers.executeInWSL`
 * (AC-24, the local window's half), card #5927.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  WRITTEN_FILE,
  configFileReading,
  expectedReading,
  readConnection,
} from '../windows/docker-credentials-windows-support.ts';

describe('Docker credentials on Docker Desktop with its WSL integration (F-1005, card #5927)', function () {
  this.timeout(900_000);

  it('F-1005 AC-24 (c5927-wsl-local-part): with executeInWSL true, reopening the folder in its container from a local window leaves `~/.docker` with `config.json`, a fresh helper, and a helper that answers as AC-15', async () => {
    const folder = devContainerFolder('c5927-wsl', {name: 'c5927-wsl'});
    await setUserSetting('dev.containers.executeInWSL', true);
    let name: string | undefined;
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId] = await devContainersOf(folder);
      if (containerId === undefined) {
        throw new Error('no container of the run is labelled for the folder');
      }
      deepStrictEqual(
        {
          file: await configFileReading(containerId),
          ...(await readConnection(name, containerId)),
        },
        {file: WRITTEN_FILE, ...expectedReading()},
      );
    } finally {
      await setUserSetting('dev.containers.executeInWSL', undefined);
      if (name !== undefined) {
        await closeWindow(name);
      }
      await removeContainers(folder);
    }
  });
});
