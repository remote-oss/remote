/**
 * @fileoverview A host-side download whose server accepts the request and never answers (F-2403 AC-24, card #3868): the
 * connect waits in its Downloading stage with no way to cancel it and no failure, and ends in the dialog of a failed
 * download when the connection to the server ends. The criterion's ten minutes are the unit row of the bound's, a
 * half hour; this row holds the connect for a minute and a half and then ends the host's download.
 */

import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  onHost,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dismissals, freshHost} from '../windows/maintenance.ts';
import {toastFacts} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';

/** How long the row holds the connect before it ends the download, in milliseconds. */
const HOLD_MILLISECONDS = 90_000;

/** The dialog of a failed download with the host's download off. */
const DOWNLOAD_FAILED =
  'Could not establish connection to "harness": Downloading VS Code Server failed. Please try again later.';

describe('a download that never answers (card #3868)', function () {
  this.timeout(400_000);

  it('F-2403 AC-24 (c3868-hang): while the server never answers the connect shows its Downloading stage with no Cancel and no failure, and when the host’s download ends the dialog of a failed download comes', async () => {
    const name = 'c3868-hang';
    const saved = readUserSettings();
    try {
      await freshHost();
      await userSettings({
        ...PLATFORMS,
        'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_HTTP')}/hang/\${os}-\${arch}/\${commit}`,
        'remote.SSH.localServerDownload': 'off',
        'remote.SSH.useExecServer': false,
      });
      appendScript(dismissals(name));
      await openWindow('harness', name);
      await waitFor(
        'the Downloading stage',
        () =>
          recordLines('progress', name).some(line =>
            line.question.includes('Downloading VS Code Server'),
          ),
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, HOLD_MILLISECONDS));
      const holding = {
        dialogs: recordLines('failureDialog', name).length,
        toasts: (await toastFacts(name)).map(toast => ({
          message: toast.message,
          buttons: toast.buttons.map(button => button.label),
        })),
      };
      // The bracket keeps pkill's pattern from matching this shell's own command line.
      await onHost('sh', '-c', "pkill -f '[w]get' || true");
      await waitFor(
        'the dialog of a failed download',
        () => recordLines('failureDialog', name).length > 0,
        60_000,
      );
      deepStrictEqual(
        {
          holding,
          dialog: recordLines('failureDialog', name)[0]?.question,
        },
        {
          holding: {
            dialogs: 0,
            toasts: [
              {
                message:
                  'Setting up SSH Host harness: Downloading VS Code Server',
                buttons: [],
              },
            ],
          },
          dialog: DOWNLOAD_FAILED,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await onHost('sh', '-c', "pkill -f '[/]hang/' || true").catch(
        () => undefined,
      );
      restoreUserSettings(saved);
    }
  });
});
