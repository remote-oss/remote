/**
 * @fileoverview What the buttons and Escape of the setup-failure dialog do to the window when the configuration is a
 * Compose one (F-0413 AC-22).
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, waitFor, windowState} from '../windows/harness.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {
  answerDialog,
  editorGroups,
  pressEscape,
  quickPickRows,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  composeFolder,
  removeComposeContainers,
} from '../windows/compose-support.ts';
import {
  nameOf,
  RECOVERY_PICK,
  RECOVERY_PLACEHOLDER,
  reopenToDialog,
  sayingOf,
} from '../windows/setup-failure-support.ts';

/** The generic dialog of a setup that fails, as F-0410 words it. */
const FAILED_SETUP = {
  details: 'An error occurred setting up the container.',
  buttons: recoveryButtons(),
};

/** The title and the remote indicator of the window once the attempt has ended with More Actions... or Escape. */
function disconnectedAs(name: string): [string, string] {
  return [`[${name} [Dev Container]]`, 'Disconnected from Dev Container'];
}

describe('what the setup-failure dialog does to the window of a Compose configuration (card #5872)', function () {
  this.timeout(900_000);
  const opened: string[] = [];

  /** A Compose folder whose `runServices` names a service the project does not have, so the attempt fails (F-0413 7.E9). */
  function failingFolder(name: string): string {
    return composeFolder({
      name,
      place: 'devcontainer',
      configuration: {runServices: ['nosuch']},
    });
  }

  afterEach(async () => {
    for (const window of opened.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeComposeContainers();
  });

  it('F-0413 AC-22 (c5872-more-actions): More Actions... on the failure dialog makes the window a disconnected Dev Container window and opens the recovery pick', async () => {
    const name = 'c5872-more';
    const shown = await reopenToDialog(failingFolder(name), opened);
    await answerDialog(shown.window, 'More Actions...');
    const pick = await waitForQuickPick(shown.window, 30_000);
    const rows = await quickPickRows(shown.window);
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      [sayingOf(shown.dialog), pick.placeholder, rows, after],
      [FAILED_SETUP, RECOVERY_PLACEHOLDER, RECOVERY_PICK, disconnectedAs(name)],
    );
  });

  it('F-0413 AC-22 (c5872-escape): Escape on the failure dialog makes the same disconnected window and opens the same pick on its own', async () => {
    const name = 'c5872-escape';
    const shown = await reopenToDialog(failingFolder(name), opened);
    await pressEscape(shown.window);
    const pick = await waitForQuickPick(shown.window, 30_000);
    const rows = await quickPickRows(shown.window);
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      [sayingOf(shown.dialog), pick.placeholder, rows, after],
      [FAILED_SETUP, RECOVERY_PLACEHOLDER, RECOVERY_PICK, disconnectedAs(name)],
    );
  });

  it('F-0413 AC-22 (c5872-second-attempt): Escape on the dialog of a second attempt, after Retry, does the same as on the first', async () => {
    const name = 'c5872-second';
    const shown = await reopenToDialog(failingFolder(name), opened);
    await answerDialog(shown.window, 'Retry');
    const again = await waitForDialog(shown.window, 180_000);
    await pressEscape(shown.window);
    const pick = await waitForQuickPick(shown.window, 30_000);
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      [sayingOf(again), pick.placeholder, after],
      [FAILED_SETUP, RECOVERY_PLACEHOLDER, disconnectedAs(name)],
    );
  });

  it('F-0413 AC-22 (c5872-retry-stays): Retry on the failure dialog leaves the window as it was: local, with the title it had and no disconnected indicator', async () => {
    const name = 'c5872-retry';
    const folder = failingFolder(name);
    const shown = await reopenToDialog(folder, opened);
    const [titleOpen] = await nameOf(shown.window);
    const remoteOpen = (await windowState(shown.window)).remoteName;
    await answerDialog(shown.window, 'Retry');
    const again = await waitForDialog(shown.window, 180_000);
    const [titleAfter, indicatorAfter] = await nameOf(shown.window);
    const remoteAfter = (await windowState(shown.window)).remoteName;
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(again),
        title: [titleOpen, titleAfter],
        remote: [remoteOpen, remoteAfter],
        disconnected: indicatorAfter.includes('Disconnected'),
      },
      {
        dialog: FAILED_SETUP,
        title: [`[${name}]`, `[${name}]`],
        remote: [null, null],
        disconnected: false,
      },
    );
  });

  it('F-0413 AC-22 (c5872-edit-stays): Edit devcontainer.json Locally on the failure dialog leaves the window as it was: local, with the title it had and no disconnected indicator', async () => {
    const name = 'c5872-edit';
    const shown = await reopenToDialog(failingFolder(name), opened);
    const [titleOpen] = await nameOf(shown.window);
    const remoteOpen = (await windowState(shown.window)).remoteName;
    await answerDialog(shown.window, 'Edit devcontainer.json Locally');
    await shown.running.catch(() => undefined);
    await waitFor(
      `window ${shown.window} to show the attempt's log beside the configuration`,
      async () => (await editorGroups(shown.window)).length === 2,
      30_000,
    );
    const [titleAfter, indicatorAfter] = await nameOf(shown.window);
    const remoteAfter = (await windowState(shown.window)).remoteName;
    deepStrictEqual(
      {
        title: [titleOpen, titleAfter],
        remote: [remoteOpen, remoteAfter],
        disconnected: indicatorAfter.includes('Disconnected'),
      },
      {
        title: [`[${name}]`, `[${name}]`],
        remote: [null, null],
        disconnected: false,
      },
    );
  });
});
