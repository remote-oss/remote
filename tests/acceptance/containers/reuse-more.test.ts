import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {existsSync, mkdirSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  reloadWindow,
  reopenInContainer,
  reopenStarted,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  editorTabs,
  notifications,
  pageText,
  statusItem,
  type ShownDialog,
  waitForDialog,
  waitForDialogReading,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import type {DialogReading} from '../windows/dialog-reading.ts';
import {
  containerLabel,
  coreButtons,
  engineSuffix,
  labelNote,
} from '../windows/platform-forms.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {
  activations,
  openFolderWindow,
  openWorkspaceWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

const execFileAsync = promisify(execFile);

/** The string of the editor's table that the failed-setup dialog shows, and F-0410's three buttons, sorted. */
const S034 = 'An error occurred setting up the container.';
const RECOVERY_BUTTONS = [...recoveryButtons()].sort();

/** How long a connected window is left before its container is removed from outside. */
const SETTLE_MILLISECONDS = 8000;

/** How long a connect that ends in a dialog takes. */
const DIALOG_MILLISECONDS = 180_000;

/** The output of `docker` run with `parameters`, trimmed. */
async function docker(...parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', parameters);
  return stdout.trim();
}

/** The one container of `folder`; it fails when the number is not one. */
async function containerOf(folder: string): Promise<string> {
  const containers = await devContainersOf(folder);
  const [containerId] = containers;
  if (containerId === undefined || containers.length !== 1) {
    throw new Error(
      `expected one container of ${folder}, found ${String(containers.length)}`,
    );
  }
  return containerId;
}

/** The dialog's message, details and sorted buttons. */
function sayingOf(dialog: ShownDialog): {
  message: string;
  details: string;
  buttons: string[];
} {
  return {
    message: dialog.message,
    details: dialog.details,
    buttons: [...dialog.buttons].sort(),
  };
}

/** Opens `folder` in a window, reopens it in its container, and gives the window's name. */
async function reopened(folder: string): Promise<string> {
  const name = await openFolderWindow(folder);
  await reopenInContainer(name);
  return name;
}

/** The start time of container `containerId`, from `docker inspect`. */
function startedAt(containerId: string): Promise<string> {
  return docker('inspect', '-f', '{{.State.StartedAt}}', containerId);
}

/** Lets window `name` finish the background stage of its connect, which a stop during it would cut short. */
async function settled(name: string): Promise<void> {
  await waitFor(
    `window ${name} to show the connected indicator without the Configuring text`,
    async () =>
      !(await pageText(name)).includes('Configuring Dev Container (show log)'),
    120_000,
  );
}

/** Waits until window `name` reads the disconnected indicator under the configuration's name `containerName`. */
async function disconnected(
  name: string,
  containerName: string,
): Promise<void> {
  await waitFor(
    `window ${name} to read Disconnected from Dev Container: ${containerName} (${labelNote(containerName)})`,
    async () =>
      (await statusItem(name, 'status.host')).text ===
      `Disconnected from ${containerLabel(containerName)}`,
    60_000,
  );
}

describe('F-0409 the container of a folder: stops, removals, failures and workspaces (card containers-52)', function () {
  this.timeout(900_000);

  /** Opens a window on a new folder, removes or stops its container from outside, and gives the dialog that follows. */
  async function goneFromOutside(
    label: string,
    configuration: string,
    removal: 'remove' | 'stop',
  ): Promise<{
    folder: string;
    name: string;
    containerId: string;
    saying: DialogReading;
    withinFiveSeconds: boolean;
  }> {
    const folder = devContainerFolder(label, {name: configuration});
    const name = await reopened(folder);
    const containerId = await containerOf(folder);
    await settled(name);
    // Core draws no dialog for a permanent failure in about the first seconds after the connect.
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    await (removal === 'remove'
      ? docker('rm', '-f', containerId)
      : docker('stop', containerId));
    const began = Date.now();
    const dialog = await waitForDialogReading(name, 30_000);
    return {
      folder,
      name,
      containerId,
      saying: dialog,
      withinFiveSeconds: (Date.now() - began) / 1000 < 5,
    };
  }

  /** What core's dialog for a connection that cannot be restored shows: its error icon, its buttons in order, the primary one. */
  const CANNOT_RECONNECT: DialogReading = {
    message: '',
    details: 'Cannot reconnect. Please reload the window.',
    buttons: coreButtons(['Cancel', 'Reload Window']),
    primary: 'Reload Window',
    kind: 'error',
  };

  it('F-0409 AC-12 (r12): a container removed outside the editor gives core’s Cannot reconnect dialog within a few seconds, and Reload Window creates a new container silently', async () => {
    const removed = await goneFromOutside(
      'c52-removed',
      'Removed One',
      'remove',
    );
    try {
      await answerDialog(removed.name, 'Reload Window');
      await connectedToContainer(removed.name, DIALOG_MILLISECONDS);
      const created = await devContainersOf(removed.folder);
      deepStrictEqual(
        [
          removed.saying,
          removed.withinFiveSeconds,
          created.length === 1 && created[0] !== removed.containerId,
          await dialogOf(removed.name),
          await notifications(removed.name),
        ],
        [CANNOT_RECONNECT, true, true, undefined, []],
      );
      await closeWindow(removed.name);
    } finally {
      await removeContainers(removed.folder);
    }
  });

  it('F-0409 AC-12 (r12-cancel): Cancel on that dialog leaves the window disconnected under its name and the container removed', async () => {
    const removed = await goneFromOutside(
      'c52-removed-cancel',
      'Removed One',
      'remove',
    );
    try {
      await answerDialog(removed.name, 'Cancel');
      await disconnected(removed.name, 'Removed One');
      deepStrictEqual(
        [
          removed.saying,
          withoutAdministratorMark(await windowTitle(removed.name)),
          await devContainersOf(removed.folder),
        ],
        [
          CANNOT_RECONNECT,
          `[c52-removed-cancel [Dev Container: Removed One${engineSuffix()}]]`,
          [],
        ],
      );
      await closeWindow(removed.name);
    } finally {
      await removeContainers(removed.folder);
    }
  });

  it('F-0409 AC-9 (r9): a container stopped outside the editor gives core’s Cannot reconnect dialog, and Reload Window connects the window to the same container, restarted, with no message', async () => {
    const stopped = await goneFromOutside('c52-stopped', 'Stopped One', 'stop');
    try {
      await answerDialog(stopped.name, 'Reload Window');
      await connectedToContainer(stopped.name, DIALOG_MILLISECONDS);
      deepStrictEqual(
        [
          stopped.saying,
          stopped.withinFiveSeconds,
          await devContainersOf(stopped.folder),
          await docker(
            'inspect',
            '-f',
            '{{.State.Status}}',
            stopped.containerId,
          ),
          await dialogOf(stopped.name),
          await notifications(stopped.name),
        ],
        [
          CANNOT_RECONNECT,
          true,
          [stopped.containerId],
          'running',
          undefined,
          [],
        ],
      );
      await closeWindow(stopped.name);
    } finally {
      await removeContainers(stopped.folder);
    }
  });

  it('F-0409 AC-9 (r9-cancel): Cancel on that dialog leaves the window disconnected under its name and the container stopped', async () => {
    const stopped = await goneFromOutside(
      'c52-stopped-cancel',
      'Stopped One',
      'stop',
    );
    try {
      await answerDialog(stopped.name, 'Cancel');
      await disconnected(stopped.name, 'Stopped One');
      deepStrictEqual(
        [
          stopped.saying,
          withoutAdministratorMark(await windowTitle(stopped.name)),
          await devContainersOf(stopped.folder),
          await docker(
            'inspect',
            '-f',
            '{{.State.Status}}',
            stopped.containerId,
          ),
        ],
        [
          CANNOT_RECONNECT,
          `[c52-stopped-cancel [Dev Container: Stopped One${engineSuffix()}]]`,
          [stopped.containerId],
          'exited',
        ],
      );
      await closeWindow(stopped.name);
    } finally {
      await removeContainers(stopped.folder);
    }
  });

  it('F-0409 AC-33 (r33): a window reloaded while its devcontainer.json is gone shows the generic dialog soon, the container untouched; Retry shows it again while the file is gone, and connects to the same container with no message once the file is back', async () => {
    const folder = devContainerFolder('c52-config-gone', {name: 'Config Gone'});
    const configuration = path.join(
      folder,
      '.devcontainer',
      'devcontainer.json',
    );
    try {
      const name = await reopened(folder);
      const containerId = await containerOf(folder);
      await settled(name);
      const started = await startedAt(containerId);
      renameSync(configuration, `${configuration}.away`);
      const reloaded = Date.now();
      await reloadWindow(name);
      const dialog = await waitForDialog(name, 60_000);
      const seconds = (Date.now() - reloaded) / 1000;
      const shown = {
        saying: sayingOf(dialog),
        soon: seconds <= 15 ? true : seconds,
        indicator: (await statusItem(name, 'status.host')).text,
        title: await windowTitle(name),
        started: (await startedAt(containerId)) === started,
      };
      const missing = activations(name);
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to activate again`,
        () => activations(name) > missing,
        60_000,
      );
      const again = await waitForDialog(name, 60_000);
      renameSync(`${configuration}.away`, configuration);
      const restored = activations(name);
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to activate once more`,
        () => activations(name) > restored,
        60_000,
      );
      await connectedToContainer(name, DIALOG_MILLISECONDS);
      deepStrictEqual(
        [
          shown,
          sayingOf(again),
          await devContainersOf(folder),
          await dialogOf(name),
          await notifications(name),
        ],
        [
          {
            saying: {message: '', details: S034, buttons: RECOVERY_BUTTONS},
            soon: true,
            indicator: 'Opening Remote...',
            title: `[c52-config-gone [Dev Container: Config Gone${engineSuffix()}]]`,
            started: true,
          },
          {message: '', details: S034, buttons: RECOVERY_BUTTONS},
          [containerId],
          undefined,
          [],
        ],
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-43 (r43): Edit devcontainer.json Locally on that dialog reopens the folder locally with an editor for the missing file, creates no file and leaves the container running', async () => {
    const folder = devContainerFolder('c52-config-gone-edit', {
      name: 'Config Gone Edit',
      shutdownAction: 'none',
    });
    const configuration = path.join(
      folder,
      '.devcontainer',
      'devcontainer.json',
    );
    try {
      const name = await reopened(folder);
      const containerId = await containerOf(folder);
      await settled(name);
      renameSync(configuration, `${configuration}.away`);
      await reloadWindow(name);
      await waitForDialog(name, 60_000);
      const activated = activations(name);
      await answerDialog(name, 'Edit devcontainer.json Locally');
      await waitFor(
        `window ${name} to activate in its local folder`,
        () => activations(name) > activated,
        30_000,
      );
      await waitFor(
        `window ${name} to show an editor for the missing file`,
        async () =>
          (await editorTabs(name)).some(
            editor => editor.active && editor.label.startsWith('devcontainer'),
          ),
        30_000,
      );
      // Core draws the missing file's placeholder after the tab is active, so the row waits for it before reading.
      await waitFor(
        `window ${name} to draw the missing file's placeholder`,
        async () => /file was not found/i.test(await pageText(name)),
        30_000,
      );
      deepStrictEqual(
        [
          existsSync(configuration),
          /file was not found/i.test(await pageText(name)),
          (await windowState(name)).remoteName,
          await docker(
            'inspect',
            '--format',
            '{{.State.Running}}',
            containerId,
          ),
        ],
        [false, true, null, 'true'],
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-40, AC-46 (r40): a matching container whose main process exits at once, exited or restarting, is the one chosen again, with the generic dialog and no replacement', async () => {
    const seen: Array<Record<string, unknown>> = [];
    for (const [folderName, extra, expectedState] of [
      ['c52-exits-at-once', {}, 'exited'],
      [
        'c52-restarting',
        {runArgs: [...runLabelArguments(), '--restart', 'always']},
        'restarting',
      ],
    ] as const) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        image: undefined,
        build: {dockerfile: 'Dockerfile'},
        overrideCommand: false,
        ...extra,
      });
      mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
      writeFileSync(
        path.join(folder, '.devcontainer', 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nCMD ["true"]\n`,
      );
      try {
        const name = await openFolderWindow(folder);
        await reopenStarted(name);
        const first = await waitForDialog(name, DIALOG_MILLISECONDS);
        const [containerId = ''] = await devContainersOf(folder);
        await waitFor(
          `container ${containerId} to be ${expectedState}`,
          async () =>
            (await docker(
              'inspect',
              '-f',
              '{{.State.Status}}',
              containerId,
            )) === expectedState,
          30_000,
        );
        const activated = activations(name);
        await answerDialog(name, 'Retry');
        await waitFor(
          `window ${name} to activate again`,
          () => activations(name) > activated,
          60_000,
        );
        const again = await waitForDialog(name, DIALOG_MILLISECONDS);
        seen.push({
          folderName,
          shown: [sayingOf(first), sayingOf(again)],
          containers: await devContainersOf(folder).then(each =>
            each.map(each2 => (each2 === containerId ? 'same' : 'new')),
          ),
          // A restarting container is exited and running by turns; one that exits at once stays exited.
          stayed:
            expectedState === 'exited'
              ? await docker('inspect', '-f', '{{.State.Status}}', containerId)
              : 'restarting-policy',
        });
        await closeWindow(name);
      } finally {
        await removeContainers(folder);
      }
    }
    const shown = {message: '', details: S034, buttons: RECOVERY_BUTTONS};
    deepStrictEqual(seen, [
      {
        folderName: 'c52-exits-at-once',
        shown: [shown, shown],
        containers: ['same'],
        stayed: 'exited',
      },
      {
        folderName: 'c52-restarting',
        shown: [shown, shown],
        containers: ['same'],
        stayed: 'restarting-policy',
      },
    ]);
  });

  it('F-0409 AC-47 (r47): a window on a workspace file inside a folder with a configuration connects to the folder’s container, and the same container starts again after leaving', async () => {
    const folder = devContainerFolder('c52-workspace-file', {
      name: 'Workspace File',
    });
    const file = path.join(folder, 'one.code-workspace');
    writeFileSync(file, JSON.stringify({folders: [{path: '.'}]}));
    try {
      const first = await openWorkspaceWindow(file);
      await reopenInContainer(first);
      const containerId = await containerOf(folder);
      const label = await docker(
        'inspect',
        '-f',
        '{{index .Config.Labels "devcontainer.local_folder"}}',
        containerId,
      );
      await closeWindow(first);
      await docker('stop', containerId);
      const second = await openWorkspaceWindow(file);
      await reopenInContainer(second);
      deepStrictEqual(
        [
          label,
          await devContainersOf(folder),
          await docker('inspect', '-f', '{{.State.Status}}', containerId),
        ],
        [editorFolderOf(folder), [containerId], 'running'],
      );
      await closeWindow(second);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0417 AC-45 (c91-two-windows): a second window on the folder of a connected window, which has a name of its own, stays local and unchanged when it runs Reopen in Container, and no second container is made', async () => {
    const folder = devContainerFolder('c91-two-windows', {name: 'Two Windows'});
    try {
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      const second = await openFolderWindow(folder);
      const titleBefore = withoutAdministratorMark(await windowTitle(second));
      const mark = containersLog().length;
      await startInWindow(second, 'remote-containers.reopenInContainer');
      await waitFor(
        'the second window to read its configuration',
        () =>
          Promise.resolve(
            containersLogSince(mark).some(line =>
              line.startsWith('Reading configuration:'),
            ),
          ),
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      deepStrictEqual(
        {
          names: [first, second],
          secondRemote: (await windowState(second)).remoteName,
          titleBefore,
          titleAfter: withoutAdministratorMark(await windowTitle(second)),
          dialog: await dialogOf(second),
          notifications: await notifications(second),
          firstRemote: (await windowState(first)).remoteName,
          containers: (await devContainersOf(folder)).length,
        },
        {
          names: ['c91-two-windows', 'c91-two-windows-2'],
          secondRemote: null,
          titleBefore: '[c91-two-windows]',
          titleAfter: '[c91-two-windows]',
          dialog: undefined,
          notifications: [
            'Folder contains a Dev Container configuration file. Reopen folder to develop in a container (learn more).',
          ],
          firstRemote: 'dev-container',
          containers: 1,
        },
      );
      await closeWindow(second);
      await closeWindow(first);
    } finally {
      await removeContainers(folder);
    }
  });
});
