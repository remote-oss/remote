import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerFolderDialog,
  dialogOf,
  pageCount,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** The limits a container's host configuration holds, as the engine reports them. */
async function limitsOf(containerId: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{.HostConfig.NanoCpus}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}}',
    containerId,
  ]);
  return stdout.trim();
}

describe('Open Folder in Container from a connected window, over host requirements (card #5546, F-0206)', function () {
  this.timeout(600_000);

  it('F-0206 AC-51 (c5546-from-connected): Open Folder in Container from a connected window asks about the target while the window is connected, Cancel leaves it on its container, and Continue switches that window to the target, asks to trust it and connects to a new container with no limit', async () => {
    const source = devContainerFolder('c5546-source', {
      name: 'c5546-source',
      hostRequirements: {cpus: 1},
    });
    const target = devContainerFolder('c5546-target', {
      name: 'c5546-target',
      hostRequirements: {cpus: 4096},
    });
    let name = '';
    try {
      name = await openFolderWindow(source);
      const opening = inWindow(name, 'remote-containers.reopenInContainer');
      opening.catch(() => undefined);
      await waitForDialog(name, 120_000);
      await answerDialog(name, 'Trust Folder & Continue');
      await connectedToContainer(name);
      const [sourceId = ''] = await devContainersOf(source);
      const title = await windowTitle(name);
      const pagesBefore = await pageCount();
      const running = inWindow(name, 'remote-containers.openFolder');
      running.catch(() => undefined);
      await answerFolderDialog(name, target);
      const dialog = await waitForDialog(name, 120_000);
      const asked = {
        message: dialog.message,
        sameTitle: (await windowTitle(name)) === title,
      };
      await answerDialog(name, 'Cancel');
      await running;
      const cancelled = {
        connected: (await windowState(name)).remoteName === 'dev-container',
        sameContainer: (await devContainersOf(source)).join() === sourceId,
        targetContainers: (await devContainersOf(target)).length,
        pages: (await pageCount()) === pagesBefore,
      };
      const again = inWindow(name, 'remote-containers.openFolder');
      again.catch(() => undefined);
      await answerFolderDialog(name, target);
      await waitForDialog(name, 120_000);
      await answerDialog(name, 'Continue');
      // The window switches: the target's trust question shows in it, and the editor has no page more than before (a window that reloads in place keeps its page).
      await waitFor(
        'the target window to ask whether to trust its folder',
        async () =>
          (
            await dialogOf('c5546-target').catch(() => undefined)
          )?.buttons.includes('Trust Folder & Continue') === true,
        120_000,
      );
      const samePages = (await pageCount()) === pagesBefore;
      await answerDialog('c5546-target', 'Trust Folder & Continue');
      await connectedToContainer('c5546-target');
      const [targetId = ''] = await devContainersOf(target);
      deepStrictEqual(
        {
          asked,
          cancelled,
          samePages,
          switched: [
            targetId !== '' && targetId !== sourceId,
            await limitsOf(targetId),
          ],
        },
        {
          asked: {message: MESSAGE, sameTitle: true},
          cancelled: {
            connected: true,
            sameContainer: true,
            targetContainers: 0,
            pages: true,
          },
          samePages: true,
          switched: [true, '0 0 0'],
        },
      );
    } finally {
      for (const each of ['c5546-target', name]) {
        await closeWindow(each).catch(() => undefined);
      }
      await removeContainers(source).catch(() => undefined);
      await removeContainers(target).catch(() => undefined);
    }
  });
});
