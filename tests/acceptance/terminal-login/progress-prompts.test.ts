/**
 * @fileoverview What the connect's progress notification and the dialog show while the platform pick is open in the
 * terminal mode (audit #3866): the progress still reads "Initializing VS Code Server", and opening the Command Palette
 * closes the pick and fails the connect as canceled. The extension's own pickers and dialogs are real here.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  openWindow,
  waitFor,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {
  notifications,
  pressEscape,
  quickPickOf,
  waitForDialogReading,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** The question of the platform pick. */
const PLATFORM_PLACEHOLDER = 'Select the platform of the remote host "harness"';

describe('the platform pick of the terminal mode during a connect (audit #3866, F-2304)', function () {
  this.timeout(300_000);

  beforeEach(closeAllButLocal);

  it('F-2304 AC-4 (c3866-platform): while the platform pick is open the progress notification still reads Initializing VS Code Server', async () => {
    const name = 'c3866-platform';
    await openWindow('harness', name);
    const pick = await waitForQuickPick(name, 90_000);
    const toasts = await notifications(name);
    await pressEscape(name);
    await closeWindow(name).catch(() => undefined);
    deepStrictEqual(
      [
        pick.placeholder === PLATFORM_PLACEHOLDER,
        toasts.some(text => text.includes('Initializing VS Code Server')),
      ],
      [true, true],
      `the pick read ${JSON.stringify(pick)} and the toasts ${JSON.stringify(toasts)}`,
    );
  });

  it('F-2304 AC-28 (c3866-palette): opening the Command Palette while the platform pick is open closes the pick and fails the connect as canceled', async () => {
    const name = 'c3866-palette';
    await openWindow('harness', name);
    await waitForQuickPick(name, 90_000);
    void inWindow(name, 'workbench.action.showCommands').catch(() => undefined);
    const dialog = await waitForDialogReading(name, 60_000);
    await waitFor(
      'the pick to be gone',
      async () =>
        (await quickPickOf(name))?.placeholder !== PLATFORM_PLACEHOLDER,
      10_000,
    );
    await closeWindow(name).catch(() => undefined);
    deepStrictEqual(
      dialog.details,
      'Could not establish connection to "harness": Connecting was canceled.',
    );
  });
});
