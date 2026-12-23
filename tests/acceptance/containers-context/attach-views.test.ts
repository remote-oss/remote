import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  attachedAfter,
  attachedWindow,
  attachedWindowOpening,
  attachFileNameOf,
  attachFileOf,
  attachStorage,
  docker,
  listingOnly,
  openFolderIn,
  pickedContainerReporting,
  removeGroup,
  reopenedWindow,
  transportConnected,
  started,
} from '../windows/attach-support.ts';
import {
  menuOf,
  rowsOfOpenedView,
  underDevContainers,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  coreButtons,
  engineSuffix,
  shownLabel,
} from '../windows/platform-forms.ts';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  hexOf,
  inWindow,
  launchSetting,
  nextEmptyWindow,
  openWindowNames,
  reloadWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  dialogOf,
  collapsedRow,
  expandedRow,
  pageAddresses,
  pageOf,
  pageText,
  pressEscape,
  rememberPage,
  rememberPageAt,
  rowInlineActions,
  remoteExplorerSections,
  rowMenuAction,
  rowTooltipAfterRebuild,
  type RowDetails,
  type ShownDialog,
  type ViewRow,
  viewRows,
  titleActions,
  statusBarText,
  statusItemText,
  windowTitle,
  notifications,
  waitForDialog,
  waitForDialogReading,
  answerDialog,
  answerDialogAt,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';

const ATTACH_ITEMS = ['Attach in Current Window', 'Attach in New Window'];

/** A little more than the shutdown helper's grace after the last window closed (F-0417). */
const SHUTDOWN_GRACE_MILLISECONDS = 15_000;

/** The label of the row of a plain container of the harness's image. */
function imageLabel(): string {
  return variable('HARNESS_DEVCONTAINER_IMAGE');
}

/** How long core takes to say it cannot reconnect after the container stopped: "about 5 s" (F-0601 AC-59), with a run's slack. */
const RECONNECT_DIALOG_MILLISECONDS = 10_000;

/** The state of the container `name` as Docker reports it. */
async function stateOf(name: string): Promise<string> {
  return docker('inspect', '-f', '{{.State.Status}}', name);
}

/**
 * Answers Reload Window in window `attached`, and reads the dialog the reloaded window shows, which says the container is
 * not running (F-0601 AC-11), with the state `name` is in while it shows; then answers Start Container. The reloaded
 * window reports nothing until it attaches, so its dialog is looked for in the pages that are new.
 */
