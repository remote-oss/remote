/**
 * @fileoverview Trusting a folder in place from a command started in Restricted Mode (F-0207 AC-17, card #5331): a
 * folder whose only configuration is a root dotless `devcontainer.json` goes on into the wizard and creates no
 * container, and a folder with the root dotfile goes on into the container.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainersOf,
  isTrusted,
  reopenInContainer,
  startInWindow,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {WORKSPACE_ROW, USER_DATA_ROW} from '../windows/authoring-support.ts';
import {
  folderWith,
  wizardPickAfter,
  wizardPickShown,
} from '../windows/dotless-support.ts';

/** The command "Reopen in Container". */
const REOPEN_IN_CONTAINER = 'remote-containers.reopenInContainer';

/** The wizard's location pick with its two rows. */
const WIZARD = {
  title: 'Add Dev Container Configuration Files',
  rows: [WORKSPACE_ROW, USER_DATA_ROW],
};

describe('F-0207 trusting a folder in place from a command started in Restricted Mode (card #5331)', function () {
  this.timeout(900_000);

  it('F-0207 AC-17 (c5331-dotless-trust): a Reopen in Container started untrusted on a folder whose only configuration is a root dotless devcontainer.json goes on into the wizard once the folder is trusted in place, and running it again lands in the wizard too', async () => {
    const folder = folderWith('c5331', 'dotless', 'devcontainer.json');
    const window = await openFolderWindow(folder);
    try {
      const untrusted = (await isTrusted(window)) === false;
      await startInWindow(window, REOPEN_IN_CONTAINER);
      await waitForDialog(window);
      await answerDialog(window, 'Trust Folder & Continue');
      const afterTrust = await wizardPickShown(window);
      const again = await wizardPickAfter(window, REOPEN_IN_CONTAINER);
      deepStrictEqual(
        {
          untrusted,
          afterTrust,
          again,
          trusted: await isTrusted(window),
          containers: await devContainersOf(folder),
          remote: (await windowState(window)).remoteName,
        },
        {
          untrusted: true,
          afterTrust: WIZARD,
          again: WIZARD,
          trusted: true,
          containers: [],
          remote: null,
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0207 AC-17 (c5331-dotfile-trust): the same start on a folder whose configuration is the root dotfile .devcontainer.json goes on, once trusted, to the container', async () => {
    const folder = folderWith('c5331', 'dotfile', '.devcontainer.json');
    const window = await openFolderWindow(folder);
    try {
      const untrusted = (await isTrusted(window)) === false;
      const reopened = reopenInContainer(window);
      await waitForDialog(window);
      await answerDialog(window, 'Trust Folder & Continue');
      await reopened;
      deepStrictEqual(
        {
          untrusted,
          remote: (await windowState(window)).remoteName,
          containers: (await devContainersOf(folder)).length,
        },
        {untrusted: true, remote: 'dev-container', containers: 1},
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
