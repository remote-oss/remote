/**
 * @fileoverview F-0201 AC-14 with Docker Engine only inside a WSL distro (#4954): the window has no `docker.exe` on its
 * PATH and no DOCKER_HOST while the distro's engine answers, and with default settings Reopen in Container offers Docker
 * in WSL (7.E10); Cancel closes it with the window local and nothing made in the distro.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  environmentOf,
  inWindow,
  windowState,
} from '../windows/harness.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {distroContainersOf, inDistro} from '../windows/distro-engine.ts';
import {dockerFolderInWindow} from '../windows/docker-on-path.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialogReading} from '../windows/renderer.ts';

describe('Dev Containers on a Windows client whose only engine is in a WSL distro (#4954, F-0201 AC-14)', function () {
  this.timeout(600_000);

  it('F-0201 AC-14 (c4902-distro-only-default): with no docker.exe on the PATH and no DOCKER_HOST, the engine answering in the distro and default settings, Reopen in Container offers Docker in WSL, and Cancel closes it with the window local and nothing made in the distro', async () => {
    const folder = devContainerFolder('c4902-distro-only-default', {
      name: 'c4902-distro-only-default',
    });
    const name = await openFolderWindow(folder);
    try {
      // The row's Given, read in the window itself and in the distro and said first, so that a Windows side that still
      // reaches Docker shows as what it reaches, not as a dialog that never came.
      const given = {
        onPath: await dockerFolderInWindow(name),
        dockerHost: await environmentOf(name, 'DOCKER_HOST'),
        distroEngine: await inDistro('version', '--format', '{{.Server.Os}}'),
      };
      if (
        given.onPath !== undefined ||
        given.dockerHost !== null ||
        given.distroEngine !== 'linux'
      ) {
        throw new Error(
          `the window reaches Docker on the Windows side, or the distro's engine does not answer: ${JSON.stringify(given)}`,
        );
      }
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialog = await waitForDialogReading(name, 60_000);
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          dialog,
          remoteName: (await windowState(name)).remoteName,
          containers: await distroContainersOf(folder),
        },
        {
          dialog: missingDockerReading('docker'),
          remoteName: null,
          containers: '',
        },
      );
    } finally {
      await closeWindow(name);
    }
  });
});
