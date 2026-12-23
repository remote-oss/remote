import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  openWindowNames,
  reopenInContainer,
  settingDefaultIn,
  settingIn,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  allQuickPickRows,
  answerNotification,
  chooseQuickPickRow,
  dialogHasMessageLine,
  dialogOf,
  editorGroups,
  editorTabNames,
  focusedEditorGroup,
  notificationButtons,
  notificationCentre,
  notificationLinks,
  notifications,
  paletteRun,
  pressEscape,
  primaryButtonOf,
  quickPickOf,
  quickPickRows,
  statusItem,
  statusItemIcons,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {sampling} from '../windows/sampling.ts';
import {coreButtons, skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {NOTICE_START, showsNotice} from './resolve-support.ts';
import {type DockerStandIn, standInDocker} from '../windows/docker-stand-in.ts';
import {scriptProgram} from '../windows/script-program.ts';
import {
  ENGINE_DIALOG,
  ENGINE_ERROR,
  engineDialogOf,
  reopenFromPalette,
} from './engine-dialog-support.ts';

const STARTING = 'Starting Docker (show log)';
const READING = 'Reading Dev Container Configuration (show log)';

/** The detail of the dialog a reloaded window shows when its resolve-time check fails (S144). */
const RESOLVE_DETAIL =
  'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.';

/** The placeholder of the recovery quick pick (S272). */
const RECOVERY_PLACEHOLDER = 'Pick an action to help resolve the problem.';

/** The recovery quick pick's rows in order, with the focused one. */
const RECOVERY_ROWS = [
  ['Reload Window', true],
  ['Edit devcontainer.json Locally', false],
  ['Open Recent...', false],
  ['Open Documentation', false],
];

/** The page the quick pick's Open Documentation opens: the project's own documentation, as the recovery presenter has it. */
const DOCUMENTATION =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#when-the-dev-container-cant-be-set-up';

/** Waits for the notification that starts with `message` to show in window `name`. */
async function toastShown(name: string, message: string): Promise<void> {
  await waitFor(
    `the toast ${message}`,
    async () => {
      try {
        return (await notifications(name)).includes(message);
      } catch {
        return false;
      }
    },
    60_000,
  );
}

const execFileAsync = promisify(execFile);

describe('Docker availability rows (card containers-200, part B)', function () {
  this.timeout(600_000);

  let docker: DockerStandIn;

  beforeEach(async () => {
    docker = standInDocker('availability');
    docker.steer({});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    await setUserSetting(
      'dev.containers.optimisticallyLaunchDocker',
      undefined,
    );
    docker.remove();
  });

  it('F-0202 AC-7 (c200-setting): the setting is contributed as a boolean that is true by default, and setting it to false changes nothing about a failing check', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c200-setting', {name: 'C200 Setting'});
    const name = await openFolderWindow(folder);
    const before = await settingDefaultIn(
      name,
      'dev.containers.optimisticallyLaunchDocker',
    );
    await setUserSetting('dev.containers.optimisticallyLaunchDocker', false);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name);
    const messageLine = await dialogHasMessageLine(name);
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        before,
        value: await settingIn(
          name,
          'dev.containers.optimisticallyLaunchDocker',
        ),
        dialog: dialog.message,
        messageLine,
        containers: await devContainersOf(folder),
      },
      {
        before: true,
        value: false,
        dialog: ENGINE_ERROR,
        messageLine: true,
        containers: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0202 AC-31, AC-34 (c200-slow-check): a first check that runs two seconds shows Starting Docker (show log) with a Cancel and a link to the log terminal, and the open goes on once the check passes', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '4'});
    const folder = devContainerFolder('c200-slow', {name: 'C200 Slow'});
    try {
      const name = await openFolderWindow(folder);
      const opening = reopenInContainer(name);
      await toastShown(name, STARTING);
      const facts = {
        buttons: await notificationButtons(name, STARTING),
        links: await notificationLinks(name, STARTING),
      };
      await opening;
      deepStrictEqual(
        {
          ...facts,
          remoteName: (await windowState(name)).remoteName,
          containers: (await devContainersOf(folder)).length,
        },
        {
          buttons: ['Cancel'],
          links: [
            {
              text: STARTING,
              href: 'command:remote-containers.revealLogTerminal',
            },
          ],
          remoteName: 'dev-container',
          containers: 1,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-32 (c200-cancel): Cancel on Starting Docker abandons the open although the check would have passed: no reload, no container, no other notification or dialog', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '10'});
    const folder = devContainerFolder('c200-cancel', {name: 'C200 Cancel'});
    const name = await openFolderWindow(folder);
    // The notice that the folder holds a configuration is the editor's own and stays until it is dismissed.
    await new Promise(resolve => setTimeout(resolve, 3000));
    await inWindow(name, 'notifications.clearAll');
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    await toastShown(name, STARTING);
    await answerNotification(name, STARTING, 'Cancel');
    await running.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 15_000));
    deepStrictEqual(
      {
        toasts: await notifications(name),
        centre: await notificationCentre(name),
        dialog: await dialogOf(name),
        remoteName: (await windowState(name)).remoteName,
        containers: await devContainersOf(folder),
      },
      {
        toasts: [],
        centre: [],
        dialog: undefined,
        remoteName: null,
        containers: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0202 AC-33 (c200-fast-fail): a check that fails within the two seconds shows its dialog and no Starting Docker or Reading notification', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '1', down: ''});
    const folder = devContainerFolder('c200-fast', {name: 'C200 Fast'});
    const name = await openFolderWindow(folder);
    const sampler = sampling(name);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name);
    const samples = await sampler.stop();
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: dialog.message,
        toasts: samples
          .flatMap(sample => sample.toasts.map(toast => toast.message))
          .filter(text => text === STARTING || text === READING),
      },
      {dialog: ENGINE_ERROR, toasts: []},
    );
    await closeWindow(name);
  });

  it('F-0202 AC-45 (c200-second-trigger): a second invocation during a running check runs its own check, so two failures show two dialogs', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '3', down: ''});
    const folder = devContainerFolder('c200-second', {name: 'C200 Second'});
    const name = await openFolderWindow(folder);
    const first = inWindow(name, 'remote-containers.reopenInContainer');
    const second = inWindow(name, 'remote-containers.reopenInContainer');
    first.catch(() => undefined);
    second.catch(() => undefined);
    const messages: string[] = [];
    for (let shown = 0; shown < 2; shown += 1) {
      const dialog = await waitForDialog(name, 90_000);
      messages.push(dialog.message);
      await answerDialog(name, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await Promise.all([first, second]).catch(() => undefined);
    deepStrictEqual(
      {messages, containers: await devContainersOf(folder)},
      {messages: [ENGINE_ERROR, ENGINE_ERROR], containers: []},
    );
    await closeWindow(name);
  });

  it('F-0202 AC-39 (c200-retry): a rebuild whose resolve-time check fails has dropped its intent, so Retry reconnects to the same container', async () => {
    const folder = devContainerFolder('c200-retry', {name: 'C200 Retry'});
    try {
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      const created = await devContainersOf(folder);
      await closeWindow(first);
      docker.steer({'down-resolve': ''});
      const name = await openFolderWindow(folder);
      const rebuilding = inWindow(
        name,
        'remote-containers.rebuildAndReopenInContainer',
      );
      rebuilding.catch(() => undefined);
      const dialog = await waitForDialog(name, 300_000);
      docker.steer({});
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to connect`,
        async () => (await windowState(name)).remoteName === 'dev-container',
        300_000,
      );
      deepStrictEqual(
        {
          retry: dialog.buttons.includes('Retry'),
          containers: await devContainersOf(folder),
        },
        {retry: true, containers: created},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  /** The folder and window of a connected dev container whose window reloads while the resolve-time check fails, and the dialog that shows. */
  async function downOnReload(label: string) {
    const folder = devContainerFolder(label, {name: label});
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    docker.steer({'down-resolve': ''});
    void inWindow(name, 'workbench.action.reloadWindow').catch(() => undefined);
    const dialog = await waitForDialog(name, 300_000);
    return {folder, name, dialog};
  }

  /** The recovery quick pick of window `name`: its placeholder and its rows in order with the focus. */
  async function recoveryPick(name: string) {
    const pick = await waitForQuickPick(name, 30_000);
    return {
      placeholder: pick.placeholder,
      rows: (await quickPickRows(name)).map(entry => [
        entry.label,
        entry.focused,
      ]),
    };
  }

  /** The remote indicator of window `name`. */
  async function indicatorOf(name: string): Promise<string> {
    return (await statusItem(name, 'status.host')).text;
  }

  it('F-0202 AC-8, AC-16 (c5527-resolve-dialog): a reload with the daemon down shows the dialog with no message line, the detail of S144 and the buttons Edit devcontainer.json Locally, More Actions... and Retry (primary), the indicator Opening Remote..., and Escape on it opens the recovery quick pick', async function () {
    skipUntilEngineFakes(this);
    const {folder, name, dialog} = await downOnReload('c5527-resolve-dialog');
    try {
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: dialog.buttons,
        primary: await primaryButtonOf(name),
        indicator: await indicatorOf(name),
      };
      await pressEscape(name);
      deepStrictEqual(
        {shown, pick: await recoveryPick(name)},
        {
          shown: {
            message: '',
            details: RESOLVE_DETAIL,
            buttons: coreButtons([
              'Edit devcontainer.json Locally',
              'More Actions...',
              'Retry',
            ]),
            primary: 'Retry',
            indicator: 'Opening Remote...',
          },
          pick: {placeholder: RECOVERY_PLACEHOLDER, rows: RECOVERY_ROWS},
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-8, AC-9, AC-40 (c5527-more-actions): More Actions... on the dialog reads Disconnected from Dev Container, opens the recovery quick pick with Reload Window focused, and Escape on the pick leaves the window with its title and the same indicator', async function () {
    skipUntilEngineFakes(this);
    const label = 'c5527-more-actions';
    const {folder, name} = await downOnReload(label);
    try {
      await answerDialog(name, 'More Actions...');
      const pick = await recoveryPick(name);
      const indicator = await indicatorOf(name);
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          pick,
          indicator,
          title: await windowTitle(name),
          after: await indicatorOf(name),
          icons: await statusItemIcons(name, 'status.host'),
        },
        {
          pick: {placeholder: RECOVERY_PLACEHOLDER, rows: RECOVERY_ROWS},
          indicator: `Disconnected from Dev Container: ${label}`,
          title: `[${label} [Dev Container: ${label}]]`,
          after: `Disconnected from Dev Container: ${label}`,
          icons: ['alert'],
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-10, AC-18 (c5527-pick-docs-reload): Open Documentation on the recovery quick pick opens the project’s documentation page and leaves the pick open, and Reload Window on it reloads the window to the dialog again while the daemon is down', async function () {
    skipUntilEngineFakes(this);
    installBrowser();
    const {folder, name} = await downOnReload('c5527-pick-docs-reload');
    try {
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Open Documentation');
      const confirmation = await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor(
        'the documentation page to be opened',
        () => openedUrls().length > 0,
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      const opened = openedUrls();
      const stillOpen = (await quickPickRows(name)).length > 0;
      await chooseQuickPickRow(name, 'Reload Window');
      const again = await waitForDialog(name, 300_000);
      deepStrictEqual(
        {
          confirmation: confirmation.buttons,
          opened,
          stillOpen,
          again: again.details,
        },
        {
          confirmation: ['Configure Trusted Domains', 'Copy', 'Cancel', 'Open'],
          opened: [DOCUMENTATION],
          stillOpen: true,
          again: RESOLVE_DETAIL,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-11 (c5527-retry): Retry on the dialog, with the daemon answering again, shows the progress notification Connecting to Dev Container (show log) and reconnects with the indicator Dev Container', async function () {
    skipUntilEngineFakes(this);
    const label = 'c5527-retry';
    const {folder, name} = await downOnReload(label);
    try {
      const sampler = sampling(name);
      docker.steer({});
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to read Dev Container`,
        async () =>
          (await indicatorOf(name)).startsWith(`Dev Container: ${label}`),
        300_000,
      );
      const samples = await sampler.stop();
      deepStrictEqual(
        {
          progress: samples.some(sample =>
            sample.toasts.some(toast =>
              toast.message.startsWith(
                'Connecting to Dev Container (show log)',
              ),
            ),
          ),
          indicator: (await indicatorOf(name)).startsWith(
            `Dev Container: ${label}`,
          ),
        },
        {progress: true, indicator: true},
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  /** What window `name` shows once Edit devcontainer.json Locally has reloaded it to the local folder: its title, the tabs of its two editor groups and the group that has the focus. */
  async function editedLocally(name: string) {
    await waitFor(
      `window ${name} to be local with two editor groups`,
      async () =>
        (await windowState(name)).remoteName === null &&
        (await editorGroups(name)).length === 2,
      120_000,
    );
    const groups = await editorGroups(name);
    const names = (await editorTabNames(name)).map(entry => entry[0]);
    return {
      title: (await windowTitle(name)).includes('[Dev Container'),
      groups: groups.map(group =>
        group.map(entry => [entry.active, entry.preview]),
      ),
      names: names.map(label =>
        label?.replace(/^dev-containers-attempt-\d{8}T\d{6}/, 'attempt'),
      ),
      focused: await focusedEditorGroup(name),
    };
  }

  /** What `editedLocally` reads: a local window, the configuration in a preview tab of the focused first group, the attempt's log in a preview tab of the second. */
  const EDITED_LOCALLY = {
    title: false,
    groups: [[[true, true]], [[true, true]]],
    names: [
      'devcontainer.json, preview',
      'attempt.log, preview, Editor Group 2',
    ],
    focused: 0,
  };

  it('F-0202 AC-12 (c5527-edit-locally): Edit devcontainer.json Locally on the dialog reloads the window to the local folder with devcontainer.json in a preview tab of the first editor group, which has the focus, and the failed attempt’s log in a preview tab of a second group', async function () {
    skipUntilEngineFakes(this);
    const {folder, name} = await downOnReload('c5527-edit-locally');
    try {
      await answerDialog(name, 'Edit devcontainer.json Locally');
      deepStrictEqual(await editedLocally(name), EDITED_LOCALLY);
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-12 (c5527-edit-locally-pick): Edit devcontainer.json Locally on the recovery quick pick, reached through More Actions..., leaves the window as the dialog’s button does', async function () {
    skipUntilEngineFakes(this);
    const {folder, name} = await downOnReload('c5527-edit-pick');
    try {
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Edit devcontainer.json Locally');
      deepStrictEqual(await editedLocally(name), EDITED_LOCALLY);
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-22 (c5635-cannot-reconnect-first): a connected dev container window whose container goes away shows core\u2019s Cannot reconnect, with Cancel and Reload Window (primary), before the resolve-time check runs, and Reload Window then shows the dialog of S144', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('c5635-cannot-reconnect', {
      name: 'c5635-cannot-reconnect',
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      docker.steer({'down-resolve': ''});
      const before = docker.versionCalls();
      const [containerId = ''] = await devContainersOf(folder);
      await execFileAsync('docker', ['kill', containerId]);
      const dialog = await waitForDialog(name, 120_000);
      const primary = await primaryButtonOf(name);
      const callsAtDialog = docker.versionCalls() - before;
      await answerDialog(name, 'Reload Window');
      const second = await waitForDialog(name, 300_000);
      deepStrictEqual(
        {
          details: dialog.details,
          buttons: dialog.buttons,
          primary,
          callsAtDialog,
          secondDetails: second.details,
        },
        {
          details: 'Cannot reconnect. Please reload the window.',
          buttons: coreButtons(['Cancel', 'Reload Window']),
          primary: 'Reload Window',
          callsAtDialog: 0,
          secondDetails: RESOLVE_DETAIL,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-1, AC-5 (c5524-notice-reopen): Reopen in Container on the folder notification with the daemon unreachable shows the dialog of Docker’s error with Cancel and Show Log, and Cancel closes it and leaves the window local and unchanged', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-notice', {name: 'C5524 Notice'});
    const name = await openFolderWindow(folder);
    try {
      await showsNotice(name, 30_000);
      deepStrictEqual(
        await engineDialogOf(
          name,
          () => answerNotification(name, NOTICE_START, 'Reopen in Container'),
          'Cancel',
        ),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-69 (c5623-no-privileged): with the daemon down and no provider of 6.4 in use, Reopen in Container shows the dialog of Docker’s error, and the only program of the editor’s PATH that runs is systemctl, as `--user list-unit-files docker-desktop.service`, which finds no Docker Desktop for Linux: sudo, pkexec, service and a system-wide systemctl are never run', async function () {
    skipUntilEngineFakes(this);
    if (process.platform !== 'linux') {
      this.skip();
    }
    docker.steer({down: ''});
    const calls = path.join(variable('HARNESS_RUN_FOLDER'), 'privileged-calls');
    rmSync(calls, {force: true});
    const programs = ['sudo', 'pkexec', 'service', 'systemctl'].map(program =>
      scriptProgram(
        variable('HARNESS_PATH_EXTRA'),
        program,
        `echo "${program} $*" >> '${calls}'\nexit 1`,
      ),
    );
    const folder = devContainerFolder('c5623-no-privileged', {
      name: 'C5623 No Privileged',
    });
    const name = await openFolderWindow(folder);
    try {
      const dialog = await engineDialogOf(
        name,
        () => reopenFromPalette(name),
        'Cancel',
      );
      const lines = existsSync(calls)
        ? readFileSync(calls, 'utf8')
            .split('\n')
            .filter(line => line !== '')
        : [];
      deepStrictEqual(
        {dialog, calls: [...new Set(lines)]},
        {
          dialog: ENGINE_DIALOG,
          calls: ['systemctl --user list-unit-files docker-desktop.service'],
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      for (const program of programs) {
        rmSync(program, {force: true});
      }
    }
  });

  it('F-0202 AC-2, AC-15 (c5524-palette-escape): Dev Containers: Reopen in Container from the Command Palette with the daemon unreachable shows the same dialog, and Escape leaves what Cancel does', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-palette', {name: 'C5524 Palette'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        await engineDialogOf(name, () => reopenFromPalette(name), 'Escape'),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-3 (c5524-attach): Dev Containers: Attach to Running Container... with the daemon unreachable, once its warning is accepted, shows the same dialog', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-attach', {name: 'C5524 Attach'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        await engineDialogOf(
          name,
          () =>
            paletteRun(name, 'Dev Containers: Attach to Running Container...'),
          'Cancel',
        ),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-6 (c5524-again): after the dialog was dismissed, the same trigger shows it again and the check ran again, as the stand-in’s count of version queries grew', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-again', {name: 'C5524 Again'});
    const name = await openFolderWindow(folder);
    try {
      async function trigger(): Promise<void> {
        await reopenFromPalette(name);
      }
      const first = await engineDialogOf(name, trigger, 'Cancel');
      const callsFirst = docker.versionCalls();
      const second = await engineDialogOf(name, trigger, 'Cancel');
      deepStrictEqual(
        {
          first,
          second,
          checkedFirst: callsFirst > 0,
          checkedAgain: docker.versionCalls() > callsFirst,
        },
        {
          first: ENGINE_DIALOG,
          second: ENGINE_DIALOG,
          checkedFirst: true,
          checkedAgain: true,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-6 (c5524-attach-again): after the dialog was dismissed, Attach to Running Container... shows it again and its check ran again, as the stand-in’s count of version queries grew', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-attach-again', {
      name: 'C5524 Attach Again',
    });
    const name = await openFolderWindow(folder);
    try {
      async function trigger(): Promise<void> {
        await paletteRun(
          name,
          'Dev Containers: Attach to Running Container...',
        );
      }
      const first = await engineDialogOf(name, trigger, 'Cancel');
      const callsFirst = docker.versionCalls();
      const second = await engineDialogOf(name, trigger, 'Cancel');
      deepStrictEqual(
        {
          first,
          second,
          checkedFirst: callsFirst > 0,
          checkedAgain: docker.versionCalls() > callsFirst,
        },
        {
          first: ENGINE_DIALOG,
          second: ENGINE_DIALOG,
          checkedFirst: true,
          checkedAgain: true,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  /** The window and folder of a reloaded dev container whose recovery quick pick has had Open Recent... chosen on it. */
  async function openedRecent(label: string) {
    const {folder, name} = await downOnReload(label);
    await answerDialog(name, 'More Actions...');
    await recoveryPick(name);
    await chooseQuickPickRow(name, 'Open Recent...');
    return {folder, name};
  }

  /** Waits until window `name` shows a quick pick that is no longer the recovery one, and returns it: core's recently opened picker. */
  async function recentPick(name: string) {
    let found: Awaited<ReturnType<typeof quickPickOf>>;
    await waitFor(
      `the recently opened picker to replace the recovery pick in window ${name}`,
      async () => {
        found = await quickPickOf(name);
        return (
          found !== undefined && found.placeholder !== RECOVERY_PLACEHOLDER
        );
      },
      60_000,
    );
    return found;
  }

  it('F-0202 AC-19 (c5621-open-recent): Open Recent... on the recovery quick pick replaces it with core’s recently opened picker, which lists the folder with and without [Dev Container], and Escape there leaves the window disconnected without bringing the recovery pick back', async function () {
    skipUntilEngineFakes(this);
    const {folder, name} = await openedRecent('c5621-recent');
    try {
      const pick = await recentPick(name);
      const rows = await allQuickPickRows(name);
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          replaced: pick?.placeholder !== RECOVERY_PLACEHOLDER,
          container: rows.some(entry =>
            entry.label.startsWith(`${path.basename(folder)} [Dev Container`),
          ),
          local: rows.some(entry => entry.label === path.basename(folder)),
          afterEscape: await quickPickOf(name),
          indicator: (await indicatorOf(name)).startsWith(
            'Disconnected from Dev Container',
          ),
        },
        {
          replaced: true,
          container: true,
          local: true,
          afterEscape: undefined,
          indicator: true,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-41 (c5621-open-recent-local): choosing the plain local folder in the recently opened picker reopens the same window on the local folder and shows the folder notification', async function () {
    skipUntilEngineFakes(this);
    const {folder, name} = await openedRecent('c5621-recent-local');
    try {
      await recentPick(name);
      await chooseQuickPickRow(name, path.basename(folder));
      await waitFor(
        `window ${name} to be local on ${folder}`,
        async () => {
          const state = await windowState(name);
          return state.remoteName === null && state.folders.length > 0;
        },
        120_000,
      );
      const state = await windowState(name);
      deepStrictEqual(
        {
          remoteName: state.remoteName,
          folder: pathToFileURL(folder).toString() === state.folders[0],
          windows: openWindowNames().filter(each => each === name).length,
          notice: await showsNotice(name, 60_000),
        },
        {remoteName: null, folder: true, windows: 1, notice: true},
      );
    } finally {
      docker.steer({});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
