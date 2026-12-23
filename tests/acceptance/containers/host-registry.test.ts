/**
 * @fileoverview F-0206's host requirements of an image the registry can describe: the dialog comes before the image
 * is pulled, and Cancel leaves it unpulled.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {closeWindow, devContainerFolder, inWindow} from '../windows/harness.ts';
import {answerDialog, dialogOf, notifications} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {cliReadsImageWithoutPull} from '../windows/platform-forms.ts';

const execFileAsync = promisify(execFile);

const REFERENCE = 'alpine:3.22';

const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** Whether the run's daemon lists a pull between `since`, in seconds since the epoch, and now. */
async function pulled(since: number): Promise<boolean> {
  const {stdout} = await execFileAsync('docker', [
    'events',
    '--since',
    String(since),
    '--until',
    String(Math.floor(Date.now() / 1000) + 1),
    '--filter',
    'type=image',
    '--filter',
    'event=pull',
    '--format',
    '{{.Actor.ID}}',
  ]);
  return stdout.trim() !== '';
}

/** Whether the run's daemon holds the image `reference` locally. */
function local(reference: string): Promise<boolean> {
  return execFileAsync('docker', [
    'image',
    'inspect',
    '--format',
    '{{.Id}}',
    reference,
  ]).then(
    () => true,
    () => false,
  );
}

describe('Host requirements of an image the registry can describe (card #5568, F-0206)', function () {
  this.timeout(600_000);

  it('F-0206 AC-37 (c5568-dialog-before-pull): an image that is not local and that the registry describes shows the requirements dialog before any pull and before Connecting to Dev Container, and Cancel leaves it unpulled', async function () {
    if (!cliReadsImageWithoutPull()) {
      this.skip();
    }
    await execFileAsync('docker', ['image', 'rm', REFERENCE]).catch(
      () => undefined,
    );
    const folder = devContainerFolder('c5568-before-pull', {
      name: 'c5568-before-pull',
      image: REFERENCE,
      hostRequirements: {cpus: 4096},
    });
    try {
      const name = await openFolderWindow(folder);
      const since = Math.floor(Date.now() / 1000);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const connecting = new Set<string>();
      const deadline = Date.now() + 300_000;
      let dialog = await dialogOf(name);
      while (dialog === undefined) {
        if (Date.now() > deadline) {
          throw new Error(`no dialog in window ${name} within 300 s`);
        }
        for (const text of await notifications(name)) {
          if (text.startsWith('Connecting to Dev Container')) {
            connecting.add(text);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 200));
        dialog = await dialogOf(name);
      }
      const pulledAtDialog = await pulled(since);
      const localAtDialog = await local(REFERENCE);
      await answerDialog(name, 'Cancel');
      await running;
      deepStrictEqual(
        {
          message: dialog.message,
          connecting: [...connecting],
          pulledAtDialog,
          localAtDialog,
          pulledAfterCancel: await pulled(since),
          localAfterCancel: await local(REFERENCE),
        },
        {
          message: MESSAGE,
          connecting: [],
          pulledAtDialog: false,
          localAtDialog: false,
          pulledAfterCancel: false,
          localAfterCancel: false,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
      await execFileAsync('docker', ['image', 'rm', REFERENCE]).catch(
        () => undefined,
      );
    }
  });
});
