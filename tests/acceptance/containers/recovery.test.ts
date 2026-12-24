import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {
  activeEditorOf,
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  OLD_GLIBC_IMAGE,
  openWindowNames,
  reloadWindow,
  reopenInContainer,
  connectedToContainer,
  containersLog,
  containersLogSince,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogDetailLines,
  dialogHasMessageLine,
  dialogOf,
  dialogReadingOf,
  editorGroups,
  pageAddresses,
  paletteRows,
  pressEscape,
  primaryButtonOf,
  quickPickOf,
  quickPickRows,
  rememberPageAt,
  type ShownDialog,
  statusItem,
  windowTitle,
  withoutAdministratorMark,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  missingDockerReading,
  recoveryDialog,
  type DialogReading,
  recoveryButtons,
} from '../windows/dialog-reading.ts';
import {dockerObjects, dockerVolumes} from './resolve-support.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {scriptProgram} from '../windows/script-program.ts';
import {
  pickedContainerAmong,
  removeGroup,
  started,
} from '../windows/attach-support.ts';

const execFileAsync = promisify(execFile);

/** Waits until no quick pick is open in window `name`: Escape closes one a moment after the key. */
async function quickInputClosed(name: string): Promise<void> {
  await waitFor(
    `the quick pick of window ${name} to close`,
    async () => (await quickPickOf(name)) === undefined,
    30_000,
  );
}

/** The two items of the remote indicator menu that remote-ssh adds, between the Dev Containers items. */
const REMOTE_SSH = ['Connect to Host...', 'Connect Current Window to Host...'];

/** The strings of the editor's table the dialogs show, as `failure-strings.ts` has them. */
const S018 =
  'A mount config is invalid. Make sure it has the right format and a source folder that exists on the machine where the Docker daemon is running.';
const S019 =
  'A port the container is setup to bind to is already in use. See the Dev Containers terminal for details.';
const S034 = 'An error occurred setting up the container.';
const S272 = 'Pick an action to help resolve the problem.';
const S339 =
  "The 'docker' command was not found. Make sure Docker is installed.";
const S346 =
  'The container does not meet all the requirements of the VS Code Server.';

/** The dialog of a failed connect takes the image pull, the CLI's run and the server's install. */
const DIALOG_MILLISECONDS = 180_000;

/** How long a dialog left alone is watched (F-0410 AC-2). */
const IDLE_MILLISECONDS = 35_000;

/** How long Edit Locally has to show the configuration file in the reopened window (F-0410 AC-4). */
const EDIT_MILLISECONDS = 10_000;

/** What a failure dialog says: its message and its detail. */
function sayingOf(
  dialog: ShownDialog,
): Pick<ShownDialog, 'message' | 'details'> {
  return {message: dialog.message, details: dialog.details};
}

/**
 * The line the Docker CLI itself writes when its connect to the engine's socket is refused for the user's rights, with
 * no engine prefix, as docker 29.10.1 words it: the program the row names prints it exactly and exits 1, as the CLI does.
 */
const PERMISSION_DENIED_LINE =
  'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock';

/** The commands of F-0201 AC-23 that this product offers, besides the add-configuration command, each of which shows the Docker dialog before any picker or input. */
const MISSING_DOCKER_COMMANDS = [
  'remote-containers.reopenInContainer',
  'remote-containers.openFolder',
  'remote-containers.rebuildAndReopenInContainer',
  'remote-containers.rebuildNoCacheAndReopenInContainer',
  'remote-containers.trySample',
  'remote-containers.inspectVolume',
  'remote-containers.openRepositoryInUniqueVolume',
  'remote-containers.openPullRequestInVolume',
];

/** The run's containers, the host's images and its volumes, as one comparable text: what a clone or a build would add. */
async function daemonObjects(): Promise<string> {
  return `${await dockerObjects()}|${await dockerVolumes()}`;
}

