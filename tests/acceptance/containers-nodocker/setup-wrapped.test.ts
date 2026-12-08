/**
 * @fileoverview F-0201 AC-37's setup half with no `docker` on the editor's PATH (card #3798): the folder's own wrapper at
 * `tools/dk` runs every engine call of the setup, and none reaches a `docker` on the PATH, which the launch does not
 * have: a call that went there would fail and be logged as a missing program.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  closeWindow,
  containersLogSince,
  devContainerFolder,
  reopenInContainer,
  variable,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {folderWrapper, recordedCalls} from '../windows/folder-wrapper.ts';
import {
  dockerFolderInWindow,
  dockerProgram,
  putDockerBack,
} from '../windows/docker-on-path.ts';

/** The engine calls of a connect's setup, as the wrapper records their first words: the volume and the checks of the CLI, the container, the server. */
const SETUP_CALLS = [
  'volume create',
  'buildx version',
  'run --sig-proxy=false',
  'inspect --type',
  'exec -i',
];

describe('the setup of a window whose docker is the folder’s wrapper, with no docker on its PATH (card #3798, F-0201 AC-37)', function () {
  this.timeout(600_000);

  it('F-0201 AC-37 (c37-setup-wrapped-part): with tools/dk as the dockerPath and no docker on the PATH, the volume, the CLI’s queries, the container, its inspect and the server’s exec all go through the wrapper, and the log names no program that was not found', async function () {
    // Windows starts no script without a shell, so the recorded calls are proved on Linux and macOS
    // (reading-2828-dockerpath-windows).
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to clean up, and the folder's program is made from it.
    putDockerBack();
    const calls = path.join(variable('HARNESS_RUN_FOLDER'), 'c37-setup-calls');
    const folder = devContainerFolder('c37-setup-wrapped', {
      name: 'c37-setup-wrapped',
    });
    folderWrapper(folder, calls, dockerProgram());
    await setUserSetting('dev.containers.dockerPath', 'tools/dk');
    const name = await openFolderWindow(folder);
    try {
      // The row's Given, read in the window itself: its PATH holds no docker.
      const onPath = await dockerFolderInWindow(name);
      const reopened = reopenInContainer(name);
      await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      const trusted = containersLogSince(0).length;
      await reopened;
      const recorded = recordedCalls(calls);
      deepStrictEqual(
        {
          onPath,
          remoteName: (await windowState(name)).remoteName,
          missing: SETUP_CALLS.filter(
            call => !recorded.some(each => each.startsWith(call)),
          ),
          notFound: containersLogSince(trusted).filter(line =>
            /ENOENT|not found/i.test(line),
          ),
        },
        {
          onPath: undefined,
          remoteName: 'dev-container',
          missing: [],
          notFound: [],
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
