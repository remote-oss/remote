/**
 * @fileoverview Explore a Volume in a window on an SSH host while Docker is unreachable (card #3991, F-0705 AC-16b):
 * the dialog is the one of a window that already has a remote, with Retry, Close Remote and More Actions... and no
 * Cancel, and Retry shows it again while the daemon is still down.
 */

import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  variable,
} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {answerDialog, pressEscape, waitForDialog} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.inspectVolume';
const NAME = 'c3991-remote-down';

/** A `docker` for `dev.containers.dockerPath` that says the daemon is not there. */
function daemonDownProgram(): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), NAME);
  mkdirSync(folder, {recursive: true});
  const program = path.join(folder, 'docker');
  writeFileSync(
    program,
    `#!/bin/sh
echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2
exit 1
`,
  );
  chmodSync(program, 0o755);
  return program;
}

describe('Explore a Volume in a window on an SSH host with Docker down (card #3991)', function () {
  this.timeout(600_000);

  it('F-0705 AC-16b (c3991-remote-down): the dialog offers Retry, Close Remote and More Actions... and no Cancel, and Retry shows it again', async () => {
    const program = daemonDownProgram();
    await onHost('mkdir', '-p', `/home/harness/${NAME}`);
    await setUserSetting('dev.containers.dockerPath', program);
    await openWindow('harness', NAME);
    try {
      inWindow(NAME, COMMAND).catch(() => undefined);
      const first = await waitForDialog(NAME);
      await answerDialog(NAME, 'Retry');
      const again = await waitForDialog(NAME);
      await pressEscape(NAME);
      deepStrictEqual(
        [first, again],
        Array.from({length: 2}, () => ({
          message: '',
          details:
            'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.',
          buttons: ['Retry', 'Close Remote', 'More Actions...'],
        })),
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await setUserSetting('dev.containers.dockerPath', undefined);
      rmSync(path.dirname(program), {recursive: true, force: true});
    }
  });
});
