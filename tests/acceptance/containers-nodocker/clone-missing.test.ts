/**
 * @fileoverview F-0704 AC-19 with no `docker` on the editor's PATH (card #4185): a clone into a volume starts no
 * bootstrap: no `vsc-volume-bootstrap` image is tagged and no bootstrap container is created, as `docker events` reports
 * them from before the command to after the dialog. The clone command's own answer
 * is the missing-Docker dialog (F-0201 AC-15's), which Cancel closes. Windows has its own dialog for an absent Docker
 * (7.E10), so this row runs on Linux and macOS.
 */

import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {closeWindow, startInWindow, windowState} from '../windows/harness.ts';
import {openMemoryWindow, setUserSetting} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {
  dockerFolderInWindow,
  putDockerBack,
} from '../windows/docker-on-path.ts';

/** The missing-Docker dialog's message (S146). */
const MESSAGE = 'Docker version 17.12.0 or later required.';

/** The clone's own warning, which comes before the engine is checked, once for a profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** What the engine did with the bootstrap while a watch ran: the tags its image got and the containers made from it. */
function watchBootstrap(): {stop(): string[]} {
  const events: string[] = [];
  const watching = spawn(
    'docker',
    [
      'events',
      '--filter',
      'image=vsc-volume-bootstrap',
      '--filter',
      'type=image',
      '--filter',
      'type=container',
      '--filter',
      'event=tag',
      '--filter',
      'event=create',
      '--format',
      '{{.Type}} {{.Action}}',
    ],
    {stdio: ['ignore', 'pipe', 'ignore']},
  );
  watching.stdout.setEncoding('utf8');
  watching.stdout.on('data', (chunk: string) => {
    events.push(...chunk.split('\n').filter(line => line !== ''));
  });
  return {
    stop: () => {
      watching.kill();
      return events;
    },
  };
}

describe('a clone into a volume with no docker on the PATH (card #4185, F-0704 AC-19)', function () {
  this.timeout(600_000);

  it('F-0704 AC-19 (c0704-no-docker-clone): the clone command builds no bootstrap image and starts no bootstrap container', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    await setUserSetting('dev.containers.dockerPath', undefined);
    const watch = watchBootstrap();
    const name = await openMemoryWindow();
    try {
      const onPath = await dockerFolderInWindow(name);
      await startInWindow(
        name,
        'remote-containers.openRepositoryInUniqueVolume',
      );
      let dialog = await waitForDialog(name, 120_000);
      if (dialog.message === CLONE_WARNING) {
        await answerDialog(name, 'Got It');
        dialog = await waitForDialog(name, 120_000);
      }
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {
          onPath,
          missing: dialog.message === MESSAGE,
          remoteName: (await windowState(name)).remoteName,
          events: watch.stop(),
        },
        {onPath: undefined, missing: true, remoteName: null, events: []},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
