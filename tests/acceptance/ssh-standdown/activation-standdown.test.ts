/**
 * @fileoverview Remote - SSH beside the other extension that provides SSH remotes (F-2001 AC-29, card #3869): the editor
 * has a stand-in carrying that extension's id, so the extension finds it enabled in the local window.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  commandsOf,
  connected,
  extensionPresent,
  inWindow,
  openWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  LOCAL_ENTRIES,
  remoteSshEntries,
} from '../windows/activation-support.ts';
import {
  answerToast,
  dialogOf,
  extensionsSearchText,
  notifications,
  quickPickOf,
  toastFacts,
} from '../windows/renderer.ts';

/** The warning, as the criterion words it. */
const STAND_DOWN_WARNING =
  'Remote - SSH stays inactive in this window because another extension that provides SSH remotes is enabled. Both use the same commands and settings. Disable one of the two and reload the window.';

describe('Remote - SSH stands down beside the other extension that provides SSH remotes (card #3869)', function () {
  this.timeout(300_000);

  it('F-2001 AC-29 (c3869-standdown): with the other extension enabled, Remote - SSH warns once with the one button Show Other Extension, registers no command, and shows no dialog or quick pick', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c3869-standdown');
    mkdirSync(folder, {recursive: true});
    const name = await openFolderWindow(folder);
    try {
      // The extension activates on a command of its own, as it does for a user: the command then does not exist.
      await inWindow(name, 'opensshremotes.showLog').catch(() => undefined);
      let shown: string[] = [];
      await waitFor(
        `the coexistence warning in window ${name}`,
        async () => {
          shown = await notifications(name);
          return shown.some(text => text.includes(STAND_DOWN_WARNING));
        },
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, 2000));
      const warnings = (await toastFacts(name)).filter(toast =>
        toast.message.includes(STAND_DOWN_WARNING),
      );
      const facts = {
        standIn: await extensionPresent('local', 'ms-vscode-remote.remote-ssh'),
        warnings: warnings.map(toast => ({
          source: toast.source,
          severity: toast.severity,
          buttons: toast.buttons.map(button => button.label),
        })),
        registered: await commandsOf(name, 'opensshremotes.'),
        dialog: await dialogOf(name),
        quickPick: await quickPickOf(name),
      };
      await answerToast(name, STAND_DOWN_WARNING, 'Show Other Extension');
      await waitFor(
        'the Extensions view filtered to the other extension',
        async () =>
          (await extensionsSearchText(name))?.includes(
            '@id:ms-vscode-remote.remote-ssh',
          ) === true,
        30_000,
      );
      // The entries `!opensshremotes.standingDown` gates leave the palette; the others have no condition.
      const palette = await remoteSshEntries(name);
      deepStrictEqual(
        {...facts, palette},
        {
          standIn: true,
          warnings: [
            {
              source: 'Source: Remote - SSH',
              severity: 'warning',
              buttons: ['Show Other Extension'],
            },
          ],
          registered: [],
          palette: LOCAL_ENTRIES.filter(
            entry =>
              ![
                'Remote-SSH: Get Started with SSH',
                'Remote-SSH: Kill Local Connection Server For Host...',
              ].includes(entry),
          ),
          dialog: undefined,
          quickPick: undefined,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-2001 AC-29 (c3869-standdown-resolver): with the other extension enabled, a window on ssh-remote+<host> finds no resolver of Remote - SSH: core says that no remote extension resolves ssh-remote, and the window stays disconnected', async () => {
    await openWindow('harness', 'c3869-standdown-resolver');
    try {
      await waitFor(
        'core’s notice of a missing resolver',
        async () =>
          (await notifications('c3869-standdown-resolver')).some(text =>
            text.includes('No remote extension installed to resolve'),
          ),
        60_000,
      );
      deepStrictEqual(await connected('c3869-standdown-resolver'), false);
    } finally {
      await closeWindow('c3869-standdown-resolver').catch(() => undefined);
    }
  });
});
