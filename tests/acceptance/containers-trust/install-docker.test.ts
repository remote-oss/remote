/**
 * @fileoverview "Dev Containers: Install Docker" in a folder that is not trusted (card containers-201, F-0203 AC-1,
 * AC-10): the Command Palette lists it, and running it opens Docker's install page as in a trusted folder, with no trust
 * question of the extension's. The row runs on Linux only: on Windows and macOS the command downloads an installer.
 */

import {deepStrictEqual} from 'node:assert';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  editorProduct,
  isTrusted,
  startInWindow,
  waitFor,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  pressEscape,
  waitForDialog,
} from '../windows/renderer.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The command, and the page of Docker's engine install it opens on Linux. */
const INSTALL_DOCKER = 'remote-containers.installDocker';
const INSTALL_PAGE = 'https://docs.docker.com/engine/install/';

/** What the editor asks before it opens an address on a site it does not trust yet, which is core's own question. */
const EXTERNAL_SITE = `Do you want ${editorProduct().nameLong} to open the external website?`;

/** The start of the notification that a folder with a configuration shows, which is not this command's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

describe('Install Docker in an untrusted folder (card containers-201)', function () {
  this.timeout(300_000);

  before(function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
  });

  it('F-0203 AC-1, AC-10 (c201-untrusted): in a folder that is not trusted the Command Palette lists the command, and running it opens Docker’s install page with no trust question', async () => {
    installBrowser();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const name = await openFolderWindow(
      devContainerFolder('c201-untrusted', {name: 'Untrusted'}),
    );
    try {
      const trusted = await isTrusted(name);
      const listed = (
        await paletteItems(name, 'Dev Containers: Install Docker')
      ).filter(label => label === 'Dev Containers: Install Docker');
      await pressEscape(name);
      await startInWindow(name, INSTALL_DOCKER);
      const question = await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor('the link', () => openedUrls().length >= 1, 30_000);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          trusted,
          listed,
          question.message.startsWith(EXTERNAL_SITE),
          openedUrls(),
          (await notifications(name)).filter(
            text => !text.startsWith(REOPEN_NOTIFICATION),
          ),
          await dialogOf(name),
        ],
        [
          false,
          ['Dev Containers: Install Docker'],
          true,
          [INSTALL_PAGE],
          [],
          undefined,
        ],
      );
    } finally {
      await closeWindow(name);
    }
  });
});
