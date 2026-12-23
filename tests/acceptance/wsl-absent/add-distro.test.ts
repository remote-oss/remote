import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  waitFor,
  wslInstallText,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  allQuickPickRows,
  panelTerminalsOf,
  pressEscape,
  quickPickOf,
  titleActions,
} from '../windows/renderer.ts';
import {pressTitleUntilPick} from '../windows/title-pick.ts';
import {cleanedUp, runFolder} from '../wsl/wsl-support.ts';
import {guardAbsent} from './absent-support.ts';

/** The view whose title carries the button, the button's title and the Store entry's text. */
const TARGETS_VIEW = 'WSL Targets';
const BUTTON = 'Add a Distro';
const STORE = 'Browse Store...';

describe('Add a Distro on a machine with no WSL (card #5666, F-6102)', function () {
  this.timeout(300_000);

  it('F-6102 AC-14, AC-15 (c5666-absent-button): with WSL not installed the view title still has the button, and pressing it opens the picker with Browse Store alone, installs nothing and leaves the window usable', async () => {
    guardAbsent();
    const name = await openFolderWindow(runFolder('c5666-absent'));
    let bodyFailed = false;
    try {
      const mark = wslInstallText().length;
      const terminals = (await panelTerminalsOf(name)).length;
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        'the WSL Targets view title buttons',
        async () => (await titleActions(name, TARGETS_VIEW)).length > 0,
        60_000,
      );
      const buttons = await titleActions(name, TARGETS_VIEW);
      await pressTitleUntilPick(name, TARGETS_VIEW, BUTTON);
      await waitFor(
        'the install picker to list Browse Store...',
        async () =>
          (await allQuickPickRows(name)).some(
            entry => entry.label.trim() === STORE,
          ),
        60_000,
      );
      const items = (await allQuickPickRows(name)).map(entry =>
        entry.label.trim(),
      );
      await pressEscape(name);
      await waitFor(
        'the picker to close',
        async () => (await quickPickOf(name)) === undefined,
        30_000,
      );
      deepStrictEqual(
        {
          buttons: buttons.includes(BUTTON),
          items,
          recorded: wslInstallText().slice(mark),
          terminals: (await panelTerminalsOf(name)).length,
        },
        {buttons: true, items: [STORE], recorded: '', terminals},
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await cleanedUp(bodyFailed, [
        () => pressEscape(name),
        () => closeWindow(name),
      ]);
    }
  });
});
