/**
 * @fileoverview The reopen notification in a window on an SSH host (card #3015, F-0402 AC-16, BR-16): a plain Remote -
 * SSH window whose folder holds a dev container configuration shows the notification of a local window, with the same
 * message, link and buttons. The button is not pressed: reopening from an SSH window is F-1302's.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, openWindow, waitFor} from '../windows/harness.ts';
import {
  notificationButtons,
  notificationCentre,
  notificationLinks,
  toastFacts,
} from '../windows/renderer.ts';
import {hostFolder} from './host-folder.ts';

/** The notification's message as the window shows it, the link as its words (F-0402 S426 with S186). */
const NOTICE =
  'Folder contains a Dev Container configuration file. Reopen folder to develop in a container (learn more).';

/** How the notification's message starts, whichever of its sentences follows. */
const NOTICE_START = 'Folder contains a Dev Container configuration file.';

/** Whether window `name` shows the notification within `milliseconds`. */
async function showsNotice(
  name: string,
  milliseconds: number,
): Promise<boolean> {
  try {
    await waitFor(
      `the reopen notification in window ${name}`,
      async () =>
        (await notificationCentre(name)).some(text =>
          text.startsWith(NOTICE_START),
        ),
      milliseconds,
    );
    return true;
  } catch {
    return false;
  }
}

/** The page the link opens: the extension's introduction. */
const INTRODUCTION =
  'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md';

describe('the reopen notification in a window on an SSH host (card #3015, F-0402)', function () {
  this.timeout(600_000);

  it('F-0402 AC-16 (ssh-notice): a plain Remote - SSH window (BR-16) on a host folder with a configuration shows the notification of AC-1, with its link and its two buttons', async () => {
    await hostFolder('n3015-ssh', '{"image": "alpine"}');
    await openWindow('harness', 'n3015-ssh');
    try {
      const shown = await showsNotice('n3015-ssh', 60_000);
      const message = (await notificationCentre('n3015-ssh')).filter(text =>
        text.startsWith(NOTICE_START),
      );
      // Reading the links opens the notification centre, which is where the notification's chrome is read from once its
      // toast is gone.
      const links = await notificationLinks('n3015-ssh', NOTICE_START);
      const buttons = await notificationButtons('n3015-ssh', NOTICE_START);
      const facts = (await toastFacts('n3015-ssh')).filter(each =>
        each.message.startsWith(NOTICE_START),
      );
      deepStrictEqual(
        {
          shown,
          message,
          links,
          buttons,
          chrome: facts.map(each => [
            each.source,
            each.severity,
            each.buttons.map(button => button.primary),
          ]),
        },
        {
          shown: true,
          message: [NOTICE],
          links: [{text: 'learn more', href: INTRODUCTION}],
          buttons: ['Reopen in Container', "Don't Show Again..."],
          chrome: [['Source: Dev Containers', 'info', [true, false]]],
        },
      );
    } finally {
      await closeWindow('n3015-ssh').catch(() => undefined);
    }
  });

  it('F-0402 AC-16 (ssh-no-notice): a host folder without a configuration shows no notification', async () => {
    await hostFolder('n3015-ssh-none');
    await openWindow('harness', 'n3015-ssh-none');
    try {
      deepStrictEqual(await showsNotice('n3015-ssh-none', 15_000), false);
    } finally {
      await closeWindow('n3015-ssh-none').catch(() => undefined);
    }
  });
});
