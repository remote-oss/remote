/**
 * @fileoverview The clone warning's rows, in a launch of their own: its profile is fresh, so the warning has never been
 * given in it, and the first row asserts that it shows. The row that asserts the profile never gave it stands here: in the
 * launch of the other volume rows an earlier row has given the warning (card #4356).
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedToContainer,
  hexOf,
  inWindow,
  openEmptyWindows,
  startInWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog, quickPickOf, waitForDialog} from '../windows/renderer.ts';
import {
  CLONE_WARNING,
  FOLDER,
  REPOSITORY,
  bootstrapContainers,
  cloneWarningGiven,
  clonedVolumes,
  removeClone,
} from './volume-clones.ts';

/** The URI of a window of the repository's clone, as a link or a recent entry of another profile opens it. */
const CLONE_URI = `vscode-remote://dev-container+${hexOf({
  repositoryPath: REPOSITORY,
  volumeName: '__UNIQUE__',
  folder: FOLDER,
  cloneInfo: {urlToClone: REPOSITORY},
  inspectVolume: false,
})}/workspaces/${FOLDER}`;

describe('The clone warning in a profile that never gave it (card containers-171)', function () {
  this.timeout(1_200_000);
  before(async () => {
    await removeClone(REPOSITORY);
  });

  after(async () => {
    await removeClone(REPOSITORY);
  });

  it('F-0106 AC-11 (c171-warning-part): in a fresh profile the clone warning modal asks before any source picker, with its message, detail and the buttons Learn More, Cancel and Got It', async () => {
    // The row asserts a profile that never gave the warning: a launch whose earlier row gave it fails here, with the
    // reason, rather than in the dialog wait below.
    if (await cloneWarningGiven()) {
      throw new Error(
        'precondition: the clone warning was already given in this profile',
      );
    }
    const local = await openMemoryWindow();
    try {
      await startInWindow(
        local,
        'remote-containers.openRepositoryInUniqueVolume',
      );
      const dialog = await waitForDialog(local, 120_000);
      deepStrictEqual(
        {
          message: dialog.message,
          detail: dialog.details,
          buttons: dialog.buttons,
          sourcePick: (await quickPickOf(local)) !== undefined,
        },
        {
          message: CLONE_WARNING,
          detail:
            'Only clone a repository in a Dev Container if you trust its authors.',
          buttons: coreButtons(['Learn More', 'Cancel', 'Got It']),
          sourcePick: false,
        },
      );
      await answerDialog(local, 'Cancel');
    } finally {
      await closeWindow(local);
    }
  });

  it('F-0106 AC-17 (c171-crafted-part): a clone window opened from a link, in a profile that never gave the warning, asks it before any Docker object; Cancel leaves an empty local window with nothing cloned', async () => {
    const known = openEmptyWindows();
    await inWindow('local', 'acceptance.agent.openWindow', CLONE_URI);
    const dialog = await waitForDialog(FOLDER, 120_000);
    const volumesWhileAsked = await clonedVolumes(REPOSITORY);
    await answerDialog(FOLDER, 'Cancel');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    deepStrictEqual(
      {
        warning: dialog.message,
        volumesWhileAsked,
        volumes: await clonedVolumes(REPOSITORY),
        bootstraps: (await bootstrapContainers()).length,
        remoteName: (await windowState(left)).remoteName,
      },
      {
        warning: CLONE_WARNING,
        volumesWhileAsked: [],
        volumes: [],
        bootstraps: 0,
        remoteName: null,
      },
    );
    await closeWindow(left);
  });

  it('F-0106 AC-11 (c171-given-part): Got It on that warning clones the repository and connects the window', async () => {
    await inWindow('local', 'acceptance.agent.openWindow', CLONE_URI);
    await waitForDialog(FOLDER, 120_000);
    await answerDialog(FOLDER, 'Got It');
    await connectedToContainer(FOLDER, 900_000);
    deepStrictEqual(
      [
        (await clonedVolumes(REPOSITORY)).length,
        (await windowState(FOLDER)).remoteName,
      ],
      [1, 'dev-container'],
    );
    await closeWindow(FOLDER);
    await removeClone(REPOSITORY);
  });
});
