import {execFile} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {rmSync} from 'node:fs';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  devContainersOf,
  devContainersOfPlainFolder,
  inWindow,
  recentlyOpenedIn,
  reloadWindow,
  reopenInContainer,
  startInWindow,
} from '../windows/harness.ts';
import {
  differenceText,
  eventsWords,
  labelledWords,
  outputOrReason,
  type StatesRead,
} from '../windows/command-text.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** The id, state and start time of each container of `folder`, as `docker inspect` says them. */
async function containerStates(folder: string): Promise<string[]> {
  const containerIds = await devContainersOf(folder);
  return Promise.all(
    containerIds.map(async containerId => {
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '-f',
        '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}',
        containerId,
      ]);
      return stdout.trim();
    }),
  );
}
import {
  answerDialog,
  chooseQuickPickRow,
  detailedQuickPickRows,
  pressEscape,
  primaryButtonOf,
  quickPickRows,
  statusItem,
  statusItemText,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {
  containerLabel,
  coreButtons,
  engineSuffix,
} from '../windows/platform-forms.ts';

/** The texts a setup that fails may show in its dialog: the general one of F-0410 (STR:S034) or, as in the reference, the missing-Docker one (STR:S339). */
const SETUP_DETAILS = [
  'An error occurred setting up the container.',
  "The 'docker' command was not found. Make sure Docker is installed.",
];

/** The setup-failure dialog as the rows compare it, its details excepted: the message and its buttons. */
const SETUP_FAILED = {
  message: '',
  buttons: coreButtons([
    'Edit devcontainer.json Locally',
    'More Actions...',
    'Retry',
  ]),
};

async function statesRead(folder: string): Promise<StatesRead> {
  const states = await containerStates(folder);
  return {states, seconds: Math.floor(Date.now() / 1000)};
}

/**
 * What to show when the two reads differ: both reads with their times, the Docker events of the host between them, every
 * container of any run that carries the folder's label, and the containers log since the row's mark, so a change of
 * state, a new container and another row's container that matches the label can be told apart. Each list is bounded.
 */
async function statesDifference(
  folder: string,
  first: StatesRead,
  second: StatesRead,
  logLines: readonly string[],
): Promise<string> {
  const events = await outputOrReason(
    'docker',
    eventsWords(first.seconds, second.seconds + 1),
  );
  const labelled = await outputOrReason(
    'docker',
    labelledWords(`devcontainer.local_folder=${editorFolderOf(folder)}`),
  );
  return differenceText(first, second, events, labelled, logLines);
}

describe('The Open Recent entry and the label of a connected window (cards containers-43 and coverage-74)', function () {
  this.timeout(600_000);

  it('F-0502 AC-23 (ruling-1053-folder): picking a stored dev-container entry whose host folder was deleted makes no connection and creates nothing, shows the remembered title and indicator, the setup error with its buttons and Retry primary, More Actions... with its four items, the same error again after Retry and after Reload Window, and, once the dialog is dismissed, the Disconnected status with the container named', async () => {
    const folder = devContainerFolder('c43-recent', {
      name: 'C43 Recent',
      shutdownAction: 'none',
    });
    const starter = await openFolderWindow(
      devContainerFolder('c43-recent-starter'),
    );
    const window = 'c43-recent';
    try {
      const connected = await openFolderWindow(folder);
      await reopenInContainer(connected);
      await closeWindow(connected);
      const entry = (await recentlyOpenedIn(starter)).find(
        each =>
          each.remoteAuthority?.startsWith('dev-container+') === true &&
          each.uri.endsWith('/workspaces/c43-recent'),
      );
      // On Windows the closed window's last handles on the folder are let go a moment after the close.
      rmSync(folder, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 500,
      });
      const mark = containersLog().length;
      const kept = await statesRead(folder);
      void inWindow(starter, 'acceptance.agent.openWindow', entry?.uri ?? '');
      const dialog = await waitForDialog(window, 180_000);
      const shown = {
        title: withoutAdministratorMark(await windowTitle(window)),
        indicator: (await statusItem(window, 'status.host')).text,
        dialog: {
          message: dialog.message,
          buttons: dialog.buttons,
        },
        primary: await primaryButtonOf(window),
      };
      await answerDialog(window, 'More Actions...');
      await waitForQuickPick(window, 30_000);
      const pick = (await quickPickRows(window)).map(item => item.label);
      await chooseQuickPickRow(window, 'Reload Window');
      const afterReload = (await waitForDialog(window, 180_000)).details;
      await answerDialog(window, 'Retry');
      const afterRetry = (await waitForDialog(window, 180_000)).details;
      await pressEscape(window);
      const dismissed = await statusItemText(
        window,
        'status.host',
        `Disconnected from ${containerLabel('C43 Recent')}`,
        120_000,
      );
      const after = await statesRead(folder);
      const containersKept =
        JSON.stringify(after.states) === JSON.stringify(kept.states);
      deepStrictEqual(
        {
          shown,
          pick,
          details: [dialog.details, afterReload, afterRetry].every(text =>
            SETUP_DETAILS.includes(text),
          ),
          dismissed,
          containersKept,
          logged:
            containersLog()
              .slice(mark)
              .filter(line => line.includes("doesn't exist")).length > 0,
        },
        {
          shown: {
            title: `[c43-recent [Dev Container: C43 Recent${engineSuffix()}]]`,
            indicator: 'Opening Remote...',
            dialog: SETUP_FAILED,
            primary: 'Retry',
          },
          pick: [
            'Reload Window',
            'Edit devcontainer.json Locally',
            'Open Recent...',
            'Open Documentation',
          ],
          details: true,
          dismissed: `Disconnected from ${containerLabel('C43 Recent')}`,
          containersKept: true,
          logged: true,
        },
        containersKept
          ? undefined
          : `the folder's containers changed across the attempts:\n${await statesDifference(folder, kept, after, containersLog().slice(mark))}`,
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await closeWindow(starter).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
  it('F-0504 AC-2 (c74-static-label): the Open Recent list of a connected window has a new entry labelled with the folder name and [Dev Container], whatever the configuration’s name is', async () => {
    const folder = devContainerFolder('c74-static-label', {
      name: 'Name Not In The Label',
    });
    try {
      const window = await openFolderWindow(folder);
      await reopenInContainer(window);
      await startInWindow(window, 'workbench.action.openRecent');
      await waitForQuickPick(window, 30_000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      const rows = await detailedQuickPickRows(window);
      await pressEscape(window);
      await closeWindow(window);
      deepStrictEqual(
        rows.slice(0, 2).map(entry => entry.label),
        ['c74-static-label [Dev Container]', 'c74-static-label'],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0504 AC-28 (c74-name-change): a changed configuration name shows in the title, the indicator text and its label after a Reload Window, with the same container, not rebuilt', async () => {
    const folder = devContainerFolder('c74-name-change', {name: 'Before'});
    try {
      const window = await openFolderWindow(folder);
      await reopenInContainer(window);
      const [before = ''] = await devContainersOf(folder);
      devContainerFolder('c74-name-change', {name: 'After'});
      await reloadWindow(window);
      const text = await statusItemText(
        window,
        'status.host',
        containerLabel('After'),
        60_000,
      );
      const indicator = await statusItem(window, 'status.host');
      const state = {
        text,
        label: indicator.ariaLabel.endsWith(
          `Dev Container: After${engineSuffix()}`,
        ),
        title: await windowTitle(window),
        containers: await devContainersOf(folder),
      };
      await closeWindow(window);
      deepStrictEqual(state, {
        text: containerLabel('After'),
        label: true,
        title: `[c74-name-change [Dev Container: After${engineSuffix()}]]`,
        containers: [before],
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0501 AC-7 (c74-legacy-payload): a dev-container URI whose authority is the hex of the plain host path opens the folder in its dev container', async () => {
    const folder = devContainerFolder('c74-legacy', {
      name: 'Legacy Payload',
      shutdownAction: 'none',
    });
    const starter = await openFolderWindow(
      devContainerFolder('c74-legacy-starter'),
    );
    try {
      const authority = Buffer.from(folder).toString('hex');
      void inWindow(
        starter,
        'acceptance.agent.openWindow',
        `vscode-remote://dev-container%2B${authority}/workspaces/c74-legacy`,
      );
      await connectedToContainer('c74-legacy');
      // The indicator can still read "Opening Remote..." a moment after the window connects, as on a cold volume.
      const indicator = await statusItemText(
        'c74-legacy',
        'status.host',
        'Dev Container: Legacy Payload',
        60_000,
      );
      const state = {
        title: await windowTitle('c74-legacy'),
        indicator,
        containers: (await devContainersOfPlainFolder(folder)).length,
      };
      await closeWindow('c74-legacy');
      deepStrictEqual(state, {
        title: '[c74-legacy [Dev Container: Legacy Payload]]',
        indicator: 'Dev Container: Legacy Payload',
        containers: 1,
      });
    } finally {
      await closeWindow(starter).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
