/**
 * @fileoverview The clone warning's rows, in a launch of their own: its profile is fresh, so the warning has never been
 * given in it, and the first row asserts that it shows.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedToContainer,
  hexOf,
  inWindow,
  openEmptyWindows,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {CLONE_WARNING, FOLDER, REPOSITORY} from './clone-start.ts';
import {
  bootstrapContainers,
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
