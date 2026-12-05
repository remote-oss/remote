/**
 * @fileoverview Reopen in Container in a window on an SSH host whose dev container cannot be built (card #3245,
 * F-1302 AC-27): the failure dialog offers Edit devcontainer.json in SSH, More Actions... and Retry, with no Close
 * Remote and no Recovery Container, and Edit devcontainer.json in SSH leaves the folder's SSH window with the
 * configuration and the attempt's log open in two editor groups and nothing else on screen.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  waitFor,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  editorGroupLabels,
  notifications,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';

const NAME = 'c1302-reopen-fails-ssh';
const COMMAND = 'remote-containers.reopenInContainer';

describe('Reopen in Container in a window on an SSH host that cannot build (card #3245)', function () {
  this.timeout(600_000);

  it('F-1302 AC-27 (c1302-reopen-fails-ssh): the failure dialog offers Edit devcontainer.json in SSH, More Actions... and Retry, and Edit devcontainer.json in SSH leaves the SSH window with the configuration and the log in two groups and no dialog or notification', async () => {
    const folder = `/home/harness/${NAME}`;
    await onHost('rm', '-rf', folder);
    await onHost('mkdir', '-p', `${folder}/.devcontainer`);
    await onHost(
      'sh',
      '-c',
      `printf '%s' '{"image": "x"}' > ${folder}/.devcontainer/devcontainer.json`,
    );
    await openWindow('harness', NAME);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(NAME, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        60_000,
      );
      inWindow(NAME, COMMAND).catch(() => undefined);
      const dialog = await waitForDialog(NAME, 300_000);
      await answerDialog(NAME, 'Edit devcontainer.json in SSH');
      await waitFor(
        'the two editor groups of the SSH window',
        async () =>
          (await windowTitle(NAME).catch(() => '')).includes(
            '[SSH: harness]',
          ) && (await editorGroupLabels(NAME).catch(() => [])).length === 2,
        120_000,
      );
      const groups = await editorGroupLabels(NAME);
      deepStrictEqual(
        {
          buttons: dialog.buttons,
          titled: (await windowTitle(NAME)).includes(`${NAME} [SSH: harness]`),
          configuration: groups[0],
          logTabs: groups[1]?.length,
          dialogLeft: await waitForDialog(NAME, 2000).then(
            () => true,
            () => false,
          ),
          notices: await notifications(NAME),
        },
        {
          buttons: coreButtons([
            'Edit devcontainer.json in SSH',
            'More Actions...',
            'Retry',
          ]),
          titled: true,
          configuration: ['devcontainer'],
          logTabs: 1,
          dialogLeft: false,
          notices: [],
        },
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
    }
  });
});
