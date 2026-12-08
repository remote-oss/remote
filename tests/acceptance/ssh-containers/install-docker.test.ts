/**
 * @fileoverview "Dev Containers: Install Docker" in a window on an SSH host (card containers-201, F-0203 AC-27): the
 * host is a Linux one, so the command opens Docker's install page on the client and nothing else.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  editorProduct,
  openWindow,
  startInWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  notificationCentre,
  waitForDialog,
} from '../windows/renderer.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The command, and the page of Docker's engine install it opens on Linux. */
const INSTALL_DOCKER = 'remote-containers.installDocker';
const INSTALL_PAGE = 'https://docs.docker.com/engine/install/';

/** What the editor asks before it opens an address on a site it does not trust yet, which is core's own question. */
const EXTERNAL_SITE = `Do you want ${editorProduct().nameLong} to open the external website?`;

describe('Install Docker in a window on an SSH host (card containers-201)', function () {
  this.timeout(600_000);

  it('F-0203 AC-27 (c201-ssh-window): in a window on a Linux SSH host the command opens Docker’s install page once and nothing else, and the window stays on its host', async () => {
    installBrowser();
    await openWindow('harness', 'c201-ssh-window');
    try {
      const before = (await windowState('c201-ssh-window')).remoteAuthority;
      await startInWindow('c201-ssh-window', INSTALL_DOCKER);
      const question = await waitForDialog('c201-ssh-window', 60_000);
      await answerDialog('c201-ssh-window', 'Open');
      await waitFor('the link', () => openedUrls().length >= 1, 30_000);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          question.message.startsWith(EXTERNAL_SITE),
          openedUrls(),
          await notificationCentre('c201-ssh-window'),
          await dialogOf('c201-ssh-window'),
          (await windowState('c201-ssh-window')).remoteAuthority === before,
        ],
        [true, [INSTALL_PAGE], [], undefined, true],
      );
    } finally {
      await closeWindow('c201-ssh-window');
    }
  });
});
