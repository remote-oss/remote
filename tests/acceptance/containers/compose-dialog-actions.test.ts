/**
 * @fileoverview What the buttons and Escape of the setup-failure dialog do to the window when the configuration is a
 * Compose one (F-0413 AC-22).
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, waitFor} from '../windows/harness.ts';
import {forbiddenShown} from '../windows/compose-forbidden.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {
  activeEditorTab,
  answerDialog,
  pressEscape,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  composeFolder,
  removeComposeContainers,
} from '../windows/compose-support.ts';
import {
  nameOf,
  RECOVERY_PLACEHOLDER,
  reopenedToDialog,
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
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        saying: sayingOf(shown.dialog),
        placeholder: pick.placeholder,
        after,
        forbidden: await forbiddenShown(shown.window, shown.mark, shown.dialog),
      },
      {
        saying: FAILED_SETUP,
        placeholder: RECOVERY_PLACEHOLDER,
        after: disconnectedAs(name),
        forbidden: false,
      },
    );
  });

  it('F-0413 AC-22 (c5872-escape): Escape on the failure dialog makes the same disconnected window and opens the same pick on its own', async () => {
    const name = 'c5872-escape';
    const shown = await reopenToDialog(failingFolder(name), opened);
    await pressEscape(shown.window);
    const pick = await waitForQuickPick(shown.window, 30_000);
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        saying: sayingOf(shown.dialog),
        placeholder: pick.placeholder,
        after,
        forbidden: await forbiddenShown(shown.window, shown.mark, shown.dialog),
      },
      {
        saying: FAILED_SETUP,
        placeholder: RECOVERY_PLACEHOLDER,
        after: disconnectedAs(name),
        forbidden: false,
      },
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
      {
        saying: sayingOf(again),
        placeholder: pick.placeholder,
        after,
        forbidden: await forbiddenShown(shown.window, shown.mark, shown.dialog),
      },
      {
        saying: FAILED_SETUP,
        placeholder: RECOVERY_PLACEHOLDER,
        after: disconnectedAs(name),
        forbidden: false,
      },
    );
  });

  /** The window of `folder`, opened and kept for the row's cleanup, with its title and remote indicator as they are before any Reopen. */
  async function openedBefore(
    folder: string,
  ): Promise<{window: string; before: [string, string]}> {
    const window = await openFolderWindow(folder);
    opened.push(window);
    return {window, before: await nameOf(window)};
  }

  it('F-0413 AC-22 (c5872-retry-stays): Retry on the failure dialog leaves the window as it was before the Reopen, with the next dialog up and again after a second Retry: the same title, and not disconnected', async () => {
    const {window, before} = await openedBefore(failingFolder('c5872-retry'));
    const shown = await reopenedToDialog(window);
    const reads: Array<{
      dialog: ReturnType<typeof sayingOf> | undefined;
      title: string;
      disconnected: boolean;
    }> = [];
    let dialog: typeof shown.dialog | undefined = shown.dialog;
    while (dialog !== undefined && reads.length < 2) {
      await answerDialog(window, 'Retry');
      dialog = await waitForDialog(window, 180_000).catch(() => undefined);
      const [title, indicator] = await nameOf(window);
      reads.push({
        dialog: dialog === undefined ? undefined : sayingOf(dialog),
        title,
        disconnected: indicator.includes('Disconnected'),
      });
    }
    await pressEscape(window);
    await shown.running.catch(() => undefined);
    // While the next attempt's dialog is up the resolve is pending and the indicator says so, so the indicator is read for
    // the disconnected state AC-22 contrasts it with, and the title for its suffix.
    const stays = {dialog: FAILED_SETUP, title: before[0], disconnected: false};
    deepStrictEqual(reads, [stays, stays]);
  });

  it('F-0413 AC-22 (c5872-edit-stays): Edit devcontainer.json Locally on the failure dialog leaves the window as it was before the Reopen, with devcontainer.json the active editor: the same title and indicator, and not disconnected', async () => {
    const {window, before} = await openedBefore(failingFolder('c5872-edit'));
    const shown = await reopenedToDialog(window);
    await answerDialog(window, 'Edit devcontainer.json Locally');
    await shown.running.catch(() => undefined);
    const configurationShown = await waitFor(
      `window ${window} to show devcontainer.json as its active editor`,
      async () =>
        (await activeEditorTab(window))?.includes('devcontainer.json') === true,
      30_000,
    ).then(
      () => true,
      () => false,
    );
    deepStrictEqual(
      {configurationShown, name: await nameOf(window)},
      {configurationShown: true, name: before},
    );
  });
});
