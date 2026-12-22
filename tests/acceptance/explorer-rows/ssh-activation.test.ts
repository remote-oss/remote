/**
 * @fileoverview What Remote Explorer and Remote - SSH do to each other's activation in a local window (F-2001 AC-8,
 * AC-18, card #3869): the push of the active folders that follows the extension's activation in a window with a folder
 * and not in an empty one, and the activation that the Remotes view's first call causes.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {sshActivations, windowWithLog} from '../windows/activation-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  companionCalls,
  inWindow,
  nextEmptyWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {runFromPalette} from '../windows/palette.ts';

/** The command of the push. */
const PUSH = 'remote-internal.setActiveFolders';

/** How long a window with no folder is watched for a push, as the criterion says it gets none. */
const EMPTY_WINDOW_MILLISECONDS = 30_000;

/** The folder `name` of the launch's run, made. */
function folderOf(name: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  return folder;
}

describe('the activation of Remote - SSH beside Remote Explorer in a local window (card #3869)', function () {
  this.timeout(300_000);

  it('F-2001 AC-8 (c3869-push-folder): when the extension activates in a window that has a folder, Remote Explorer receives the push of the active folders; and in an empty window it receives none', async () => {
    const withFolder = await windowWithLog(() =>
      openFolderWindow(folderOf('c3869-push-folder')),
    );
    const empty = await windowWithLog(() =>
      nextEmptyWindow(() => inWindow('local', 'workbench.action.newWindow')),
    );
    try {
      const since = Date.now();
      await runFromPalette(withFolder.name, 'Remote-SSH: Show Log');
      await waitFor(
        'the push after the activation in the window with a folder',
        () => companionCalls(PUSH).some(call => call.time >= since),
        30_000,
      );
      const pushedForFolder = companionCalls(PUSH).filter(
        call => call.time >= since,
      ).length;
      const emptySince = Date.now();
      // Two windows are titled `[]`, so the command is run through the window's agent, not its palette.
      await inWindow(empty.name, 'opensshremotes.showLog');
      await waitFor(
        'the extension to activate in the empty window',
        () => sshActivations(empty.logFile).length > 0,
        30_000,
      );
      await new Promise(resolve =>
        setTimeout(resolve, EMPTY_WINDOW_MILLISECONDS),
      );
      deepStrictEqual(
        {
          folderActivation: sshActivations(withFolder.logFile),
          pushedForFolder: pushedForFolder > 0,
          emptyActivation: sshActivations(empty.logFile),
          pushedForEmpty: companionCalls(PUSH).filter(
            call => call.time >= emptySince,
          ).length,
        },
        {
          folderActivation: ['onCommand:opensshremotes.showLog'],
          pushedForFolder: true,
          emptyActivation: ['onCommand:opensshremotes.showLog'],
          pushedForEmpty: 0,
        },
      );
    } finally {
      await closeWindow(empty.name).catch(() => undefined);
      await closeWindow(withFolder.name).catch(() => undefined);
    }
  });

  it('F-2001 AC-18 (c3869-view-call): in a local window where the extension is inactive, showing the Remote Explorer view activates the extension with an onCommand:remote-internal.* event', async () => {
    const {name, logFile} = await windowWithLog(() =>
      openFolderWindow(folderOf('c3869-view-call')),
    );
    try {
      await new Promise(resolve => setTimeout(resolve, 5000));
      const before = sshActivations(logFile);
      await inWindow(name, 'workbench.view.remote');
      await waitFor(
        'the extension to activate by the view’s call',
        () => sshActivations(logFile).length > 0,
        30_000,
      );
      deepStrictEqual(
        [
          before,
          sshActivations(logFile).map(event =>
            event.startsWith('onCommand:remote-internal.')
              ? 'remote-internal'
              : event,
          ),
        ],
        [[], ['remote-internal']],
        `the events: ${JSON.stringify(sshActivations(logFile))}`,
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
