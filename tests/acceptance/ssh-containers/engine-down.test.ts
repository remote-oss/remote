/**
 * @fileoverview Explore a Volume in a window on an SSH host while Docker is unreachable (card #3991, F-0705 AC-16b):
 * the dialog is the one of a window that already has a remote, with Retry, Close Remote and More Actions... and no
 * Cancel, and Retry shows it again while the daemon is still down.
 */

import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  variable,
  waitFor,
  windowEvents,
} from '../windows/harness.ts';
import {daemonDownExe} from '../windows/docker-exe-stand-in.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  allQuickPickRows,
  answerDialog,
  pressEscape,
  quickPickFacts,
  waitForDialog,
} from '../windows/renderer.ts';

/** The dialog's buttons in the order the platform's dialog shows them: Windows puts the default one first. */
const BUTTONS =
  process.platform === 'win32'
    ? ['Retry', 'Close Remote', 'More Actions...']
    : ['Close Remote', 'More Actions...', 'Retry'];
const COMMAND = 'remote-containers.inspectVolume';
const NAME = 'c3991-remote-down';
const MORE = 'c3991-remote-more';
const CLOSE = 'c3991-remote-close';

/** A `docker` (a `docker.exe` on Windows, where an extensionless script cannot be spawned) for `dev.containers.dockerPath` that says the daemon is not there. */
function daemonDownProgram(): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), NAME);
  mkdirSync(folder, {recursive: true});
  if (process.platform === 'win32') {
    return daemonDownExe(folder);
  }
  const program = path.join(folder, 'docker');
  writeFileSync(
    program,
    `#!/bin/sh
echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2
exit 1
`,
  );
  chmodSync(program, 0o755);
  return program;
}

const DETAIL =
  'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.';

/** Runs `run` in a window on the SSH host whose Docker is down, and puts everything back. */
async function inDownWindow(
  name: string,
  steps: () => Promise<void>,
): Promise<void> {
  const program = daemonDownProgram();
  await onHost('mkdir', '-p', `/home/harness/${name}`);
  await setUserSetting('dev.containers.dockerPath', program);
  await openWindow('harness', name);
  try {
    inWindow(name, COMMAND).catch(() => undefined);
    await steps();
  } finally {
    await closeWindow(name).catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    rmSync(path.dirname(program), {recursive: true, force: true});
  }
}

describe('Explore a Volume in a window on an SSH host with Docker down (card #3991)', function () {
  this.timeout(600_000);

  it('F-0705 AC-16b (c3991-remote-down): the dialog offers Retry, Close Remote and More Actions... and no Cancel, and Retry shows it again', async () => {
    await inDownWindow(NAME, async () => {
      const first = await waitForDialog(NAME);
      await answerDialog(NAME, 'Retry');
      const again = await waitForDialog(NAME);
      await pressEscape(NAME);
      deepStrictEqual(
        [first, again],
        Array.from({length: 2}, () => ({
          message: '',
          details: DETAIL,
          buttons: BUTTONS,
        })),
      );
    });
  });

  it('F-0705 AC-16b (c3991-remote-more): More Actions... opens the pick of Retry, Open Recent... and Open Documentation', async () => {
    await inDownWindow(MORE, async () => {
      await waitForDialog(MORE);
      await answerDialog(MORE, 'More Actions...');
      await waitFor(
        'the pick of More Actions...',
        async () => (await quickPickFacts(MORE)) !== undefined,
        30_000,
      );
      const labels = (await allQuickPickRows(MORE)).map(entry => entry.label);
      await pressEscape(MORE);
      deepStrictEqual(labels, [
        'Retry',
        'Open Recent...',
        'Open Documentation',
      ]);
    });
  });

  it('F-0705 AC-16b (c3991-remote-close): Close Remote ends the window’s connection: its extension host deactivates', async () => {
    await inDownWindow(CLOSE, async () => {
      await waitForDialog(CLOSE);
      const before = windowEvents(CLOSE).length;
      await answerDialog(CLOSE, 'Close Remote');
      await waitFor(
        'the window to end its connection',
        () =>
          Promise.resolve(
            windowEvents(CLOSE)
              .slice(before)
              .some(each => each.event === 'deactivated'),
          ),
        60_000,
      );
    });
  });
});
