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
  connectedToContainer,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  allQuickPickRows,
  answerNotification,
  chooseQuickPickRow,
  paletteRunRow,
  clickToastLink,
  dialogOf,
  editorGroups,
  editorTabNames,
  focusedEditorGroup,
  notificationCentre,
  notificationLinks,
  notifications,
  paletteRun,
  pressEscape,
  primaryButtonOf,
  quickInputsSince,
  quickPickOf,
  quickPickRows,
  statusItem,
  statusItemIcons,
  panelTerminalsOf,
  toastFacts,
  waitForDialog,
  waitForQuickPick,
  watchQuickInput,
  windowTitle,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {sampled, sampling} from '../windows/sampling.ts';
import {docker as dockerCli} from '../windows/attach-support.ts';
import {coreButtons, skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {NOTICE_START, showsNotice} from './resolve-support.ts';
import {type DockerStandIn, standInDocker} from '../windows/docker-stand-in.ts';
import {scriptProgram} from '../windows/script-program.ts';
import {
  ENGINE_DIALOG,
  engineDialogOf,
  reopenFromPalette,
} from './engine-dialog-support.ts';

const STARTING = 'Starting Docker (show log)';
/** The name of the log terminal the Panel shows. */
const LOG_TERMINAL = 'Dev Containers';
/** The detail of the dialog a reloaded window shows when its resolve-time check fails (S144). */
const RESOLVE_DETAIL =
  'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.';

/** The buttons of the dialog a reloaded window shows when its resolve-time check fails, in the order the platform lays them out. */
const RESOLVE_BUTTONS = coreButtons([
  'Edit devcontainer.json Locally',
  'More Actions...',
  'Retry',
]);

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

/** One reading of Starting Docker's toast: when it was taken, and the toasts of that text with their buttons. */
interface StartingReading {
  takenAt: number;
  /** How long the read took, in milliseconds. */
  readMilliseconds: number;
  starting: Array<{
    message: string;
    buttons: Array<{label: string; primary: boolean}>;
  }>;
}

/** Reads window `name`'s Starting Docker toast every 100 ms until `stop`; a reading across a reload is skipped. */
function watchingStarting(name: string) {
  return sampled<StartingReading>(async () => {
    const takenAt = Date.now();
    const starting = (await toastFacts(name)).filter(toast =>
      toast.message.startsWith(STARTING),
    );
    return {takenAt, readMilliseconds: Date.now() - takenAt, starting};
  });
}

/** How the Starting Docker readings show it: when it first showed and last showed, how many separate stretches it showed in. */
function startingStretches(readings: readonly StartingReading[]) {
  const shown = readings.filter(reading => reading.starting.length > 0);
  const stretches = readings.reduce(
    (count, reading, index) =>
      reading.starting.length > 0 &&
      (index === 0 || readings[index - 1]?.starting.length === 0)
        ? count + 1
        : count,
    0,
  );
  return {
    first: shown[0],
    lastAt: shown.at(-1)?.takenAt,
    stretches,
  };
}

/**
 * The window after the check's start, in milliseconds, in which Starting Docker is first read: two seconds after it, a
 * little either way (1750 to 2100), and the 250 ms the reading may lag, as it is taken every 100 ms and a read takes up
 * to 150 ms.
 */
const STARTING_AFTER = {earliest: 1750, latest: 2350};

/** What a row quotes of the check it measured, from its first held request's start to its last one's end. */
function measuredCheck(
  span: {startedAt: number; endedAt: number} | undefined,
  first?: StartingReading,
): string {
  const shown =
    span === undefined || first === undefined
      ? ''
      : `, Starting Docker first read ${String(first.takenAt - span.startedAt)} ms after the check's first call began (the read took ${String(first.readMilliseconds)} ms)`;
  return span === undefined
    ? 'no held request was measured'
    : `measured check ${String(span.endedAt - span.startedAt)} ms${shown}`;
}

/** Whether Starting Docker first showed within `STARTING_AFTER` of the check's start. */
function showedInTime(
  first: StartingReading | undefined,
  span: {startedAt: number} | undefined,
): boolean {
  const after = (first?.takenAt ?? 0) - (span?.startedAt ?? 0);
  return (
    first !== undefined &&
    after >= STARTING_AFTER.earliest &&
    after <= STARTING_AFTER.latest
  );
}

const execFileAsync = promisify(execFile);

/** The commands of F-0202 AC-36, in the criterion's order, which show the daemon-down dialog before any picker. */
const DOWN_COMMANDS = [
  'Dev Containers: Rebuild and Reopen in Container',
  'Dev Containers: Rebuild Without Cache and Reopen in Container',
  'Dev Containers: Open Folder in Container...',
  'Dev Containers: Open Workspace in Container...',
  'Dev Containers: New Dev Container...',
  'Dev Containers: Explore a Volume in a Dev Container...',
  'Dev Containers: Try a Dev Container Sample...',
];

/** The commands of F-0202 AC-37, which ask the trust notice first. */
const CLONE_COMMANDS = [
  'Dev Containers: Clone Repository in Container Volume...',
  'Dev Containers: Clone Repository in Named Container Volume...',
  'Dev Containers: Clone GitHub Pull Request in Container Volume...',
];

/** The placeholder of the Command Palette's own input, which every command's run shows first. */
const PALETTE_PLACEHOLDER = 'Type the name of a command to run.';

/**
 * What each of `labels` shows in window `name` with the daemon down, keyed by label: the dialog and what Cancel
 * leaves, and the quick inputs other than the palette that became visible from the trigger to the end.
 */
async function dialogsOfCommands(
  name: string,
  labels: readonly string[],
): Promise<Record<string, unknown>> {
  const results: Record<string, unknown> = {};
  for (const label of labels) {
    const mark = await watchQuickInput(name);
    let shown: Record<string, unknown>;
    try {
      shown = await engineDialogOf(
        name,
        () => paletteRunRow(name, label, label),
        'Cancel',
      );
    } catch (caught) {
      shown = {
        failed: String(caught).split('\n')[0],
        dialog: await dialogOf(name),
      };
      await pressEscape(name).catch(() => undefined);
      await pressEscape(name).catch(() => undefined);
    }
    results[label] = {
      ...shown,
      inputs: (await quickInputsSince(name, mark)).filter(
        placeholder => placeholder !== PALETTE_PLACEHOLDER,
      ),
    };
  }
  return results;
}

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

  it('F-0202 AC-7 (c200-setting): the setting is contributed as a boolean that is true by default, and set to true or to false and the window restarted, a failing check shows the same dialog in the same time and no Starting Docker', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c200-setting', {name: 'C200 Setting'});
    const readings: Array<{
      value: unknown;
      dialog: unknown;
      milliseconds: number;
      starting: number;
    }> = [];
    let before: unknown;
    // The first window of a launch can show the one-time attach warning: the run it belongs to is not measured.
    for (const optimistic of [true, true, false]) {
      await setUserSetting(
        'dev.containers.optimisticallyLaunchDocker',
        optimistic,
      );
      const name = await openFolderWindow(folder);
      try {
        before ??= await settingDefaultIn(
          name,
          'dev.containers.optimisticallyLaunchDocker',
        );
        const watcher = watchingStarting(name);
        const marks: {triggeredAt?: number; shownAt?: number} = {};
        const dialog = await engineDialogOf(
          name,
          () => reopenFromPalette(name),
          'Cancel',
          marks,
        );
        const seen = await watcher.stop();
        readings.push({
          value: await settingIn(
            name,
            'dev.containers.optimisticallyLaunchDocker',
          ),
          dialog,
          milliseconds: (marks.shownAt ?? 0) - (marks.triggeredAt ?? 0),
          starting: seen.filter(reading => reading.starting.length > 0).length,
        });
      } finally {
        await closeWindow(name);
      }
    }
    const [, withTrue, withFalse] = readings;
    deepStrictEqual(
      {
        before,
        values: [withTrue?.value, withFalse?.value],
        dialogs: [withTrue?.dialog, withFalse?.dialog],
        sameTime:
          Math.abs(
            (withTrue?.milliseconds ?? 0) - (withFalse?.milliseconds ?? 0),
          ) < 1000,
        starting: [withTrue?.starting, withFalse?.starting],
        containers: await devContainersOf(folder),
      },
      {
        before: true,
        values: [true, false],
        dialogs: [ENGINE_DIALOG, ENGINE_DIALOG],
        sameTime: true,
        starting: [0, 0],
        containers: [],
      },
    );
  });

  it('F-0202 AC-31, AC-34 (c200-slow-check): a first check whose version requests answer 3 s late shows Starting Docker (show log) with Cancel as its primary button from about 2 s until the check ends, its link shows the Dev Containers log terminal and leaves the toast, the open ends in the Dev Container window, and the calls after the reload show no Starting Docker', async function () {
    skipUntilEngineFakes(this);
    docker.steer({'delay-versions': '3'});
    const folder = devContainerFolder('c200-slow', {name: 'C200 Slow'});
    try {
      const name = await openFolderWindow(folder);
      const watcher = watchingStarting(name);
      const triggeredAt = Date.now();
      const opening = reopenInContainer(name);
      await toastShown(name, STARTING);
      await clickToastLink(name, STARTING, STARTING);
      await waitFor(
        'the Panel to show the Dev Containers log terminal',
        async () => (await panelTerminalsOf(name)).includes(LOG_TERMINAL),
        30_000,
      );
      const terminal = (await panelTerminalsOf(name)).includes(LOG_TERMINAL);
      const stillShown = (await notifications(name)).includes(STARTING);
      const links = await notificationLinks(name, STARTING);
      await opening;
      const readings = await watcher.stop();
      const {first, lastAt, stretches} = startingStretches(readings);
      const span = docker.heldSpan(triggeredAt);
      deepStrictEqual(
        {
          shownAfter: showedInTime(first, span),
          buttons: first?.starting[0]?.buttons,
          heldFor: (lastAt ?? 0) - (first?.takenAt ?? 0) >= 2000,
          stretches,
          terminal,
          stillShown,
          links,
          remoteName: (await windowState(name)).remoteName,
          title: (await windowTitle(name)).includes('Dev Container: C200 Slow'),
          containers: (await devContainersOf(folder)).length,
        },
        {
          shownAfter: true,
          buttons: [{label: 'Cancel', primary: true}],
          heldFor: true,
          stretches: 1,
          terminal: true,
          stillShown: true,
          links: [
            {
              text: STARTING,
              href: 'command:remote-containers.revealLogTerminal',
            },
          ],
          remoteName: 'dev-container',
          title: true,
          containers: 1,
        },
        measuredCheck(span, first),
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

  it('F-0202 AC-45 (c200-second-trigger): a second invocation during a running check runs its own check, so two failures show two dialogs, each whole: its message, details, buttons and primary button', async function () {
    skipUntilEngineFakes(this);
    docker.steer({'delay-versions': '1', down: ''});
    const folder = devContainerFolder('c200-second', {name: 'C200 Second'});
    const name = await openFolderWindow(folder);
    const first = inWindow(name, 'remote-containers.reopenInContainer');
    const second = inWindow(name, 'remote-containers.reopenInContainer');
    first.catch(() => undefined);
    second.catch(() => undefined);
    const dialogs: unknown[] = [];
    for (let shown = 0; shown < 2; shown += 1) {
      const dialog = await waitForDialog(name, 90_000);
      dialogs.push({
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons],
        primary: await primaryButtonOf(name),
      });
      await answerDialog(name, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await Promise.all([first, second]).catch(() => undefined);
    const whole = {
      message: ENGINE_DIALOG.message,
      details: ENGINE_DIALOG.details,
      buttons: ENGINE_DIALOG.buttons,
      primary: ENGINE_DIALOG.primary,
    };
    deepStrictEqual(
      {dialogs, containers: await devContainersOf(folder)},
      {dialogs: [whole, whole], containers: []},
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

  /** Rebuilds with `command` in a connected window whose daemon then stops answering, then answers Retry once it is back. */
  async function rebuiltWithDaemonDown(
    context: Mocha.Context,
    rowName: string,
    command: string,
  ): Promise<void> {
    skipUntilEngineFakes(context);
    const folder = devContainerFolder(rowName, {name: rowName});
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const [created] = await devContainersOf(folder);
      const createdAt = await dockerCli(
        'inspect',
        '-f',
        '{{.Created}}',
        created ?? '',
      );
      docker.steer({down: ''});
      void paletteRunRow(name, command, command).catch(() => undefined);
      const dialog = await waitForDialog(name, 300_000);
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons],
        primary: await primaryButtonOf(name),
        indicator: await indicatorOf(name),
      };
      docker.steer({});
      await answerDialog(name, 'Retry');
      await connectedToContainer(name);
      const [after] = await devContainersOf(folder);
      deepStrictEqual(
        {
          shown,
          same: after,
          createdAt:
            after === undefined
              ? ''
              : await dockerCli('inspect', '-f', '{{.Created}}', after),
          count: (await devContainersOf(folder)).length,
        },
        {
          shown: {
            message: '',
            details: RESOLVE_DETAIL,
            buttons: RESOLVE_BUTTONS,
            primary: 'Retry',
            indicator: 'Opening Remote...',
          },
          same: created,
          createdAt,
          count: 1,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
      await removeContainers(folder);
    }
  }

  it('F-0202 AC-39 (c200-rebuild-down): Dev Containers: Rebuild Container in a connected window whose daemon then stops answering reloads the window to the dialog of the resolve-time check, and Retry with the daemon back reconnects to the same container, which is not rebuilt', async function () {
    await rebuiltWithDaemonDown(
      this,
      'c200-rebuild-down',
      'Dev Containers: Rebuild Container',
    );
  });

  it('F-0202 AC-39 (c200-rebuild-nocache-down): Dev Containers: Rebuild Container Without Cache in a connected window whose daemon then stops answering reloads the window to the dialog of the resolve-time check, and Retry with the daemon back reconnects to the same container, which is not rebuilt', async function () {
    await rebuiltWithDaemonDown(
      this,
      'c200-rebuild-nocache-down',
      'Dev Containers: Rebuild Container Without Cache',
    );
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
            buttons: RESOLVE_BUTTONS,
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

  it('F-0202 AC-36 (c5610-commands): with the daemon down, each of the seven commands that open a folder, a workspace or a volume shows the daemon-down dialog before any picker of its own, and after Cancel nothing else opens', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5610-commands', {
      name: 'C5610 Commands',
    });
    const name = await openFolderWindow(folder);
    try {
      const results = await dialogsOfCommands(name, DOWN_COMMANDS);
      deepStrictEqual(
        results,
        Object.fromEntries(
          DOWN_COMMANDS.map(label => [
            label,
            {...ENGINE_DIALOG, inputs: [] as string[]},
          ]),
        ),
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0202 AC-37 (c5610-clones): with the daemon down, each of the three clone commands shows the daemon-down dialog after the trust notice and before any input of its own', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5610-clones', {
      name: 'C5610 Clones',
    });
    const name = await openFolderWindow(folder);
    try {
      const results = await dialogsOfCommands(name, CLONE_COMMANDS);
      deepStrictEqual(
        results,
        Object.fromEntries(
          CLONE_COMMANDS.map(label => [
            label,
            {...ENGINE_DIALOG, inputs: [] as string[]},
          ]),
        ),
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
