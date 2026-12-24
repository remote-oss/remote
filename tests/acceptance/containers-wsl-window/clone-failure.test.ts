/**
 * @fileoverview A failed clone into a volume from a Remote - WSL window (card #6025, F-0410 AC-26): the dialog keeps the
 * four buttons of the local clone, and the remote indicator's menu of the disconnected window offers both Reopen Folder
 * in WSL and Reopen Folder Locally, which only say that they are not possible there.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type BrokenRepository,
  startBrokenRepository,
} from '../windows/broken-repository.ts';
import {startCloneIn} from '../windows/clone-start.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {closeWindow, inWindow, waitFor} from '../windows/harness.ts';
import {
  allQuickPickRows,
  answerDialog,
  clickStatusItem,
  notificationCentre,
  pressEscape,
  primaryButtonOf,
  quickPickFacts,
  waitForDialog,
} from '../windows/renderer.ts';
import {removeClone} from '../containers-volume/volume-clones.ts';
import {plainFolder, removed, wslWindow} from './wsl-window-support.ts';

/** The window the clone of the broken repository opens, named by the repository. */
const CLONE_WINDOW = 'broken';

/** The messages of the two commands that cannot reopen a volume window, as the editor shows them. */
const REOPEN_MESSAGES = [
  "'Reopen in WSL' not possible in current context.",
  "'Reopen Locally' not possible in current context.",
];

/** The labels of the rows of the remote indicator's menu in window `name`; Escape closes it. */
async function indicatorMenu(name: string): Promise<string[]> {
  await clickStatusItem(name, 'status.host');
  await waitFor(
    `the remote indicator's menu in window ${name}`,
    async () => (await quickPickFacts(name)) !== undefined,
    15_000,
  );
  const labels = (await allQuickPickRows(name)).map(entry => entry.label);
  await pressEscape(name);
  await waitFor(
    `the menu of window ${name} to close`,
    async () => (await quickPickFacts(name)) === undefined,
    10_000,
  );
  return labels;
}

describe('A failed clone into a volume from a Remote - WSL window (card #6025)', function () {
  this.timeout(1_800_000);
  let repository: BrokenRepository;

  before(async () => {
    repository = await startBrokenRepository();
    await removeClone(repository.url);
  });

  after(async () => {
    await removeClone(repository.url);
    await repository.stop();
  });

  it('F-0410 AC-26 (c6025-wsl-clone): the dialog has the four buttons of the local clone, Retry primary, and the disconnected window’s indicator menu offers Reopen Folder in WSL and Locally together, each saying it is not possible', async () => {
    const folder = plainFolder('c6025-wsl-clone');
    const origin = await wslWindow(folder);
    try {
      await startCloneIn(origin, repository.url);
      const dialog = await waitForDialog(CLONE_WINDOW, 900_000);
      const primary = await primaryButtonOf(CLONE_WINDOW);
      await answerDialog(CLONE_WINDOW, 'More Actions...');
      await pressEscape(CLONE_WINDOW);
      const items = (await indicatorMenu(CLONE_WINDOW)).filter(label =>
        label.startsWith('Reopen Folder'),
      );
      await inWindow(CLONE_WINDOW, 'remote-containers.reopenInWSL');
      await inWindow(CLONE_WINDOW, 'remote-containers.reopenLocally');
      const shown = (await notificationCentre(CLONE_WINDOW)).filter(text =>
        text.includes('not possible in current context'),
      );
      deepStrictEqual(
        {buttons: dialog.buttons, primary, items, shown},
        {
          buttons: cloneFailureButtons(),
          primary: cloneFailureButtons()[0],
          items: ['Reopen Folder Locally', 'Reopen Folder in WSL'],
          shown: REOPEN_MESSAGES,
        },
      );
    } finally {
      await closeWindow(CLONE_WINDOW).catch(() => undefined);
      await removed(origin, folder);
    }
  });
});