async function startedFromNotRunningDialog(
  attached: string,
  name: string,
): Promise<{dialog: ShownDialog; state: string}> {
  // The reloaded window can keep its page, so that page is not one of the earlier ones.
  const own = await pageOf(attached);
  const earlierPages = (await pageAddresses()).filter(page => page !== own);
  await answerDialog(attached, 'Reload Window');
  const {dialog, address} = await waitForDialogElsewhere(
    'local',
    240_000,
    earlierPages,
  ).catch(async (caught: unknown) => {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the container is ${await stateOf(name)}; the Dev Containers log ends ${JSON.stringify(containersLog().slice(-40))}`,
      {cause: caught},
    );
  });
  const state = await stateOf(name);
  await answerDialogAt(address, 'Start Container');
  return {dialog, state};
}

/** Waits until a window other than local is attached to a container again. */
async function attachedAgain(): Promise<void> {
  await waitFor(
    'a window to attach again after Start Container',
    async () => {
      for (const each of openWindowNames()) {
        const state =
          each === 'local'
            ? undefined
            : await windowState(each).catch(() => undefined);
        if (state?.remoteName === 'attached-container') {
          return true;
        }
      }
      return false;
    },
    240_000,
  );
}

/** Writes the attach file of container `name` so that its windows open `folder`. */
function openingFolder(name: string, folder: string): void {
  mkdirSync(path.dirname(attachFileOf(name)), {recursive: true});
  writeFileSync(attachFileOf(name), JSON.stringify({workspaceFolder: folder}));
}

/** The rows of the folders `/var` and `/tmp` among `shown`, each as its label and icon, in the order the view lists them. */
function folderRowsOf(shown: readonly RowDetails[]): string[][] {
  return shown
    .filter(each => ['var', 'tmp'].includes(each.label))
    .map(each => [each.label, each.icon]);
}

/**
 * Makes the container `name` of group `group` list alone, opens `/tmp` and then `/var` in a window attached to it with the
 * folder dialog, reads the folder rows its view lists, and closes the window: the history of the name holds both, `/var`
 * last, and none is active. No attach file of the profile is there before, so the window's own writes make the image
 * file, as a user's opening does. Gives the rows read, each as its label and icon.
 */
async function foldersOpenedInTurn(
  name: string,
  group: string,
  listed: (name: string, group: string) => Promise<void>,
): Promise<string[][]> {
  rmSync(attachStorage('imageConfigs'), {recursive: true, force: true});
  rmSync(attachStorage('nameConfigs'), {recursive: true, force: true});
  await listed(name, group);
  const image = await docker('inspect', '--format', '{{.Config.Image}}', name);
  const imageFile = path.join(
    attachStorage('imageConfigs'),
    attachFileNameOf(image),
  );
  const open = openWindowNames();
  const pagesBefore = await pageAddresses();
  let window = await attachedWindowOpening(name, open);
  // A window that opens a folder reloads into the same page but takes the folder's name, which an earlier row's window
  // of that name may have claimed already, so the page is remembered for each name the window takes.
  const [page, ...others] = (await pageAddresses()).filter(
    address => !pagesBefore.includes(address),
  );
  if (page === undefined || others.length > 0) {
    throw new Error(`the attach opened ${String(others.length + 1)} pages`);
  }
  for (const folder of ['/tmp', '/var']) {
    await openFolderIn(window, folder);
    await waitFor(
      `the image file to hold ${folder}`,
      () =>
        Promise.resolve(
          existsSync(imageFile) &&
            readFileSync(imageFile, 'utf8').includes(`"${folder}"`),
        ),
      120_000,
    );
    window = await reopenedWindow(window, open);
    await rememberPageAt(window, page);
  }
  const shown = await rowsOfOpenedView(window, rows =>
    ['var', 'tmp'].every(label => rows.some(each => each.label === label)),
  );
  await closeWindow(window);
  return folderRowsOf(shown);
}

describe('The views of attached containers (card containers-165, #2032)', function () {
  this.timeout(900_000);
  const windows: string[] = [];
  const files: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    for (const name of windows.splice(0)) {
      await closeWindow(name).catch(() => undefined);
    }
    // The shutdown helper of the closed windows ends after its grace; a window that joins one that is ending waits for it.
    await new Promise(resolve =>
      setTimeout(resolve, SHUTDOWN_GRACE_MILLISECONDS),
    );
    for (const file of files.splice(0)) {
      rmSync(file, {force: true});
    }
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  /** Starts the container `name` of group `group` and lists only it, in the view and in the picker. */
  async function listed(
    name: string,
    group: string,
    extra: readonly string[] = [],
  ): Promise<void> {
    await started(
      name,
      group,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      [],
      [],
      extra,
    );
    await setUserSetting('dev.containers.dockerPath', listingOnly(name, group));
  }

  it('F-0901 AC-28 (c165-own): the row of the window’s own plain container is under Other Containers with the active icon and the Connected tooltip, offers only the Attach actions inline, and has no Stop, Start or Remove in its menu', async () => {
    const name = 'c165-own';
    try {
      await listed(name, 'own');
      const attached = await attachedWindow(name);
      windows.push(attached);
      const rows = await rowsOfOpenedView(attached, shown =>
        shown.some(
          each => each.label === imageLabel() && each.icon === 'vm-active.svg',
        ),
      );
      const own = rows.find(each => each.label === imageLabel());
      deepStrictEqual(
        [
          underDevContainers(rows, imageLabel()),
          rows.findIndex(each => each.label === 'Other Containers') >= 0 &&
            rows.findIndex(each => each.label === 'Other Containers') <
              rows.findIndex(each => each.label === imageLabel()),
          own?.description,
          await rowTooltipAfterRebuild(attached, VIEW, imageLabel()),
          await rowInlineActions(attached, VIEW, imageLabel()),
          await menuOf(imageLabel(), attached),
        ],
        [
          false,
          true,
          name,
          `${imageLabel()} (${name}) Connected`,
          ATTACH_ITEMS,
          [...ATTACH_ITEMS, 'Show Details', 'Inspect', 'Show Container Log'],
        ],
      );
    } finally {
      await removeGroup('own');
    }
  });

  it('F-0901 AC-33 (c165-folder): when a folder is opened in the zero-folder attached window the row moves from Other Containers to Dev Containers, in another window and in that window itself, with the same label, description, icon, no children, tooltip, actions and menu', async () => {
    const name = 'c165-folder';
    try {
      await listed(name, 'folder');
      const attached = await attachedWindow(name);
      windows.push(attached);
      async function appearance(window: string): Promise<unknown[]> {
        const shownRow = (
          await rowsOfOpenedView(window, shown =>
            shown.some(each => each.label === imageLabel()),
          )
        ).find(each => each.label === imageLabel());
        return [
          shownRow?.label,
          shownRow?.description,
          shownRow?.icon,
          shownRow?.expanded,
          await rowTooltipAfterRebuild(window, VIEW, imageLabel()),
          await rowInlineActions(window, VIEW, imageLabel()),
          await menuOf(imageLabel(), window),
        ];
      }
      const before = await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const beforeAppearance = await appearance('local');
      const beforeOwn = await appearance(attached);
      const open = openWindowNames();
      await inWindow(
        attached,
        'acceptance.agent.updateWorkspaceFolders',
        0,
        0,
        [
          `vscode-remote://attached-container+${hexOf({containerName: `/${name}`})}/tmp`,
        ],
      );
      const after = await rowsOfOpenedView('local', shown =>
        underDevContainers(shown, imageLabel()),
      );
      const reopened = await reopenedWindow(attached, open);
      windows.push(reopened);
      const afterOwn = await rowsOfOpenedView(reopened, shown =>
        underDevContainers(shown, imageLabel()),
      );
      deepStrictEqual(
        [
          underDevContainers(before, imageLabel()),
          underDevContainers(after, imageLabel()),
          await appearance('local'),
          underDevContainers(afterOwn, imageLabel()),
          await appearance(reopened),
        ],
        [false, true, beforeAppearance, true, beforeOwn],
      );
    } finally {
      await removeGroup('folder');
    }
  });

  it('F-0901 AC-12, AC-13, F-0902 AC-9, AC-10, AC-19, AC-20, AC-23 (c165-children): two recorded folders make a parent row with a child each, most recent first, a recent child offers Open in Container and Remove Recent Folder, and removing one asks nothing and leaves the one-folder row with the Attach actions (F-0902 AC-9’s configured dev container half is c3848-configured’s, and of AC-23 only the attached-parent Given is read, not the Givens of a single-folder configured dev container and of an F-0404 multi-root workspace in one container)', async () => {
    const name = 'c165-children';
    try {
      await listed(name, 'children');
      openingFolder(name, '/tmp');
      files.push(attachFileOf(name));
      windows.push(await attachedWindow(name));
      openingFolder(name, '/var');
      windows.push(await attachedWindow(name));
      await rowsOfOpenedView('local', shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await expandedRow('local', VIEW, imageLabel());
      const rows = await rowsOfOpenedView('local', shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      const labels = rows.map(each => each.label);
      const newestFirst = labels.indexOf('var') < labels.indexOf('tmp');
      const inline = await rowInlineActions('local', VIEW, 'tmp');
      const [, varWindow = ''] = windows;
      await rowsOfOpenedView(varWindow, shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await expandedRow(varWindow, VIEW, imageLabel());
      const inVar = await rowsOfOpenedView(varWindow, shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      const [tmpWindow = ''] = windows;
      await rowsOfOpenedView(tmpWindow, shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      const ownParents: unknown[] = [];
      for (const window of [varWindow, tmpWindow]) {
        ownParents.push(await menuOf(imageLabel(), window));
      }
      const unconnectedParent = await menuOf(imageLabel());
      const activeInVar = [
        inVar.find(each => each.label === 'var')?.icon,
        inVar.find(each => each.label === 'tmp')?.icon,
        await menuOf('var', varWindow),
        await rowInlineActions(varWindow, VIEW, 'var'),
        await rowTooltipAfterRebuild(varWindow, VIEW, 'var'),
        await rowTooltipAfterRebuild('local', VIEW, 'tmp'),
      ];
      const containerBefore = await docker(
        'inspect',
        '-f',
        '{{.Id}} {{.State.Running}}',
        name,
      );
      for (const window of windows.splice(0)) {
        await closeWindow(window);
      }
      await rowMenuAction('local', VIEW, 'tmp', 'Remove Recent Folder');
      const afterRemoval = await rowsOfOpenedView('local', shown =>
        shown.every(each => each.label !== 'tmp'),
      );
      deepStrictEqual(
        [
          newestFirst,
          inline,
          activeInVar,
          ownParents,
          unconnectedParent,
          await dialogOf('local'),
          afterRemoval.some(each => each.label === 'var'),
          await menuOf(imageLabel()),
          containerBefore ===
            (await docker('inspect', '-f', '{{.Id}} {{.State.Running}}', name)),
        ],
        [
          true,
          [
            'Open in Container in Current Window',
            'Open in Container in New Window',
            'Remove Recent Folder',
          ],
          [
            'folder-active.svg',
            'folder.svg',
            ['Close Workspace'],
            [],
            'Active Folder var',
            'tmp',
          ],
          [
            [...ATTACH_ITEMS, 'Show Details', 'Inspect', 'Show Container Log'],
            [...ATTACH_ITEMS, 'Show Details', 'Inspect', 'Show Container Log'],
          ],
          [
            ...ATTACH_ITEMS,
            'Show Details',
            'Inspect',
            'Show Container Log',
            'Stop Container',
            'Remove Container',
          ],
          undefined,
          false,
          [
            ...ATTACH_ITEMS,
            'Show Details',
            'Inspect',
            'Show Container Log',
            'Stop Container',
            'Remove Container',
          ],
          true,
        ],
      );
    } finally {
      await removeGroup('children');
    }
  });

  it('F-0901 AC-13 (c165-order): three folders opened in sequence are listed newest first', async () => {
    const name = 'c165-order';
    try {
      await listed(name, 'order');
      files.push(attachFileOf(name));
      for (const folder of ['/tmp', '/var', '/usr']) {
        openingFolder(name, folder);
        windows.push(await attachedWindow(name));
      }
      await rowsOfOpenedView('local', shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await expandedRow('local', VIEW, imageLabel());
      const rows = await rowsOfOpenedView('local', shown =>
        ['usr', 'var', 'tmp'].every(label =>
          shown.some(each => each.label === label),
        ),
      );
      deepStrictEqual(
        rows
          .map(each => each.label)
          .filter(label => ['usr', 'var', 'tmp'].includes(label)),
        ['usr', 'var', 'tmp'],
      );
    } finally {
      await removeGroup('order');
    }
  });

  it('F-0902 AC-4 (c165-disconnected): when another window stops the container, the attached window gets core’s modal that it cannot reconnect, and its status bar reads Disconnected from Container and the image', async () => {
    const name = 'c165-stop';
    try {
      await listed(name, 'stop');
      const attached = await attachedWindow(name);
      windows.push(attached);
      await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === imageLabel()),
      );
      await rowMenuAction('local', VIEW, imageLabel(), 'Stop Container');
      await waitForDialog('local', 30_000);
      await answerDialog('local', 'Stop Container');
      const dialog = await waitForDialog(attached, 180_000);
      const indicator = await statusBarText(attached, 'status.host');
      deepStrictEqual(
        [dialog.details, [...dialog.buttons].sort(), indicator],
        [
          'Cannot reconnect. Please reload the window.',
          ['Cancel', 'Reload Window'],
          `Disconnected from ${shownLabel(`Container ${imageLabel()} (${name})`)}`,
        ],
      );
    } finally {
      await removeGroup('stop');
    }
  });

  it('F-0601 AC-59 (c5843-stopped-outside): a container stopped from outside gives the attached window core’s modal that it cannot reconnect within 10 s and the Disconnected indicator, and Reload Window gives the not-running dialog with Start Container, which starts the container and reattaches the window', async () => {
    const name = 'c5843-stopped';
    try {
      await started(name, 'stopped-outside');
      const attached = await attachedWindow(name);
      windows.push(attached);
      await transportConnected(attached);
      const image = await docker('inspect', '-f', '{{.Config.Image}}', name);
      await docker('stop', '-t', '0', name);
      const stoppedAt = Date.now();
      const dialog = await waitForDialog(attached, 60_000).catch(
        async (caught: unknown) => {
          throw new Error(
            `${caught instanceof Error ? caught.message : String(caught)}; the indicator reads ${await statusBarText(attached, 'status.host')}; the container is ${await stateOf(name)}; the Dev Containers log ends ${JSON.stringify(containersLog().slice(-30))}`,
            {cause: caught},
          );
        },
      );
      const seconds = Date.now() - stoppedAt;
      const indicator = await statusBarText(attached, 'status.host');
      const {dialog: notRunning, state} = await startedFromNotRunningDialog(
        attached,
        name,
      );
      await attachedAgain();
      deepStrictEqual(
        {
          cannotReconnect: [dialog.details, [...dialog.buttons].sort()],
          withinBound: seconds <= RECONNECT_DIALOG_MILLISECONDS,
          indicator,
          notRunning: [notRunning.details, notRunning.buttons],
          stateWhileShown: state,
          stateAfter: await stateOf(name),
        },
        {
          cannotReconnect: [
            'Cannot reconnect. Please reload the window.',
            ['Cancel', 'Reload Window'],
          ],
          withinBound: true,
          indicator: `Disconnected from ${shownLabel(`Container ${imageLabel()} (${name})`)}`,
          notRunning: [
            `Cannot attach to the container ${image} (${name})${engineSuffix()}, it is not running.`,
            coreButtons(['Close Remote', 'More Actions...', 'Start Container']),
          ],
          stateWhileShown: 'exited',
          stateAfter: 'running',
        },
        `the dialog came ${String(seconds)} ms after docker stop`,
      );
    } finally {
      await removeGroup('stopped-outside');
    }
  });

  it('F-0601 AC-62 (c5843-paused-outside): a container paused from outside gives the attached window no dialog or notification of ours, the Reconnecting indicator and core’s attempting-to-reconnect dialog, and Reload Window gives the not-running dialog with Start Container, which unpauses the same container and reattaches the window', async () => {
    const name = 'c5843-paused';
    try {
      const containerId = await started(name, 'paused-outside');
      const attached = await attachedWindow(name);
      windows.push(attached);
      await transportConnected(attached);
      const image = await docker('inspect', '-f', '{{.Config.Image}}', name);
      await docker('pause', name);
      const noticed: string[] = [];
      const shown = new Set<string>();
      const dialog = await waitFor(
        'core’s dialog that it will attempt to reconnect in some seconds',
        async () => {
          noticed.push(...(await notifications(attached)));
          const open = await dialogOf(attached);
          if (open !== undefined) {
            shown.add(open.details);
          }
          return (
            open?.details.startsWith('Attempting to reconnect in') ?? false
          );
        },
        300_000,
      )
        .then(() => waitForDialogReading(attached, 5_000))
        .catch(async (caught: unknown) => {
          throw new Error(
            `${caught instanceof Error ? caught.message : String(caught)}; the dialogs shown: ${JSON.stringify([...shown])}; the indicator reads ${await statusBarText(attached, 'status.host')}; the toasts read ${JSON.stringify(noticed)}; the container is ${await stateOf(name)}; the Dev Containers log ends ${JSON.stringify(containersLog().slice(-20))}`,
            {cause: caught},
          );
        });
      const indicator = await statusBarText(attached, 'status.host');
      const {dialog: notRunning, state} = await startedFromNotRunningDialog(
        attached,
        name,
      );
      await attachedAgain();
      deepStrictEqual(
        {
          noticed,
          attempting: [
            dialog.details.startsWith('Attempting to reconnect in'),
            dialog.details.endsWith('seconds...'),
            dialog.buttons,
          ],
          indicator: indicator.startsWith('Reconnecting to Container'),
          notRunning: [notRunning.details, notRunning.buttons],
          stateWhileShown: state,
          stateAfter: await stateOf(name),
          sameContainer: await docker('inspect', '-f', '{{.Id}}', name),
        },
        {
          noticed: [],
          attempting: [
            true,
            true,
            coreButtons(['Reload Window', 'Dismiss', 'Reconnect Now']),
          ],
          indicator: true,
          notRunning: [
            `Cannot attach to the container ${image} (${name})${engineSuffix()}, it is not running.`,
            coreButtons(['Close Remote', 'More Actions...', 'Start Container']),
          ],
          stateWhileShown: 'paused',
          stateAfter: 'running',
          sameContainer: containerId,
        },
      );
    } finally {
      await docker('unpause', name).catch(() => undefined);
      await removeGroup('paused-outside');
    }
  });

  it('F-0903 AC-4 (c165-details): the Details view of an attached container with no configuration lists only its name and image as attributes, its own mounts, and a toolbar without Rebuild Container', async () => {
    const name = 'c165-details';
    try {
      await listed(name, 'details', ['--volume', 'c165-details-data:/data']);
      const attached = await attachedWindow(name);
      windows.push(attached);
      let rows: ViewRow[] = [];
      let sections: string[] = [];
      try {
        await waitFor(
          'the Details section, titled with the image, and its rows',
          async () => {
            await inWindow(attached, 'workbench.view.remote');
            sections = await remoteExplorerSections(attached);
            rows = (await viewRows(attached, imageLabel())) ?? [];
            return rows.length > 0;
          },
          120_000,
        );
      } catch (caught) {
        throw new Error(
          `${caught instanceof Error ? caught.message : String(caught)}; the sections read: ${JSON.stringify(sections)}`,
          {cause: caught},
        );
      }
      const toolbar = await titleActions(attached, imageLabel());
      deepStrictEqual(
        [
          rows.map(each => [each.label, each.description, each.level]),
          toolbar.includes('Rebuild Container'),
          toolbar.includes('Attach in New Window'),
        ],
        [
          [
            ['Attributes', '', 1],
            ['Name', `/${name}`, 2],
            ['Image', variable('HARNESS_DEVCONTAINER_IMAGE'), 2],
            ['Mounts', '', 1],
            ['Volume mount', '', 2],
            ['Volume', 'c165-details-data', 3],
            ['Destination', '/data', 3],
          ],
          false,
          true,
        ],
      );
    } finally {
      await removeGroup('details');
      await docker('volume', 'rm', '--force', 'c165-details-data').catch(
        () => undefined,
      );
    }
  });

  it('F-0901 AC-20, AC-58 (c165-closed-part): when both windows are closed the two folders stay in their order with none active, and the parent row stays expanded through a Refresh and collapsed through two more, a new and a stopped container, a fold of the header, and a window that attaches again lists them in the same order and removing the container takes the row and its folders away (AC-58’s Reload Window step, which the harness cannot do to the local window, is not asserted; AC-20’s last-active clause is c165-closed-last-active’s)', async () => {
    const name = 'c165-closed';
    try {
      await listed(name, 'closed');
      openingFolder(name, '/tmp');
      files.push(attachFileOf(name));
      windows.push(await attachedWindow(name));
      openingFolder(name, '/var');
      windows.push(await attachedWindow(name));
      for (const window of windows.splice(0)) {
        await closeWindow(window);
      }
      await rowsOfOpenedView('local', shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await expandedRow('local', VIEW, imageLabel());
      function folders(shown: readonly RowDetails[]): boolean {
        return ['var', 'tmp'].every(label =>
          shown.some(each => each.label === label),
        );
      }
      const before = await rowsOfOpenedView('local', folders);
      await inWindow('local', 'remote-containers.explorerTargetsRefresh');
      const after = await rowsOfOpenedView('local', folders, 120_000, true);
      function summary(shown: readonly RowDetails[]): unknown[] {
        return [
          shown.find(
            each => each.label === imageLabel() && each.description === name,
          )?.expanded,
          shown
            .filter(each => ['var', 'tmp'].includes(each.label))
            .map(each => [each.label, each.icon === 'folder-active.svg']),
        ];
      }
      await collapsedRow('local', VIEW, imageLabel());
      for (let refresh = 0; refresh < 2; refresh += 1) {
        await inWindow('local', 'remote-containers.explorerTargetsRefresh');
        await rowsOfOpenedView(
          'local',
          shown => shown.some(each => each.label === imageLabel()),
          120_000,
          true,
        );
      }
      const collapsed = await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const stillCollapsed: unknown[] = [];
      /** The parent's summary once the row of `other` shows with `icon`, after a Refresh. */
      async function collapsedWhen(icon: string): Promise<unknown> {
        await inWindow('local', 'remote-containers.explorerTargetsRefresh');
        const shown = await rowsOfOpenedView(
          'local',
          rows =>
            rows.some(
              each =>
                each.description === 'c165-closed-new' && each.icon === icon,
            ) && rows.some(each => each.description === name),
          120_000,
          true,
        );
        return summary(shown);
      }
      await started('c165-closed-new', 'closed');
      stillCollapsed.push(await collapsedWhen('vm-running'));
      await docker('stop', 'c165-closed-new');
      stillCollapsed.push(await collapsedWhen('vm'));
      const beforeFold = await rowsOfOpenedView('local', shown =>
        shown.some(each => each.description === name),
      );
      const parentAt = beforeFold.findIndex(each => each.description === name);
      const headerAt = beforeFold.findIndex(each => each.label === VIEW);
      const otherAt = beforeFold.findIndex(
        each => each.label === 'Other Containers',
      );
      const parentUnderDevContainers =
        headerAt >= 0 &&
        headerAt < parentAt &&
        (otherAt === -1 || parentAt < otherAt);
      await collapsedRow('local', VIEW, VIEW);
      await expandedRow('local', VIEW, VIEW);
      stillCollapsed.push(
        summary(
          await rowsOfOpenedView(
            'local',
            shown => shown.some(each => each.description === name),
            120_000,
            true,
          ),
        ),
      );
      await expandedRow('local', VIEW, imageLabel());
      const reattached = await attachedWindow(name);
      windows.push(reattached);
      await rowsOfOpenedView(reattached, shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await expandedRow(reattached, VIEW, imageLabel());
      const again = (await rowsOfOpenedView(reattached, folders))
        .map(each => each.label)
        .filter(label => ['var', 'tmp'].includes(label));
      await closeWindow(windows.pop() ?? reattached);
      await docker('rm', '-f', name);
      const removed = await rowsOfOpenedView(
        'local',
        shown => shown.every(each => each.description !== name),
        120_000,
        true,
      );
      deepStrictEqual(
        [
          summary(before),
          summary(after),
          summary(collapsed),
          parentUnderDevContainers,
          stillCollapsed,
          again,
          removed.some(each => ['var', 'tmp'].includes(each.label)),
        ],
        [
          [
            true,
            [
              ['var', false],
              ['tmp', false],
            ],
          ],
          [
            true,
            [
              ['var', false],
              ['tmp', false],
            ],
          ],
          [false, []],
          true,
          [
            [false, []],
            [false, []],
            [false, []],
          ],
          ['var', 'tmp'],
          false,
        ],
      );
    } finally {
      await removeGroup('closed');
    }
  });

  it('F-0901 AC-20 (c165-closed-last-active): after two folders were opened in turn and their window closed, a window that attaches to the container again lists the same folders in the same order and opens directly into the last one, and removing the container takes its row and both folders away', async () => {
    const name = 'c5108-last';
    try {
      const before = await foldersOpenedInTurn(name, 'last', listed);
      const reattached = await attachedWindowOpening(name, openWindowNames());
      windows.push(reattached);
      const rows = await rowsOfOpenedView(reattached, shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      const reattachedFolders = (await windowState(reattached)).folders.map(
        folder => new URL(folder).pathname,
      );
      await closeWindow(windows.pop() ?? reattached);
      await docker('rm', '-f', name);
      const removed = await rowsOfOpenedView(
        'local',
        shown => shown.every(each => each.description !== name),
        120_000,
        true,
      );
      deepStrictEqual(
        [
          before,
          reattachedFolders,
          folderRowsOf(rows),
          removed.some(each => ['var', 'tmp'].includes(each.label)),
        ],
        [
          [
            ['var', 'folder-active.svg'],
            ['tmp', 'folder.svg'],
          ],
          ['/var'],
          before,
          false,
        ],
      );
    } finally {
      await removeGroup('last');
    }
  });

  it('F-0902 AC-21 (c165-stored-other-image): a container that takes the name of one attached before with another image and has no file of the name lists the earlier folders as child rows, and attaching to it shows no dialog and lands on no folder', async () => {
    const name = 'c5108-image';
    const other = 'c5108-other-image:latest';
    await docker('tag', variable('HARNESS_DEVCONTAINER_IMAGE'), other);
    try {
      await foldersOpenedInTurn(name, 'image', listed);
      await removeGroup('image');
      await started(name, 'image', other);
      await setUserSetting(
        'dev.containers.dockerPath',
        listingOnly(name, 'image'),
      );
      await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === other && each.expanded !== undefined),
      );
      await expandedRow('local', VIEW, other);
      const listing = await rowsOfOpenedView('local', shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      const warnings: Array<string | undefined> = [];
      const attached = await attachedAfter(async () => {
        warnings.push(await pickedContainerReporting(`/${name}`));
      }, openWindowNames());
      windows.push(attached);
      const text = await pageText(attached);
      const own = await rowsOfOpenedView(attached, shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      deepStrictEqual(
        [
          listing
            .filter(each => ['var', 'tmp'].includes(each.label))
            .map(each => each.label),
          warnings,
          await dialogOf('local'),
          (await windowState(attached)).folders,
          text.includes('Connected to remote.'),
          own
            .filter(each => ['var', 'tmp'].includes(each.label))
            .map(each => [each.label, each.icon]),
        ],
        [
          ['var', 'tmp'],
          [undefined],
          undefined,
          [],
          true,
          [
            ['var', 'folder.svg'],
            ['tmp', 'folder.svg'],
          ],
        ],
      );
    } finally {
      await removeGroup('image');
      await docker('rmi', other).catch(() => undefined);
    }
  });

  it('F-0901 AC-58 (c3848-reload): after Reload Window in an attached window the parent row that was collapsed is expanded with both child rows', async () => {
    const name = 'c3848-reload';
    try {
      await listed(name, 'reload');
      openingFolder(name, '/tmp');
      files.push(attachFileOf(name));
      windows.push(await attachedWindow(name));
      openingFolder(name, '/var');
      const second = await attachedWindow(name);
      windows.push(second);
      await rowsOfOpenedView(second, shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded !== undefined,
        ),
      );
      await collapsedRow(second, VIEW, imageLabel());
      const collapsed = await rowsOfOpenedView(second, shown =>
        shown.some(
          each => each.label === imageLabel() && each.expanded === false,
        ),
      );
      await reloadWindow(second);
      await rowsOfOpenedView(second, shown =>
        ['var', 'tmp'].every(label => shown.some(each => each.label === label)),
      );
      const reloaded = await rowsOfOpenedView(second, shown =>
        shown.some(each => each.label === imageLabel()),
      );
      deepStrictEqual(
        [
          collapsed.find(each => each.label === imageLabel())?.expanded,
          collapsed.some(each => ['var', 'tmp'].includes(each.label)),
          reloaded.find(each => each.label === imageLabel())?.expanded,
          reloaded
            .filter(each => ['var', 'tmp'].includes(each.label))
            .map(each => each.label),
        ],
        [false, false, true, ['var', 'tmp']],
      );
    } finally {
      await removeGroup('reload');
    }
  });

  it('F-0902 AC-33 (c165-exited-part): Attach in New Window on the row of an exited container starts it first and opens the attached window (the absence of the warning after a first attach and the Attach in Current Window variant are not asserted)', async () => {
    const name = 'c165-exited';
    try {
      await listed(name, 'exited');
      await docker('stop', name);
      await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === imageLabel() && each.icon === 'vm'),
      );
      const attached = await attachedAfter(async () => {
        await rowMenuAction(
          'local',
          VIEW,
          imageLabel(),
          'Attach in New Window',
        );
        await waitForDialog('local', 60_000).then(
          () => answerDialog('local', 'Got It'),
          () => undefined,
        );
      });
      windows.push(attached);
      deepStrictEqual(
        await docker('inspect', '-f', '{{.State.Running}}', name),
        'true',
      );
    } finally {
      await removeGroup('exited');
    }
  });

  it('F-0902 AC-8 (c165-again): a container in which /tmp was opened after attaching is attached to again from its row, in a New Window and in an empty window’s Current Window, and each opens /tmp directly with no dialog', async () => {
    const name = 'c165-again';
    const launchTitle = launchSetting('window.title');
    try {
      await setUserSetting('window.title', '[${rootName}]${remoteName}');
      await listed(name, 'again');
      const image = await docker('inspect', '-f', '{{.Config.Image}}', name);
      const imageFile = path.join(
        attachStorage('imageConfigs'),
        attachFileNameOf(image),
      );
      for (const file of [attachFileOf(name), imageFile]) {
        rmSync(file, {force: true});
        files.push(file);
      }
      const first = await attachedWindow(name);
      const open = openWindowNames();
      await openFolderIn(first, '/tmp');
      const opened = await reopenedWindow(first, open);
      windows.push(opened);
      await waitFor(
        'the window to open /tmp',
        async () => (await windowTitle(opened)).includes('[tmp '),
        120_000,
      );
      await waitFor(
        'the product to write /tmp into the attach file',
        () =>
          Promise.resolve(
            existsSync(imageFile) &&
              readFileSync(imageFile, 'utf8').includes('"/tmp"'),
          ),
        120_000,
      );
      await closeWindow(opened);
      windows.splice(0);
      await rowsOfOpenedView('local', shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const second = await attachedAfter(async () => {
        await rowMenuAction(
          'local',
          VIEW,
          imageLabel(),
          'Attach in New Window',
        );
      });
      windows.push(second);
      await waitFor(
        'the New Window to open /tmp',
        async () => (await windowTitle(second)).includes('[tmp '),
        120_000,
      );
      const inNewWindow = [
        await dialogOf('local'),
        await dialogOf(second),
        (await windowTitle(second)).includes('[tmp '),
      ];
      // Core focuses a window that has the folder open instead of reloading the current one, so the New Window goes first.
      await closeWindow(second);
      windows.splice(0);
      const current = await nextEmptyWindow(() =>
        inWindow('local', 'workbench.action.newWindow'),
      );
      windows.push(current);
      await rowsOfOpenedView(current, shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const known = openWindowNames();
      const mark = containersLog().length;
      await rowMenuAction(
        current,
        VIEW,
        imageLabel(),
        'Attach in Current Window',
      );
      await waitFor(
        'the empty window to connect',
        () =>
          Promise.resolve(
            containersLogSince(mark).some(line =>
              /Resolving Remote: \d+ ms/.test(line),
            ),
          ),
        180_000,
      );
      const attachedHere = await reopenedWindow(current, known);
      windows.push(attachedHere);
      await waitFor(
        'the Current Window to open /tmp',
        async () => (await windowTitle(attachedHere)).includes('[tmp '),
        120_000,
      );
      deepStrictEqual(
        [
          inNewWindow,
          await dialogOf(attachedHere),
          (await windowTitle(attachedHere)).includes('[tmp '),
        ],
        [[undefined, undefined, true], undefined, true],
      );
    } finally {
      await setUserSetting('window.title', launchTitle);
      await removeGroup('again');
    }
  });

  it('F-0902 AC-46 (c165-own-again-part): Attach in Current Window on the own row of a window attached to a plain running container with no folder reloads that window into the same container, and Attach in New Window opens a second window on it, with no dialog and no new container (the transient "Opening Remote..." status and its notification are not asserted)', async () => {
    const name = 'c165-own-again';
    try {
      await listed(name, 'own-again');
      const attached = await attachedWindow(name);
      windows.push(attached);
      await rowsOfOpenedView(attached, shown =>
        shown.some(each => each.label === imageLabel()),
      );
      function attachedIndicator(window: string): Promise<unknown> {
        return statusItemText(
          window,
          'status.host',
          shownLabel(`Container ${imageLabel()} (${name})`),
          60_000,
        );
      }
      function containers(): Promise<string> {
        return docker(
          'ps',
          '-aq',
          '--filter',
          'label=remote-oss.c162=own-again',
        );
      }
      const containersBefore = await containers();
      const open = openWindowNames();
      const reloadedPage = await pageOf(attached);
      const mark = containersLog().length;
      await rowMenuAction(
        attached,
        VIEW,
        imageLabel(),
        'Attach in Current Window',
      );
      await waitFor(
        'the window to connect again',
        () =>
          Promise.resolve(
            containersLogSince(mark).some(line =>
              /Resolving Remote: \d+ ms/.test(line),
            ),
          ),
        180_000,
      );
      const current = await reopenedWindow(attached, open);
      // The page reloads in place: two folder-less pages of the editor look alike, so the window keeps the page it had.
      await rememberPageAt(current, reloadedPage);
      windows.push(current);
      await attachedIndicator(current);
      const reloaded = [
        await dialogOf(current),
        await containers(),
        openWindowNames().length === open.length,
      ];
      await rowsOfOpenedView(current, shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const second = await attachedAfter(async () => {
        await rowMenuAction(
          current,
          VIEW,
          imageLabel(),
          'Attach in New Window',
        );
      });
      windows.push(second);
      await attachedIndicator(current);
      deepStrictEqual(
        [
          reloaded,
          await dialogOf(second),
          await dialogOf(current),
          await containers(),
          second === current,
        ],
        [
          [undefined, containersBefore, true],
          undefined,
          undefined,
          containersBefore,
          false,
        ],
      );
    } finally {
      await removeGroup('own-again');
    }
  });
});
