/**
 * @fileoverview Reopen in Container in a window on an SSH host whose `dev.containers.dockerPath` names a program that is
 * not there (card #4902, F-0201 AC-13): the remote host's dialog, with OK alone, on every attempt.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialogReading} from '../windows/renderer.ts';

const NAME = 'c4902-ssh-missing';
const PROGRAM = 'docker-c4902-missing';

describe('Reopen in Container on an SSH host with a Docker program that is not there (card #4902)', function () {
  this.timeout(600_000);

  it('F-0201 AC-13 (c4902-ssh-missing-part): a name other than docker that the host lacks shows S145 with the name and OK alone on every attempt, and OK leaves the window on the host', async () => {
    const folder = `/home/harness/${NAME}`;
    await onHost('rm', '-rf', folder);
    await onHost('mkdir', '-p', `${folder}/.devcontainer`);
    await onHost(
      'sh',
      '-c',
      `printf '%s' '{"image": "x"}' > ${folder}/.devcontainer/devcontainer.json`,
    );
    await setUserSetting('dev.containers.dockerPath', PROGRAM);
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
      const shown: unknown[] = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(NAME, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        shown.push(await waitForDialogReading(NAME, 60_000));
        await answerDialog(NAME, 'OK');
        await running.catch(() => undefined);
      }
      deepStrictEqual(
        {shown, remoteName: (await windowState(NAME)).remoteName},
        {
          shown: Array.from({length: 2}, () => ({
            message: 'Docker version 17.12.0 or later required on remote host.',
            details: `Command not found: '${PROGRAM}'.`,
            buttons: ['OK'],
            primary: 'OK',
            kind: 'error',
          })),
          remoteName: 'ssh-remote',
        },
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await setUserSetting('dev.containers.dockerPath', undefined);
      await onHost('rm', '-rf', folder);
    }
  });
});
