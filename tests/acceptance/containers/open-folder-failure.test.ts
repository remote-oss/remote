import {deepStrictEqual} from 'node:assert';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  waitFor,
} from '../windows/harness.ts';
import {removeContainers, openFolderWindow} from '../windows/folder-windows.ts';
import {recentPlaceholder} from '../windows/platform-forms.ts';
import {
  answerDialog,
  answerFolderDialog,
  chooseQuickPickRow,
  panelTerminalsOf,
  quickPickFacts,
  quickPickRows,
  statusItem,
  toastDetails,
  waitForDialogReading,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {sampling} from '../windows/sampling.ts';

describe('F-0403 Open Folder in Container with an image that cannot be pulled (card coverage-71)', function () {
  this.timeout(600_000);

  it('F-0403 AC-21 (c71-pull-fails): after the folder pick and the Connecting to Dev Container (show log) notification, a configuration whose image cannot be pulled shows the setup error with the Dev Containers log terminal revealed with it, not during the pull, with with Edit devcontainer.json Locally, More Actions... and Retry as the primary button, and the four-item pick with Reload Window focused; Open Recent... opens core’s picker, no container exists and the configuration stays', async () => {
    const folder = devContainerFolder('c71-pull-fails', {
      name: 'Pull Fails',
      image: 'remote-oss-acceptance-missing:none',
    });
    const starter = await openFolderWindow(devContainerFolder('c71-starter'));
    try {
      const running = inWindow(starter, 'remote-containers.openFolder');
      running.catch(() => undefined);
      await answerFolderDialog(starter, folder);
      const name = 'c71-pull-fails';
      const sampler = sampling(name);
      await waitFor(
        'the connect’s progress notification',
        async () =>
          (await toastDetails(name)).some(
            toast => toast.message === 'Connecting to Dev Container (show log)',
          ),
        240_000,
      );
      const duringPull = (await panelTerminalsOf(name)).filter(
        each => each === 'Dev Containers',
      );
      const dialog = await waitForDialogReading(name, 240_000);
      const samples = await sampler.stop();
      const seen = {
        message: dialog.message,
        details: dialog.details,
        buttons: dialog.buttons,
        primary: dialog.primary,
        kind: dialog.kind,
        notified: samples.some(sample =>
          sample.toasts.some(
            toast => toast.message === 'Connecting to Dev Container (show log)',
          ),
        ),
        terminals: (await panelTerminalsOf(name)).filter(
          each => each === 'Dev Containers',
        ),
        duringPull,
      };
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      const pick = {
        placeholder: (await quickPickFacts(name))?.placeholder,
        rows: (await quickPickRows(name)).map(entry => [
          entry.label,
          entry.focused,
        ]),
        title: await windowTitle(name),
        indicator: (await statusItem(name, 'status.host')).text,
      };
      await chooseQuickPickRow(name, 'Open Recent...');
      await waitFor(
        'core’s Open Recent picker',
        async () =>
          (await quickPickFacts(name))?.placeholder === recentPlaceholder(),
        30_000,
      );
      deepStrictEqual(
        {
          seen,
          pick,
          containers: await devContainersOf(folder),
          configuration: existsSync(
            path.join(folder, '.devcontainer', 'devcontainer.json'),
          ),
        },
        {
          seen: {
            message: '',
            details: 'An error occurred setting up the container.',
            buttons: recoveryButtons(),
            primary: 'Retry',
            kind: 'error',
            notified: true,
            terminals: ['Dev Containers'],
            duringPull: [],
          },
          pick: {
            placeholder: 'Pick an action to help resolve the problem.',
            rows: [
              ['Reload Window', true],
              ['Edit devcontainer.json Locally', false],
              ['Open Recent...', false],
              ['Open Documentation', false],
            ],
            title: '[c71-pull-fails [Dev Container]]',
            indicator: 'Disconnected from Dev Container',
          },
          containers: [],
          configuration: true,
        },
      );
      await closeWindow(name);
    } finally {
      await closeWindow(starter).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
