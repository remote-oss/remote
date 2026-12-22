/**
 * @fileoverview Mocha root hooks of the Dev Containers launches (card #3534): a row that fails before its own
 * `closeWindow` leaves its window open, and in these launches that window cascades (its lease keeps the shutdown helper
 * running, its dialogs and container stay, and the rows after it wait for a window that is listed as open). When a row
 * fails, these close the windows it opened. A row that passes is never touched, and neither is a window that was open
 * before the row or the launch's own `local`. A failed row also puts the user settings back as they were when it began
 * (card #4508): a row that failed between setting `dev.containers.dockerPath` and its own reset left the stand-in set,
 * and every row after it ran against it.
 */

import {
  closeWindow,
  openWindowNames,
  readUserSettings,
  restoreUserSettings,
  userSettings,
} from './harness.ts';
import {
  closeMillisecondsFor,
  leakedSettingKeys,
  stillOpenAfter,
  windowsLeftBy,
} from './row-windows.ts';
import {markStale} from './stale-windows.ts';

/** The windows that were open, and the bytes of the user settings file, when the row now running began. */
const before: {open: string[]; settings: string | undefined} = {
  open: [],
  settings: undefined,
};

/** How long the editor may take to read the restored settings: its own wait is 30 s a key, and a few keys are restored. */
const SETTLE_MILLISECONDS_PER_KEY = 30_000;

/**
 * Puts the user settings file back as it was when the row began and waits until the editor reads it so, so that the
 * next row cannot run while the editor still holds a stand-in. It never throws: a root `afterEach` that throws ends the
 * launch, and the rows after it are never run or reported.
 */
async function putSettingsBack(): Promise<void> {
  try {
    const leaked = leakedSettingKeys(before.settings, readUserSettings());
    if (leaked.length === 0) {
      return;
    }
    restoreUserSettings(before.settings);
    await userSettings({});
    console.log(
      `acceptance: put back the user settings a failed row left: ${leaked.join(', ')}`,
    );
  } catch (error) {
    console.log(
      `acceptance: could not put back the user settings a failed row left: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The root hooks, in the form mocha's root-hook plugins take. */
export const mochaHooks = {
  beforeEach(): void {
    before.open = openWindowNames();
    before.settings = readUserSettings();
  },
  async afterEach(this: Mocha.Context): Promise<void> {
    if (this.currentTest?.state !== 'failed') {
      return;
    }
    const left = windowsLeftBy(before.open, openWindowNames());
    this.timeout(
      closeMillisecondsFor(left.length) + SETTLE_MILLISECONDS_PER_KEY * 4,
    );
    await putSettingsBack();
    for (const name of left) {
      await closeWindow(name).catch(() => undefined);
    }
    const stillOpen = stillOpenAfter(left, openWindowNames());
    const closed = left.filter(name => !stillOpen.includes(name));
    if (closed.length > 0) {
      console.log(
        `acceptance: closed the windows a failed row left: ${closed.join(', ')}`,
      );
    }
    for (const name of stillOpen) {
      markStale(name, this.currentTest.fullTitle());
    }
    if (stillOpen.length > 0) {
      console.log(
        `acceptance: windows a failed row left that stay open: ${stillOpen.join(', ')}`,
      );
    }
  },
};
