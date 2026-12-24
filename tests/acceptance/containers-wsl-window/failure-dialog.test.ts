/**
 * @fileoverview The failure dialog of a Remote - WSL window whose dev container build fails (card #6024, F-0410
 * AC-23): its single edit button names WSL, More Actions... offers Locally and in WSL together, and the WSL edit
 * reopens the folder in the distro with the configuration and the build's log open.
 */

import {deepStrictEqual} from 'node:assert';
import {activeEditorOf, waitFor, windowState} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  dialogOf,
  editorGroups,
  primaryButtonOf,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  configurationOf,
  failedBuildWindow,
  failingFolder,
  removed,
} from './wsl-window-support.ts';

/** How long the reopen in the distro may take to show the configuration and the log. */
const EDIT_MILLISECONDS = 120_000;

describe('A failed build from a Remote - WSL window (card #6024)', function () {
  this.timeout(1_200_000);

  it('F-0410 AC-23 (c6024-wsl-dialog): the dialog offers Edit devcontainer.json in WSL, More Actions... and Retry, with Retry primary', async () => {
    const folder = failingFolder('c6024-wsl-dialog');
    let name = '';
    try {
      name = await failedBuildWindow(folder);
      deepStrictEqual(
        {
          buttons: (await dialogOf(name))?.buttons,
          primary: await primaryButtonOf(name),
        },
        {
          buttons: coreButtons([
            'Edit devcontainer.json in WSL',
            'More Actions...',
            'Retry',
          ]),
          primary: 'Retry',
        },
      );
    } finally {
      await removed(name, folder);
    }
  });

  it('F-0410 AC-23 (c6024-wsl-pick): More Actions... offers Edit devcontainer.json Locally and Edit devcontainer.json in WSL together, in that order', async () => {
    const folder = failingFolder('c6024-wsl-pick');
    let name = '';
    try {
      name = await failedBuildWindow(folder);
      await answerDialog(name, 'More Actions...');
      const pick = await waitForQuickPick(name, 30_000);
      deepStrictEqual(
        pick.items.filter(item => item.startsWith('Edit devcontainer.json')),
        ['Edit devcontainer.json Locally', 'Edit devcontainer.json in WSL'],
      );
    } finally {
      await removed(name, folder);
    }
  });

  it('F-0410 AC-23 (c6024-wsl-edit): Edit devcontainer.json in WSL reopens the folder in the distro with the configuration open and the build’s log in a second group', async () => {
    const folder = failingFolder('c6024-wsl-edit');
    let name = '';
    try {
      name = await failedBuildWindow(folder);
      await answerDialog(name, 'Edit devcontainer.json in WSL');
      // The agent runs on the client and reads the distro file's path with the client's separators: only those change, so a wrong file still differs.
      await waitFor(
        `window ${name} to show the configuration`,
        async () =>
          (await activeEditorOf(name))?.replaceAll('\\', '/') ===
          configurationOf(folder),
        EDIT_MILLISECONDS,
      );
      // A value, not a throw: the one comparison then shows the remote even when the log never comes beside it.
      const beside = await waitFor(
        `window ${name} to show the configuration beside the build’s log`,
        async () => (await editorGroups(name)).length === 2,
        EDIT_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      );
      const [, second = []] = await editorGroups(name);
      deepStrictEqual(
        {
          remoteName: (await windowState(name)).remoteName,
          beside,
          second: second.map(entry =>
            entry.label.startsWith('dev-containers-attempt-'),
          ),
        },
        {remoteName: 'wsl', beside: true, second: [true]},
      );
    } finally {
      await removed(name, folder);
    }
  });
});
