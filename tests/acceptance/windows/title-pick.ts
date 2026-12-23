/**
 * @fileoverview Pressing a view's title button until the quick pick it opens shows: a view's toolbar draws again when
 * its extension activates, so a press that lands on the first drawing opens nothing.
 */

import {notifications, titleAction, waitForQuickPick} from './renderer.ts';

/** How long one press waits for its pick, and how many presses a call makes. */
const PRESS_WAIT_MILLISECONDS = 20_000;
const PRESSES = 3;

/**
 * Presses the title button `button` of view `view` in window `name` and waits for the quick pick; a press that opens
 * none is made again, up to {@link PRESSES} presses. The failure names the notifications the window shows.
 */
export async function pressTitleUntilPick(
  name: string,
  view: string,
  button: string,
): Promise<void> {
  let last: unknown;
  for (let press = 0; press < PRESSES; press += 1) {
    await titleAction(name, view, button);
    try {
      await waitForQuickPick(name, PRESS_WAIT_MILLISECONDS);
      return;
    } catch (caught) {
      last = caught;
    }
  }
  throw new Error(
    `${String(last)}; pressed ${String(PRESSES)} times; the window shows these notifications: ${JSON.stringify(await notifications(name))}`,
    {cause: last},
  );
}
