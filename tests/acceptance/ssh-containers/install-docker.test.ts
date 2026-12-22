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
  onHost,
  openWindow,
  startInWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogKindOf,
  dialogOf,
  noticesOnceSettled,
  notificationCentre,
  primaryButtonOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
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

/** F-0203's S138, the only text of the question a Windows client asks when its Docker CLI resolves. */
const ALREADY_INSTALLED =
  'Docker Desktop is already installed. Would you like to reinstall?';

describe('Install Docker in a window on an SSH host, from a Windows client (card #4963)', function () {
  this.timeout(600_000);

  before(function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
  });

  it('F-0203 AC-32 (c4963-ssh-window-windows): in a window on a Linux SSH host whose own docker does not resolve, a Windows client whose Docker CLI resolves is asked S138, the only text of a modal, with Reinstall primary and Cancel, before any download and before S155; Cancel ends the command with no notification, no page and no dialog, and the window stays on its host', async () => {
    installBrowser();
    await openWindow('harness', 'c4963-ssh-window');
    try {
      // The client's CLI is the one that decides: the host has none that resolves, so a question that read the host's
      // engine would not be asked.
      const hostDocker = (
        await onHost('sh', '-c', 'command -v docker || true')
      ).trim();
      const before = (await windowState('c4963-ssh-window')).remoteAuthority;
      await startInWindow('c4963-ssh-window', INSTALL_DOCKER);
      const question = await waitForDialog('c4963-ssh-window', 60_000);
      const asked = {
        // The modal's one text, whichever line of the dialog the editor puts it in.
        text: [question.message, question.details].filter(each => each !== ''),
        buttons: [...question.buttons],
        primary: await primaryButtonOf('c4963-ssh-window'),
        kind: await dialogKindOf('c4963-ssh-window'),
        // S155 would show as a progress notification, and the question comes first. The editor's own activation
        // progress can still show on a Windows client when the question comes, and is no notice of the command.
        notifications: await noticesOnceSettled('c4963-ssh-window'),
      };
      await answerDialog('c4963-ssh-window', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          hostDocker,
          asked,
          afterCancel: [
            await noticesOnceSettled('c4963-ssh-window'),
            openedUrls(),
            await dialogOf('c4963-ssh-window'),
            (await windowState('c4963-ssh-window')).remoteAuthority === before,
          ],
        },
        {
          hostDocker: '',
          asked: {
            text: [ALREADY_INSTALLED],
            buttons: coreButtons(['Cancel', 'Reinstall']),
            primary: 'Reinstall',
            kind: 'info',
            notifications: [],
          },
          afterCancel: [[], [], undefined, true],
        },
      );
    } finally {
      await closeWindow('c4963-ssh-window');
    }
  });
});