describe('Dev Containers failure dialog and quick pick (card containers-11)', function () {
  this.timeout(600_000);

  const opened: string[] = [];
  const folders: string[] = [];

  /** A folder of the run for a dev container configuration, closed and cleaned up after the row. */
  function folderOf(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
  ): string {
    const folder = devContainerFolder(name, {name, ...configuration});
    folders.push(folder);
    return folder;
  }

  async function open(folder: string): Promise<string> {
    const name = await openFolderWindow(folder);
    opened.push(name);
    return name;
  }

  async function failed(folder: string): Promise<{
    name: string;
    dialog: ShownDialog;
  }> {
    const name = await open(folder);
    await reopenStarted(name);
    return {name, dialog: await waitForDialog(name, DIALOG_MILLISECONDS)};
  }

  afterEach(async () => {
    for (const name of opened.splice(0)) {
      await closeWindow(name);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });

  it('F-0410 AC-13 (r1): a nonexistent image shows no message and the generic detail in the reloaded window, and makes no container', async () => {
    const folder = folderOf('recover-missing-image', {
      image: 'remote-oss-acceptance-missing:none',
    });
    const {name, dialog} = await failed(folder);
    deepStrictEqual(
      {
        saying: sayingOf(dialog),
        indicator: (await statusItem(name, 'status.host')).text,
        containers: await devContainersOf(folder),
      },
      {
        saying: {message: '', details: S034},
        indicator: 'Opening Remote...',
        containers: [],
      },
    );
  });

  it('F-0410 AC-1 (r1b): a setup that fails for a reason of its own shows no message and the generic detail, and the window stays on Opening Remote...', async () => {
    const {name, dialog} = await failed(
      folderOf('recover-generic', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    deepStrictEqual(
      {
        saying: sayingOf(dialog),
        indicator: (await statusItem(name, 'status.host')).text,
      },
      {
        saying: {message: '', details: S034},
        indicator: 'Opening Remote...',
      },
    );
  });

  it('F-0410 AC-1 (buttons): the dialog has exactly Edit devcontainer.json Locally, More Actions... and Retry in the editor’s order, with no Cancel of its own and Retry primary, the title and the indicator stay as they were while it is open, and Escape is More Actions...', async () => {
    const {name, dialog} = await failed(
      folderOf('recover-buttons', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    const primary = await primaryButtonOf(name);
    const whileOpen = {
      title: withoutAdministratorMark(await windowTitle(name)),
      indicator: (await statusItem(name, 'status.host')).text,
    };
    await pressEscape(name);
    const pick = await waitForQuickPick(name, 30_000);
    deepStrictEqual(
      {buttons: dialog.buttons, primary, whileOpen, pick: pick.placeholder},
      {
        buttons: recoveryButtons(),
        primary: 'Retry',
        whileOpen: {title: '[recover-buttons]', indicator: 'Opening Remote...'},
        pick: S272,
      },
    );
  });

  it('F-0410 AC-5 (title): a window whose connect failed is titled [Dev Container], and the indicator reads Disconnected from Dev Container after More Actions...', async () => {
    const {name} = await failed(
      folderOf('recover-title', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    await answerDialog(name, 'More Actions...');
    await waitForQuickPick(name, 30_000);
    await pressEscape(name);
    deepStrictEqual(
      {
        title: withoutAdministratorMark(await windowTitle(name)),
        indicator: (await statusItem(name, 'status.host')).text,
      },
      {
        title: '[recover-title [Dev Container]]',
        indicator: 'Disconnected from Dev Container',
      },
    );
  });

  it('F-0410 AC-10 (c6019-disconnected-menus): in the disconnected state the Palette has no Reopen in Container and the remote indicator menu has the eight items in order', async () => {
    const {name} = await failed(
      folderOf('c6019-disconnected', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    await answerDialog(name, 'More Actions...');
    await waitForQuickPick(name, 30_000);
    await pressEscape(name);
    await quickInputClosed(name);
    void inWindow(name, 'workbench.action.remote.showMenu').catch(
      () => undefined,
    );
    await waitForQuickPick(name, 30_000);
    const menu = (await quickPickRows(name)).map(entry => entry.label);
    await pressEscape(name);
    await quickInputClosed(name);
    const palette = await paletteRows(
      name,
      'Dev Containers: Reopen in Container',
    ).then(
      rows => rows.includes('Dev Containers: Reopen in Container'),
      () => 'the Palette could not be read',
    );
    deepStrictEqual(
      {
        palette,
        menu: menu.filter(label => !REMOTE_SSH.includes(label)),
        remoteSsh: REMOTE_SSH.filter(label => menu.includes(label)),
      },
      {
        palette: false,
        menu: [
          'Open Container Configuration File',
          'New Dev Container...',
          'Attach to Running Container...',
          'Configure Container Features...',
          'Rebuild Container',
          'Reopen Folder Locally',
          'Close Remote Connection',
          'Reload Window',
        ],
        remoteSsh: REMOTE_SSH,
      },
    );
  });

  it('F-0410 AC-5 (named): a window whose container started before its onCreateCommand failed keeps the container’s name in the title and the disconnected indicator after More Actions...', async () => {
    const folder = folderOf('recover-named', {
      name: 'Named Fail',
      onCreateCommand: 'exit 1',
    });
    const {name} = await failed(folder);
    await answerDialog(name, 'More Actions...');
    await waitForQuickPick(name, 30_000);
    await pressEscape(name);
    deepStrictEqual(
      {
        title: withoutAdministratorMark(await windowTitle(name)),
        indicator: (await statusItem(name, 'status.host')).text,
        containers: (await devContainersOf(folder)).length,
      },
      {
        title: '[recover-named [Dev Container: Named Fail]]',
        indicator: 'Disconnected from Dev Container: Named Fail',
        containers: 1,
      },
    );
  });

  it('F-0410 AC-11 (r2): a bind mount whose source is missing shows the mount detail, and leaves no container', async () => {
    const folder = folderOf('recover-mount', {
      mounts: [
        `source=${path.join(variable('HARNESS_RUN_FOLDER'), 'missing')},target=/x,type=bind`,
      ],
    });
    const {dialog} = await failed(folder);
    deepStrictEqual(
      {saying: sayingOf(dialog), containers: await devContainersOf(folder)},
      {saying: {message: '', details: S018}, containers: []},
    );
  });

  /** Which of the two ends of a Retry comes first: the window connected, or the failure dialog open again; it reads the page only, so a window that never resolves is not left with a pending read. */
  async function connectedOrDialog(
    name: string,
  ): Promise<'connected' | DialogReading> {
    const deadline = Date.now() + DIALOG_MILLISECONDS;
    for (;;) {
      const dialog = await dialogReadingOf(name);
      if (dialog !== undefined) {
        return dialog;
      }
      if (
        (await statusItem(name, 'status.host')).text.startsWith('Dev Container')
      ) {
        await connectedToContainer(name, DIALOG_MILLISECONDS);
        return 'connected';
      }
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for window ${name} to connect or show its dialog again`,
        );
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  /** What the end of a Retry leaves of the containers `held`: its live ports when connected, its state and the dialog when refused. */
  async function endOf(
    held: readonly string[],
    port: number,
    settled: 'connected' | DialogReading,
  ): Promise<Record<string, unknown>> {
    if (settled === 'connected') {
      const {stdout} = await execFileAsync('docker', ['port', ...held]);
      const {stdout: states} = await execFileAsync('docker', [
        'inspect',
        '--format',
        '{{.State.Status}}',
        ...held,
      ]);
      return {
        status: states.trim(),
        appPortLive: stdout.includes(`:${String(port)}`),
      };
    }
    const {stdout} = await execFileAsync('docker', [
      'inspect',
      '--format',
      '{{.State.Status}}',
      ...held,
    ]);
    return {status: stdout.trim(), dialog: settled};
  }

  /** Runs a container of the run that publishes a host port, and gives its id and that port. */
  async function portHolder(): Promise<{helperId: string; port: number}> {
    const {stdout: helper} = await execFileAsync('docker', [
      'run',
      '--detach',
      ...runLabelArguments(),
      '--publish',
      '8000',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '600',
    ]);
    const helperId = helper.trim();
    const {stdout: port} = await execFileAsync('docker', [
      'inspect',
      '--format',
      '{{(index (index .NetworkSettings.Ports "8000/tcp") 0).HostPort}}',
      helperId,
    ]);
    return {helperId, port: Number.parseInt(port.trim(), 10)};
  }

  it('F-0410 AC-12, F-0409 AC-31 (r3): a port that is already published shows the port detail, and leaves the created container', async () => {
    const {helperId, port} = await portHolder();
    try {
      const folder = folderOf('recover-port', {appPort: [port]});
      const {dialog} = await failed(folder);
      const containers = await devContainersOf(folder);
      const {stdout: states} = await execFileAsync('docker', [
        'inspect',
        '--format',
        '{{.State.Status}}',
        ...containers,
      ]);
      deepStrictEqual(
        {
          saying: sayingOf(dialog),
          containers: containers.length,
          states: states.trim(),
        },
        {
          saying: {message: '', details: S019},
          containers: 1,
          states: 'created',
        },
      );
    } finally {
      await execFileAsync('docker', ['rm', '--force', helperId]);
    }
  });

  it('F-0410 AC-12b, F-0409 AC-31 (p12b): after a port conflict leaves a created container, Retry with the port still held starts that same container (no create, no removal), and the window ends connected or on S019 again, as the engine decides', async () => {
    const {helperId, port} = await portHolder();
    try {
      const folder = folderOf('recover-port-retry', {appPort: [port]});
      const {name} = await failed(folder);
      const created = await devContainersOf(folder);
      const before = activations(name);
      const mark = containersLog().length;
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to activate again`,
        () => activations(name) > before,
        60_000,
      );
      const settled = await connectedOrDialog(name);
      const outcome = settled === 'connected' ? settled : 'refused';
      const objects = await devContainersOf(folder);
      const containerId = created.join();
      const start = containersLogSince(mark).find(
        line =>
          line.includes(`docker start ${containerId}`) ||
          line.endsWith(`container ${containerId} was newly started`) ||
          line.endsWith(`container ${containerId} was already running`),
      );
      console.log(
        `p12b: the engine ${outcome}; the start line: ${start ?? 'none'}`,
      );
      const lines = containersLogSince(mark);
      const ends = await endOf(objects, port, settled);
      deepStrictEqual(
        {
          outcome,
          sameId: objects.join() === created.join(),
          objects: objects.length,
          startedSame: start !== undefined,
          created: lines.some(line => /docker (run|create)\b/.test(line)),
          ...ends,
        },
        {
          outcome,
          sameId: true,
          objects: 1,
          startedSame: true,
          created: false,
          ...(settled === 'connected'
            ? {status: 'running', appPortLive: false}
            : {status: 'created', dialog: recoveryDialog(S019)}),
        },
      );
    } finally {
      await execFileAsync('docker', ['rm', '--force', helperId]).catch(
        () => undefined,
      );
    }
  });

  it('F-0410 AC-5, AC-6, F-0202 AC-9 (r4): More Actions... opens the quick pick with its four items', async () => {
    const {name} = await failed(
      folderOf('recover-pick', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    await answerDialog(name, 'More Actions...');
    const pick = await waitForQuickPick(name, 30_000);
    deepStrictEqual(pick, {
      placeholder: S272,
      items: [
        'Reload Window',
        'Edit devcontainer.json Locally',
        'Open Recent...',
        'Open Documentation',
      ],
    });
  });

  it('F-0410 AC-4, F-0201 AC-10 (r5): Edit devcontainer.json Locally reopens the folder in the same window with the configuration open', async () => {
    const folder = folderOf('recover-edit', {
      runArgs: [...runLabelArguments(), '--no-such-flag'],
    });
    const {name} = await failed(folder);
    const before = activations(name);
    await answerDialog(name, 'Edit devcontainer.json Locally');
    await waitFor(
      `window ${name} to activate in its local folder`,
      () => activations(name) > before,
      EDIT_MILLISECONDS,
    );
    const configuration = path.join(
      folder,
      '.devcontainer',
      'devcontainer.json',
    );
    await waitFor(
      `window ${name}'s active editor to be ${configuration}`,
      async () => (await activeEditorOf(name)) === configuration,
      EDIT_MILLISECONDS,
    );
    await waitFor(
      `window ${name} to show the failed attempt's log beside the configuration`,
      async () => (await editorGroups(name)).length === 2,
      EDIT_MILLISECONDS,
    );
    const state = await windowState(name);
    const [first = [], second = []] = await editorGroups(name);
    const palette = (await paletteItems(name, 'Reopen in Container')).filter(
      each => each === 'Dev Containers: Reopen in Container',
    );
    deepStrictEqual(
      {
        remoteName: state.remoteName,
        folders: state.folders,
        active: await activeEditorOf(name),
        first: first.map(entry => [entry.label, entry.preview]),
        second: second.map(entry => [
          entry.label.startsWith('dev-containers-attempt-'),
          entry.preview,
        ]),
        palette,
      },
      {
        remoteName: null,
        folders: [pathToFileURL(folder).href],
        active: configuration,
        first: [['devcontainer', true]],
        second: [[true, true]],
        palette: ['Dev Containers: Reopen in Container'],
      },
    );
  });

  it('F-0410 AC-3 (r6): with no container for the folder, Retry shows the same dialog again, and the title and the window’s state stay as they were', async () => {
    const folder = folderOf('recover-retry', {
      runArgs: [...runLabelArguments(), '--no-such-flag'],
    });
    const {name, dialog} = await failed(folder);
    const before = activations(name);
    const title = withoutAdministratorMark(await windowTitle(name));
    const state = await windowState(name);
    const noContainer = await devContainersOf(folder);
    await answerDialog(name, 'Retry');
    await waitFor(
      `window ${name} to activate again`,
      () => activations(name) > before,
      60_000,
    );
    deepStrictEqual(
      {
        again: await waitForDialog(name, DIALOG_MILLISECONDS),
        before: noContainer,
        containers: await devContainersOf(folder),
        title: withoutAdministratorMark(await windowTitle(name)),
        state: {
          remoteName: (await windowState(name)).remoteName,
          folders: (await windowState(name)).folders,
        },
      },
      {
        again: dialog,
        before: [],
        containers: [],
        title,
        state: {remoteName: state.remoteName, folders: state.folders},
      },
    );
  });

  it('containers-11 (r7) F-0201 7.E14: a window that was connected and then has no docker command shows the pre-flight dialog with its detail', async () => {
    const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker');
    const folder = folderOf('recover-docker', {});
    const name = await open(folder);
    await reopenInContainer(name);
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      await reloadWindow(name);
      deepStrictEqual(
        sayingOf(await waitForDialog(name, DIALOG_MILLISECONDS)),
        {message: '', details: S339},
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0201 AC-23 (c74-missing-docker-commands-part): with dockerPath set to a missing executable, Reopen in Container and the commands AC-23 names that the extension offers (Open Folder, both Rebuild and Reopen, Try a Sample, Explore a Volume, the unique-volume and pull request clone commands after Got It) show the Docker dialog with the missing command before any picker, and Add Dev Container Configuration Files opens its pick with no dialog', async () => {
    const bogus = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c74-no-such-docker',
    );
    const name = await open(folderOf('c74-missing-docker', {}));
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const shown: Array<[string, string, string, boolean]> = [];
      for (const command of MISSING_DOCKER_COMMANDS) {
        const running = inWindow(name, command);
        running.catch(() => undefined);
        let dialog = await waitForDialog(name, 60_000);
        if (dialog.buttons.includes('Got It')) {
          await answerDialog(name, 'Got It');
          dialog = await waitForDialog(name, 60_000);
        }
        shown.push([
          command,
          dialog.message,
          dialog.details,
          (await quickPickOf(name)) === undefined,
        ]);
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
      }
      const adding = inWindow(name, 'remote-containers.createDevContainerFile');
      adding.catch(() => undefined);
      const pick = await waitForQuickPick(name, 60_000);
      const dialog = await dialogOf(name);
      await pressEscape(name);
      deepStrictEqual(
        {shown, pick: pick.placeholder !== '', dialog},
        {
          shown: MISSING_DOCKER_COMMANDS.map(command => [
            command,
            missingDockerReading(bogus).message,
            missingDockerReading(bogus).details,
            true,
          ]),
          pick: true,
          dialog: undefined,
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0201 AC-12 (c74-dismissed-docker-dialog-part): dismissing the missing-Docker dialog creates no container, volume or image and leaves the local window as it was, and the same command shows the same dialog again', async () => {
    const bogus = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c74-dismissed-docker',
    );
    const folder = folderOf('c74-dismissed', {});
    const name = await open(folder);
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const before = await daemonObjects();
      const states: Array<[string, string, string, string, boolean]> = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        const dialog = await waitForDialog(name, 60_000);
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
        states.push([
          dialog.message,
          dialog.details,
          String((await windowState(name)).remoteName),
          withoutAdministratorMark(await windowTitle(name)),
          (await daemonObjects()) === before,
        ]);
      }
      const expected = [
        missingDockerReading(bogus).message,
        missingDockerReading(bogus).details,
        'null',
        `[${name}]`,
        true,
      ];
      deepStrictEqual(states, [expected, expected]);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0201 AC-12 (c74-dismissed-permission-dialog-part): dismissing the permission-denied dialog creates no container, volume or image and leaves the local window as it was, and the same command shows the same dialog again', async () => {
    const wrapper = scriptProgram(
      variable('HARNESS_RUN_FOLDER'),
      'c74-docker-denied',
      `echo '${PERMISSION_DENIED_LINE}' >&2\nexit 1`,
    );
    const name = await open(folderOf('c74-denied', {}));
    await setUserSetting('dev.containers.dockerPath', wrapper);
    try {
      const before = await daemonObjects();
      const states: Array<
        [string, string, boolean, string[], string, string, boolean]
      > = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        const dialog = await waitForDialog(name, 60_000);
        const messageLine = await dialogHasMessageLine(name);
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
        states.push([
          dialog.message,
          dialog.details,
          messageLine,
          [...dialog.buttons],
          String((await windowState(name)).remoteName),
          withoutAdministratorMark(await windowTitle(name)),
          (await daemonObjects()) === before,
        ]);
      }
      const expected: (typeof states)[number] = [
        "Current user does not have permission to run 'docker'.",
        "Try adding the user to the 'docker' group.",
        true,
        ['Cancel', 'Documentation'],
        'null',
        `[${name}]`,
        true,
      ];
      deepStrictEqual(states, [expected, expected]);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0410 AC-2 (r8): the dialog left alone stays as it is, and the window’s title and indicator stay on Opening Remote...', async () => {
    const {name, dialog} = await failed(
      folderOf('recover-idle', {
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      }),
    );
    const title = withoutAdministratorMark(await windowTitle(name));
    await new Promise(resolve => setTimeout(resolve, IDLE_MILLISECONDS));
    deepStrictEqual(
      {
        dialog: await dialogOf(name),
        title: withoutAdministratorMark(await windowTitle(name)),
        indicator: (await statusItem(name, 'status.host')).text,
      },
      {dialog, title, indicator: 'Opening Remote...'},
    );
  });

  it("F-0503 AC-14 (r9): a container whose glibc is too old shows the requirements dialog with the check's own lines and the buttons Edit devcontainer.json Locally, More Actions... and Learn More, Learn More primary", async () => {
    const {name, dialog} = await failed(
      folderOf('recover-glibc', {image: OLD_GLIBC_IMAGE}),
    );
    const lines = await dialogDetailLines(name);
    deepStrictEqual(
      {
        message: dialog.message,
        buttons: dialog.buttons,
        primary: await primaryButtonOf(name),
        lines: lines.length,
        glibc: lines[0]?.startsWith('Warning: Missing GLIBC >= 2.28!'),
        dependencies: lines[1]?.startsWith(
          'Error: Missing required dependencies.',
        ),
      },
      {
        message: S346,
        buttons: coreButtons([
          'Edit devcontainer.json Locally',
          'More Actions...',
          'Learn More',
        ]),
        primary: 'Learn More',
        lines: 2,
        glibc: true,
        dependencies: true,
      },
    );
    await answerDialog(name, 'More Actions...');
    await waitForQuickPick(name, 30_000);
  });

  it('F-0503 AC-46 (c163-requirements-dialog): attaching to a running container whose glibc is too old gives the new window the requirements dialog with the check’s own lines and the buttons Close Remote, More Actions... and Learn More, Learn More primary, while the remote indicator reads Opening Remote...', async () => {
    const group = 'c163-requirements';
    const open = openWindowNames();
    await started('c163-requirements-old', group, OLD_GLIBC_IMAGE);
    try {
      const pagesBefore = await pageAddresses();
      await pickedContainerAmong('/c163-requirements-old');
      let attached = '';
      await waitFor(
        'the attach window to open',
        () => {
          attached =
            openWindowNames().find(
              each => each !== 'local' && !open.includes(each),
            ) ?? '';
          return Promise.resolve(attached !== '');
        },
        120_000,
      );
      const [fresh] = (await pageAddresses()).filter(
        address => !pagesBefore.includes(address),
      );
      if (fresh !== undefined) {
        await rememberPageAt(attached, fresh);
      }
      await waitForDialog(attached, 300_000);
      const dialog = await dialogOf(attached);
      const lines = await dialogDetailLines(attached);
      deepStrictEqual(
        {
          message: dialog?.message,
          buttons: dialog?.buttons,
          primary: await primaryButtonOf(attached),
          lines: lines.length,
          glibc: lines[0]?.startsWith('Warning: Missing GLIBC >= 2.28!'),
          dependencies: lines[1]?.startsWith(
            'Error: Missing required dependencies.',
          ),
          indicator: (await statusItem(attached, 'status.host')).text,
        },
        {
          message: S346,
          buttons: coreButtons([
            'Close Remote',
            'More Actions...',
            'Learn More',
          ]),
          primary: 'Learn More',
          lines: 2,
          glibc: true,
          dependencies: true,
          indicator: 'Opening Remote...',
        },
      );
      await closeWindow(attached);
    } finally {
      await removeGroup(group);
    }
  });

  it('F-0201 AC-23 (c4858-clean-up-missing-docker-part): with dockerPath set to a missing executable, Clean Up Dev Containers and Clean Up Dev Volumes each show the Docker dialog with the missing command before any picker, and Cancel ends the command with no other dialog or picker', async () => {
    const bogus = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4858-no-such-docker',
    );
    const name = await open(folderOf('c4858-clean-up', {}));
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const shown: Array<[string, string, string, boolean, boolean, boolean]> =
        [];
      for (const command of [
        'remote-containers.cleanUpDevContainers',
        'remote-containers.pruneVolumes',
      ]) {
        const running = inWindow(name, command);
        running.catch(() => undefined);
        const dialog = await waitForDialog(name, 60_000);
        const pickedFirst = (await quickPickOf(name)) !== undefined;
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
        await new Promise(resolve => setTimeout(resolve, 1500));
        shown.push([
          command,
          dialog.message,
          dialog.details,
          pickedFirst,
          (await dialogOf(name)) !== undefined,
          (await quickPickOf(name)) !== undefined,
        ]);
      }
      deepStrictEqual(
        shown,
        [
          'remote-containers.cleanUpDevContainers',
          'remote-containers.pruneVolumes',
        ].map(command => [
          command,
          missingDockerReading(bogus).message,
          missingDockerReading(bogus).details,
          false,
          false,
          false,
        ]),
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });
});
