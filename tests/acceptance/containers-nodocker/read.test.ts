/**
 * @fileoverview F-0201 AC-55 with no `docker` on the editor's PATH (card containers-147): a relative `dockerPath` is a
 * file of the folder, which nothing runs before the folder is trusted, and a window whose read of the configuration
 * comes before that still connects once the folder is trusted.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  closeWindow,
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
import {folderProgram, recordedCalls} from '../windows/folder-wrapper.ts';
import {
  dockerFolder,
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';

/**
 * Whether the run's host can record the calls of the folder's program: Windows starts no script without a shell, so
 * its program is a copy of docker.exe, which records nothing (reading-2828-dockerpath-windows).
 */
const RECORDS_CALLS = process.platform !== 'win32';

/** What a row compares in place of the recorded calls on Windows: they are proved on Linux and macOS. */
const NOT_RECORDED = 'recorded on Linux and macOS only';

/** What a window on a folder whose `dockerPath` is `setting` (the folder's wrapper, relative or absolute) shows. */
async function connectedWith(
  label: string,
  setting: 'relative' | 'absolute',
): Promise<{
  onPath: string | undefined;
  whileAsking: string[] | string;
  remoteName: string | null;
  wrapped: boolean | string;
}> {
  // This process needs the folder for its own clean-up, and the folder's program is made from it.
  putDockerBack();
  const calls = path.join(variable('HARNESS_RUN_FOLDER'), `${label}-calls`);
  const folder = devContainerFolder(label, {name: label});
  const program = folderProgram(
    folder,
    calls,
    process.platform,
    dockerFolder(),
  );
  await setUserSetting(
    'dev.containers.dockerPath',
    setting === 'relative' ? program : path.join(folder, program),
  );
  const name = await openFolderWindow(folder);
  try {
    // The row's Given, read in the window itself: its PATH holds no docker.
    const onPath = await dockerFolderInWindow(name);
    const reopened = reopenInContainer(name);
    await waitForDialog(name);
    const whileAsking = RECORDS_CALLS ? recordedCalls(calls) : NOT_RECORDED;
    await answerDialog(name, 'Trust Folder & Continue');
    await reopened;
    return {
      onPath,
      whileAsking,
      remoteName: (await windowState(name)).remoteName,
      wrapped: RECORDS_CALLS
        ? recordedCalls(calls).some(call => call.startsWith('version'))
        : NOT_RECORDED,
    };
  } finally {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder).catch(() => undefined);
  }
}

describe('a window with no docker on its PATH (card containers-147, F-0201 AC-55)', function () {
  this.timeout(600_000);

  it('F-0201 AC-55 (c147-nodocker): with no docker on the PATH, a relative dockerPath runs nothing before the folder is trusted, and after Trust Folder & Continue the window connects', async () => {
    deepStrictEqual(await connectedWith('c147-relative', 'relative'), {
      onPath: undefined,
      whileAsking: RECORDS_CALLS ? [] : NOT_RECORDED,
      remoteName: 'dev-container',
      wrapped: RECORDS_CALLS ? true : NOT_RECORDED,
    });
  });

  it('F-0201 AC-55 (c147-nodocker-absolute): the same with the absolute path of the program connects too, which is what the relative case is measured against', async () => {
    const seen = await connectedWith('c147-absolute', 'absolute');
    deepStrictEqual(
      [seen.onPath, seen.remoteName, seen.wrapped],
      [undefined, 'dev-container', RECORDS_CALLS ? true : NOT_RECORDED],
    );
  });
});
