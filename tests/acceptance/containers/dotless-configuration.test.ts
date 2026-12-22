/**
 * @fileoverview A configuration file whose name is not a well-known location (F-0207 7.E5, card #3080): a plain dotless
 * `devcontainer.json` at the folder root is no configuration, so the folder gets no reopen notification and Reopen in
 * Container starts the F-0801 wizard and creates no container, while a configuration in the root dotfile or in a
 * subfolder of `.devcontainer` gets the notification and resolves a container as usual.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainersOf,
  reopenInContainer,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {notificationCentre} from '../windows/renderer.ts';
import {WORKSPACE_ROW, USER_DATA_ROW} from '../windows/authoring-support.ts';
import {folderWith, wizardPickAfter} from '../windows/dotless-support.ts';

/** The start of the reopen notification's message (F-0402). */
const NOTICE_START = 'Folder contains a Dev Container configuration file.';

/** The command "Reopen in Container". */
const REOPEN_IN_CONTAINER = 'remote-containers.reopenInContainer';

/** The command "Open Container Configuration File" (F-0812). */
const OPEN_CONFIGURATION_FILE = 'remote-containers.openDevContainerFile';

/**
 * How long after its window opens a folder's reopen notification may take to show. The product shows it once it has
 * found the folder's configuration, and a slower client finds one in a subfolder of `.devcontainer` after the editor's
 * own progress is gone (1.7 s after the window opened on the macOS client, #5417).
 */
const NOTICE_MILLISECONDS = 15_000;

/** Whether window `window` shows the reopen notification within NOTICE_MILLISECONDS: a row that expects none watches the whole time. */
async function noticeShown(window: string): Promise<boolean> {
  try {
    await waitFor(
      'the reopen notification',
      async () =>
        (await notificationCentre(window).catch(() => [])).some(text =>
          text.startsWith(NOTICE_START),
        ),
      NOTICE_MILLISECONDS,
    );
    return true;
  } catch {
    return false;
  }
}

/** Opens a folder with its configuration at `relative` and checks the notification and a normal Reopen in Container. */
async function resolvedWith(name: string, relative: string): Promise<void> {
  const folder = folderWith('c3080', name, relative);
  const window = await openFolderWindow(folder);
  try {
    const noticed = await noticeShown(window);
    await reopenInContainer(window);
    deepStrictEqual(
      {
        noticed,
        containers: (await devContainersOf(folder)).length,
        remote: (await windowState(window)).remoteName,
      },
      {noticed: true, containers: 1, remote: 'dev-container'},
    );
  } finally {
    await closeWindow(window).catch(() => undefined);
    await removeContainers(folder);
  }
}

describe('a configuration file that is not at a well-known location (card #3080, F-0207 7.E5)', function () {
  this.timeout(900_000);

  it('F-0207 AC-18 (c3080-dotless): a plain dotless devcontainer.json at the folder root gets no reopen notification, and Reopen in Container and Open Container Configuration File each start the wizard with the two location rows and create no container', async () => {
    const folder = folderWith('c3080', 'c3080-dotless', 'devcontainer.json');
    const window = await openFolderWindow(folder);
    try {
      const noticed = await noticeShown(window);
      const reopened = await wizardPickAfter(window, REOPEN_IN_CONTAINER);
      const opened = await wizardPickAfter(window, OPEN_CONFIGURATION_FILE);
      const wizard = {
        title: 'Add Dev Container Configuration Files',
        rows: [WORKSPACE_ROW, USER_DATA_ROW],
      };
      deepStrictEqual(
        {
          noticed,
          reopened,
          opened,
          containers: await devContainersOf(folder),
          remote: (await windowState(window)).remoteName,
        },
        {
          noticed: false,
          reopened: wizard,
          opened: wizard,
          containers: [],
          remote: null,
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0207 AC-18 (c3080-main): a configuration in .devcontainer/devcontainer.json gets the reopen notification, and Reopen in Container resolves the container', async () => {
    await resolvedWith('c3080-main', '.devcontainer/devcontainer.json');
  });

  it('F-0207 AC-18 (c3080-dotfile): a configuration in .devcontainer.json gets the reopen notification, and Reopen in Container resolves the container with no wizard', async () => {
    await resolvedWith('c3080-dotfile', '.devcontainer.json');
  });

  it('F-0207 AC-18 (c3080-subfolder): a configuration in .devcontainer/service/devcontainer.json gets the reopen notification, and Reopen in Container resolves the container with no wizard', async () => {
    await resolvedWith(
      'c3080-subfolder',
      '.devcontainer/service/devcontainer.json',
    );
  });
});
