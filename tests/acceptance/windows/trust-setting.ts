/**
 * @fileoverview The user setting that turns workspace trust off or on, written so that the restart dialog core asks for
 * it does not stay up (card #5390): every open window gets that dialog, and the harness's window `local` lives for the
 * whole launch, so a dialog left there blocks every later row that uses it.
 */

import {openWindowNames} from './harness.ts';
import {setUserSetting} from './folder-windows.ts';
import {answerDialog, dialogOf} from './renderer.ts';

/** The setting that turns workspace trust off. */
const TRUST_SETTING = 'security.workspace.trust.enabled';

/** What core's dialog says of a setting that needs a restart. */
const RESTART_MESSAGE =
  'A setting has changed that requires a restart to take effect.';

/** How long the windows are watched for the dialog after the write: core shows it a moment after the change. */
const WATCH_MILLISECONDS = 5000;

/**
 * Writes the trust setting (`undefined` removes it) and cancels, in every open window, the dialog that asks to restart
 * for it. The dialog comes a moment after the write, so the windows are watched for a few seconds.
 */
export async function setWorkspaceTrust(
  enabled: boolean | undefined,
): Promise<void> {
  await setUserSetting(TRUST_SETTING, enabled);
  const end = Date.now() + WATCH_MILLISECONDS;
  while (Date.now() < end) {
    for (const name of openWindowNames()) {
      const shown = await dialogOf(name).catch(() => undefined);
      if (shown?.message === RESTART_MESSAGE) {
        await answerDialog(name, 'Cancel');
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
