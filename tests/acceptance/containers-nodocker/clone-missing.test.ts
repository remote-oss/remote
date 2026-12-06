/**
 * @fileoverview F-0704 AC-19 with no `docker` on the editor's PATH (card #4185): a clone into a volume starts no
 * bootstrap: no `vsc-volume-bootstrap` image is built and no bootstrap container runs. The clone command's own answer
 * is the missing-Docker dialog (F-0201 AC-15's), which Cancel closes. Windows has its own dialog for an absent Docker
 * (7.E10), so this row runs on Linux and macOS.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {closeWindow, startInWindow, windowState} from '../windows/harness.ts';
import {openMemoryWindow, setUserSetting} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';

const execFileAsync = promisify(execFile);

/** The missing-Docker dialog's message (S146). */
const MESSAGE = 'Docker version 17.12.0 or later required.';

/** The clone's own warning, which comes before the engine is checked, once for a profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The ids `docker` prints for `argv`, one per line. */
async function idsOf(...argv: string[]): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.split('\n').filter(line => line !== '');
}

/** What the engine holds of the bootstrap: the images of its tag and the containers that run from it, by id. */
async function bootstrapObjects(): Promise<string[][]> {
  return [
    await idsOf('images', '-q', '--no-trunc', 'vsc-volume-bootstrap'),
    await idsOf(
      'ps',
      '-a',
      '-q',
      '--filter',
      'ancestor=vsc-volume-bootstrap:latest',
    ),
  ];
}

describe('a clone into a volume with no docker on the PATH (card #4185, F-0704 AC-19)', function () {
  this.timeout(600_000);

  it('F-0704 AC-19 (c0704-no-docker-clone): the clone command builds no bootstrap image and starts no bootstrap container', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const before = await bootstrapObjects();
    const name = await openMemoryWindow();
    try {
      const onPath = await dockerFolderInWindow(name);
      await startInWindow(
        name,
        'remote-containers.openRepositoryInUniqueVolume',
      );
      let dialog = await waitForDialog(name, 120_000);
      if (dialog.message === CLONE_WARNING) {
        await answerDialog(name, 'Got It');
        dialog = await waitForDialog(name, 120_000);
      }
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {
          onPath,
          missing: dialog.message === MESSAGE,
          remoteName: (await windowState(name)).remoteName,
          objects: await bootstrapObjects(),
        },
        {onPath: undefined, missing: true, remoteName: null, objects: before},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
