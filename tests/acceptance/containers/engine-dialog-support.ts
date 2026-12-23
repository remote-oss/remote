/**
 * @fileoverview What the rows of the daemon's answers to the fresh-open check share: the dialog F-0202 shows when the
 * check fails, the palette's row that triggers it, and a reader of the dialog a trigger leaves.
 */

import {openWindowNames, waitFor, windowState} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  paletteRunRow,
  pressEscape,
  primaryButtonOf,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';

/** The message of the dialog of Docker's error (STR:S143). */
export const ENGINE_ERROR = 'Docker returned an error.';

/** What `engineDialogOf` reads for F-0202's dialog: its texts and buttons, and a window that is the one it was, with no dialog left. */
export const ENGINE_DIALOG = {
  message: ENGINE_ERROR,
  details: 'Make sure the Docker daemon is running.',
  buttons: coreButtons(['Cancel', 'Show Log']),
  primary: 'Show Log',
  sameRemote: true,
  sameTitle: true,
  sameWindows: true,
  dialogAfter: undefined,
};

/** Runs the palette's row Dev Containers: Reopen in Container, which the fuzzy match lists after the rows that rebuild. */
export function reopenFromPalette(name: string): Promise<void> {
  return paletteRunRow(
    name,
    'Dev Containers: Reopen in Container',
    'Dev Containers: Reopen in Container',
  );
}

/** The dialog a trigger shows with the daemon down: its message, details and buttons, then what Cancel or Escape leaves; `marks` receives when the trigger ran and the dialog showed, in epoch milliseconds. */
export async function engineDialogOf(
  name: string,
  trigger: () => Promise<unknown>,
  close: 'Cancel' | 'Escape',
  marks: {triggeredAt?: number; shownAt?: number} = {},
) {
  const remoteBefore = (await windowState(name)).remoteName;
  const titleBefore = await windowTitle(name);
  const windowsBefore = openWindowNames().join();
  marks.triggeredAt = Date.now();
  const running = trigger();
  running.catch(() => undefined);
  let dialog = await waitForDialog(name);
  if (dialog.buttons.includes('Got It')) {
    const warning = dialog.message;
    await answerDialog(name, 'Got It');
    await waitFor(
      'the attach warning to close',
      async () => (await dialogOf(name))?.message !== warning,
      30_000,
    );
    dialog = await waitForDialog(name);
  }
  marks.shownAt = Date.now();
  const primary = await primaryButtonOf(name);
  if (close === 'Cancel') {
    await answerDialog(name, 'Cancel');
  } else {
    await pressEscape(name);
  }
  await running.catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 3000));
  return {
    message: dialog.message,
    details: dialog.details,
    buttons: [...dialog.buttons],
    primary,
    sameRemote: (await windowState(name)).remoteName === remoteBefore,
    sameTitle: (await windowTitle(name)) === titleBefore,
    sameWindows: openWindowNames().join() === windowsBefore,
    dialogAfter: await dialogOf(name),
  };
}
