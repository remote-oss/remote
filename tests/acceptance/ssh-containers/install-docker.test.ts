/**
 * @fileoverview "Dev Containers: Install Docker" in a window on an SSH host (card containers-201, F-0203 AC-27): given
 * a Linux client, the command opens Docker's install page and nothing else. The extension runs on the client's side, so
 * the platform that decides is the client's: on a Windows client the command runs as it does in a local window (F-0203
 * 6.3, and its reinstall question when the Docker CLI resolves), and the row does not run there.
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

  before(function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
  });

  it('F-0203 AC-27 (c201-ssh-window): on a Linux client, in a window on a Linux SSH host the command opens Docker’s install page once and nothing else, and the window stays on its host', async () => {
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
