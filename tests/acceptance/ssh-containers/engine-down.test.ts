/**
 * @fileoverview Explore a Volume in a window on an SSH host whose server was installed directly (card #4890,
 * ruling 2971): the host has no exec server, which the window's own connection refuses by design (ruling 2971), so the command
 * says so in a dialog with OK alone, and makes no window, no container and no volume. With the host's Docker down the
 * dialog is the one of the rows of `ssh-containers-engine/explore-volume.test.ts`.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  openWindowNames,
} from '../windows/harness.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.inspectVolume';
const NAME = 'c4890-refused';

describe('Explore a Volume in a window on an SSH host with no exec server (card #4890)', function () {
  this.timeout(600_000);

  it('ruling-2971-bootstrap-refusal (c4890-refused): the command in a window whose server was installed directly says the exec server is not available for the host, with OK alone, and opens nothing', async () => {
    await onHost('mkdir', '-p', `/home/harness/${NAME}`);
    await openWindow('harness', NAME);
    try {
      const windows = openWindowNames().toSorted();
      inWindow(NAME, COMMAND).catch(() => undefined);
      const shown = await waitForDialog(NAME);
      await answerDialog(NAME, 'OK');
      deepStrictEqual(
        [shown, openWindowNames().toSorted()],
        [
          {
            message:
              'Dev Containers could not use the remote host of this window.',
            details:
              'Could not establish connection to "harness": The exec server is not available for this host: there is no command-line program for its platform.',
            buttons: ['OK'],
          },
          windows,
        ],
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
    }
  });
});
