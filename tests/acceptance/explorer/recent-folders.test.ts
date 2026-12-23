/**
 * @fileoverview The recent folders under a target: the rows the view builds from Remote - SSH's folder history, their
 * order and look, and its remove action (card coverage-122, F-5104). The file runs after the gate rows, so the
 * launch's local window is an SSH one; every row opens the windows it needs from the reloaded one.
 */

import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  appendScript,
  closeWindow,
  inWindow,
  isOpen,
  moveFocusAway,
  nextEmptyWindow,
  onHost,
  readUserSettings,
  recordLines,
  relaunch,
  reloadWindow,
  startInWindow,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
  windowEvents,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  actionTooltip,
  clickDialogButton,
  clickRowLabel,
  chooseSettingOption,
  dialogOf,
  enumOptionsOf,
  hoverRow,
  notifications,
  notificationsSettled,
  pressControlAltF,
  pressEnter,
  pressEscape,
  pressShiftArrow,
  pressSpace,
  quickPickFacts,
  quickPickRows,
  rememberPage,
  rowAction,
  rowContextMenu,
  rowContextMenuByKey,
  rowDetails,
  rowMenuAction,
  rowTooltip,
  selectedRows,
  shownRowActionIcons,
  shownRowActionTitles,
  settingsItems,
  titleAction,
  toggleRow,
  viewRows,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {VIEW} from '../windows/explorer-rows.ts';
import {
  bindKeys,
  connectedTo,
  folderRowsOf,
  foldersSettled,
  HOME,
  historyOf,
  newWindowsSince,
  showRemoteView,
} from '../windows/explorer-folders.ts';
import {stateKeyNames} from '../windows/global-state.ts';
import {openMemoryWindow, writeMemoryFile} from '../windows/folder-windows.ts';
import {readStateDatabase} from '../windows/state-database.ts';
import {reloadedWindow} from './reloaded-window.ts';
import {recordedButtons} from '../windows/platform-forms.ts';

/** The view's actions and refresh, and the host of a second, reachable alias. */
const CURRENT = 'Connect in Current Window...';
const IN_NEW = 'Connect in New Window...';
const REMOVE = 'Remove from Recent List';
const REFRESH = 'Refresh';

/** The window every row opens its own from: the launch's local window reloaded into an SSH one. */
let driver = '';

describe('the recent folders under a target (card coverage-122)', function () {
  this.timeout(300_000);

  before(async () => {
    driver = await reloadedWindow();
  });

  /** The row's own local window on a new folder of the run, showing the Remotes view; its name. */
  async function viewWindowIn(label: string): Promise<string> {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'explorer-folders',
      label,
    );
    mkdirSync(folder, {recursive: true});
    await inWindow(
      driver,
      'acceptance.agent.openWindow',
      pathToFileURL(folder).href,
    );
    await waitFor(
      `window ${label} to activate its agent`,
      () => windowEvents(label).some(each => each.event === 'activated'),
      120_000,
    );
    await inWindow(label, 'workbench.view.remote');
    return label;
  }

  /**
   * Opens `target` (an absolute path on `alias`) in a window of its own named `windowName`, waits until the history
   * holds it first, then closes the window: a window of the run is a recorded visit.
   */
  async function recordVisit(
    alias: string,
    target: string,
    windowName: string,
  ): Promise<void> {
    await onHost('mkdir', '-p', path.posix.dirname(target));
    await inWindow(
      driver,
      'acceptance.agent.openWindow',
      `vscode-remote://ssh-remote+${alias}${target}`,
    );
    await waitFor(
      `window ${windowName} to activate its agent`,
      () => windowEvents(windowName).some(each => each.event === 'activated'),
      120_000,
    );
    await connectedTo(windowName, alias);
    await waitFor(
      `the history of ${alias} to start with ${target}`,
      async () => (await historyOf(driver))[alias]?.[0]?.path === target,
      120_000,
    );
    // closeWindow resolves once the window is gone, so the visit stands on its close.
    await closeWindow(windowName);
  }

  /** Closes the window `name` when it is open: a window a row reloaded away, or never made, is not. */
  async function closeIfOpen(name: string): Promise<void> {
    if (isOpen(name)) {
      await closeWindow(name, 120_000);
    }
  }

  /**
   * Seeds the SSH companion's folder history with `hosts`, the whole history: the relaunch restarts the launch's
   * editor and seeds it through the product's own store between the stop and the start, so the earlier rows' entries
   * are wiped, and reopens the window on its folder. The view is shown in the window again. The relaunch stops the launch's whole editor, so the
   * driver is the new start's own window, which the relaunch names in its answer, or the rows after this one send
   * their commands to a dead window.
   */
  async function seedHistory(
    window: string,
    hosts: ReadonlyArray<{
      hostKey: string;
      entries: ReadonlyArray<{path: string; kind: 'folder' | 'workspace'}>;
    }>,
  ): Promise<void> {
    const own = await relaunch(window, {
      environment: {},
      history: hosts,
    });
    const before = driver;
    driver = own;
    console.log(
      `the launch's own window stands after the relaunch: ${driver} (it was ${before})`,
    );
    await inWindow(driver, 'acceptance.agent.activeEditorText');
    await inWindow(window, 'workbench.view.remote');
  }

  /** The expanded state of the host row `label` in window `window`: a leaf is undefined, a collapsed row false. */
  async function hostExpanded(
    window: string,
    label: string,
  ): Promise<boolean | undefined> {
    const rows = (await viewRows(window, VIEW)) ?? [];
    return rows.find(entry => entry.level === 2 && entry.label === label)
      ?.expanded;
  }

  it('F-5104 AC-1 (c122-mru): folders opened on a host in order come back most recent first under its expanded row', async () => {
    const window = await viewWindowIn('c122-mru');
    const scope = `${HOME}/c122-mru-`;
    try {
      for (const name of ['a', 'b', 'c']) {
        await recordVisit('harness', `${scope}${name}`, `c122-mru-${name}`);
      }
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [`${scope}c`, `${scope}b`, `${scope}a`],
        scope,
      );
      const rows = (await viewRows(window, VIEW)) ?? [];
      const host = rows.find(
        entry => entry.level === 2 && entry.label === 'harness',
      );
      deepStrictEqual(
        [
          host?.expanded,
          (await folderRowsOf(window, 'harness'))
            .map(entry => entry.description)
            .filter(each => each.startsWith(scope)),
        ],
        [true, [`${scope}c`, `${scope}b`, `${scope}a`]],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-3 (c122-row): a folder row is labelled with the base name, describes the full path, has no icon and its tooltip', async () => {
    const window = await viewWindowIn('c122-row');
    const target = `${HOME}/c122-row-alpha`;
    try {
      await recordVisit('harness', target, 'c122-row-alpha');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-row-`);
      const detail = ((await rowDetails(window, VIEW)) ?? []).find(
        each => each.label === 'c122-row-alpha',
      );
      const tooltip = await rowTooltip(window, VIEW, 'c122-row-alpha');
      deepStrictEqual(
        [detail?.label, detail?.description, detail?.icon, tooltip],
        ['c122-row-alpha', target, '', `'${target}' on harness`],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-4 (c122-ws): a workspace-file row is the file name plus (Workspace) with its path and the folder row two actions', async () => {
    const window = await viewWindowIn('c122-ws-view');
    const folder = `${HOME}/c122-ws`;
    const target = `${folder}/x.code-workspace`;
    try {
      await onHost('mkdir', '-p', folder);
      await onHost(
        'bash',
        '-c',
        `printf '%s' '{"folders":[{"path":"${folder}"}]}' > '${target}'`,
      );
      await recordVisit('harness', folder, 'c122-ws');
      await recordVisit('harness', target, 'c122-ws');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target, folder], folder);
      await hoverRow(window, VIEW, 'x (Workspace)');
      const wsTitles = await shownRowActionTitles(
        window,
        VIEW,
        'x (Workspace)',
      );
      await hoverRow(window, VIEW, 'c122-ws');
      const folderTitles = await shownRowActionTitles(window, VIEW, 'c122-ws');
      const wsMenu = await rowContextMenu(window, VIEW, 'x (Workspace)');
      const folderMenu = await rowContextMenu(window, VIEW, 'c122-ws');
      const detail = ((await rowDetails(window, VIEW)) ?? []).find(
        each => each.label === 'x (Workspace)',
      );
      const tooltip = await rowTooltip(window, VIEW, 'x (Workspace)');
      deepStrictEqual(
        [
          detail?.description,
          detail?.icon,
          tooltip,
          wsTitles,
          folderTitles,
          wsMenu,
          folderMenu,
        ],
        [
          target,
          '',
          `'${target}' on harness`,
          [CURRENT, IN_NEW],
          [CURRENT, IN_NEW],
          [CURRENT, IN_NEW, REMOVE],
          [CURRENT, IN_NEW, REMOVE],
        ],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-5 (c122-buttons): a folder row shows no inline action until it is hovered, then the two connect buttons with their tooltips', async () => {
    const window = await viewWindowIn('c122-buttons');
    const target = `${HOME}/c122-buttons-alpha`;
    try {
      await recordVisit('harness', target, 'c122-buttons-alpha');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [target],
        `${HOME}/c122-buttons-`,
      );
      await hoverRow(window, VIEW, undefined);
      const before = await shownRowActionTitles(
        window,
        VIEW,
        'c122-buttons-alpha',
      );
      await hoverRow(window, VIEW, 'c122-buttons-alpha');
      const shown = await shownRowActionTitles(
        window,
        VIEW,
        'c122-buttons-alpha',
      );
      const currentTooltip = await actionTooltip(
        window,
        VIEW,
        'c122-buttons-alpha',
        CURRENT,
      );
      const newTooltip = await actionTooltip(
        window,
        VIEW,
        'c122-buttons-alpha',
        IN_NEW,
      );
      // The focused case: the row a click focuses keeps its buttons once the mouse leaves.
      await clickRowLabel(window, VIEW, 'c122-buttons-alpha');
      await hoverRow(window, VIEW, undefined);
      const focused = await shownRowActionTitles(
        window,
        VIEW,
        'c122-buttons-alpha',
      );
      const icons = await shownRowActionIcons(
        window,
        VIEW,
        'c122-buttons-alpha',
      );
      deepStrictEqual(
        [before, shown, currentTooltip, newTooltip, focused, icons],
        [
          [],
          [CURRENT, IN_NEW],
          CURRENT,
          IN_NEW,
          [CURRENT, IN_NEW],
          ['arrow-right', 'empty-window'],
        ],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-6 (c122-menu): the context menu of a folder row holds the three entries in order, and no host row offers Remove', async () => {
    const window = await viewWindowIn('c122-menu');
    const target = `${HOME}/c122-menu-alpha`;
    try {
      await recordVisit('harness', target, 'c122-menu-alpha');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-menu-`);
      const folderMenu = await rowContextMenu(window, VIEW, 'c122-menu-alpha');
      const hostMenu = await rowContextMenu(window, VIEW, 'harness');
      deepStrictEqual(
        [folderMenu, hostMenu.includes(REMOVE)],
        [[CURRENT, IN_NEW, REMOVE], false],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-13 (c122-alpha): with the sort order alphabetical the rows come in recorded-path code order, case-sensitive', async () => {
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-alpha');
    try {
      await userSettings({
        'remote-explorer.foldersSortOrder': 'alphabetical',
      });
      const names = ['Charlie', '_under', 'alpha', 'bravo', 'zz/aaa-label'];
      for (const name of names) {
        await recordVisit(
          'harness',
          `${HOME}/c122-alpha/${name}`,
          path.posix.basename(name),
        );
      }
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        names.map(each => `${HOME}/c122-alpha/${each}`),
        `${HOME}/c122-alpha/`,
      );
    } finally {
      restoreUserSettings(saved);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-16 (c122-collapsed): with the collapse setting every host starts collapsed with a twisty, and a host without history shows no child row', async () => {
    const saved = readUserSettings();
    try {
      await userSettings({'remote-explorer.collapseRecentFolders': true});
      const window = await viewWindowIn('c122-collapsed');
      try {
        await waitFor(
          `window ${window} to render its hosts collapsed`,
          async () => {
            const rows = (await viewRows(window, VIEW)) ?? [];
            const hosts = rows.filter(entry => entry.level === 2);
            return (
              hosts.length > 0 && hosts.every(entry => entry.expanded === false)
            );
          },
          30_000,
        );
        await toggleRow(window, VIEW, 'refused');
        const rows = (await viewRows(window, VIEW)) ?? [];
        const hosts = rows.filter(entry => entry.level === 2);
        const refused = hosts.find(entry => entry.label === 'refused');
        const children = rows.filter(entry => entry.level > 2);
        deepStrictEqual(
          [
            refused?.expanded === true,
            hosts
              .filter(entry => entry.label !== 'refused')
              .every(entry => entry.expanded === false),
            children.length,
            (await folderRowsOf(window, 'refused')).length,
          ],
          [true, true, 0, 0],
        );
      } finally {
        await closeWindow(window);
      }
    } finally {
      restoreUserSettings(saved);
    }
  });

  it('F-5104 AC-19 (c122-remove): a removed folder row is gone at once, with no notice, and stays gone in a restarted window', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-remove');
    const target = `${HOME}/c122-remove-1`;
    try {
      await recordVisit('harness', target, 'c122-remove-1');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-remove-`);
      await rowMenuAction(window, VIEW, 'c122-remove-1', REMOVE);
      await foldersSettled(window, 'harness', [], `${HOME}/c122-remove-`);
      // The acting window restarts itself: the entry stays gone in it.
      await reloadWindow(window);
      await inWindow(window, 'workbench.view.remote');
      await waitFor(
        `the harness host row in the restarted window ${window}`,
        async () =>
          ((await viewRows(window, VIEW)) ?? []).some(
            entry => entry.level === 2 && entry.label === 'harness',
          ),
        60_000,
      );
      await titleAction(window, VIEW, REFRESH);
      // The [] read below passes on the first read where no row is drawn, so the earlier rows come first:
      // the read then says the removed row stayed gone, not that nothing had loaded.
      await waitFor(
        'the restarted window to show the earlier rows',
        async () =>
          (await folderRowsOf(window, 'harness')).some(each =>
            each.description.startsWith(`${HOME}/c122-mru-`),
          ),
        15_000,
      );
      await foldersSettled(window, 'harness', [], `${HOME}/c122-remove-`);
      const second = await viewWindowIn('c122-remove-2');
      try {
        await waitFor(
          `window ${second} to show the earlier rows`,
          async () =>
            (await folderRowsOf(second, 'harness')).some(each =>
              each.description.startsWith(`${HOME}/c122-mru-`),
            ),
          15_000,
        );
        await foldersSettled(second, 'harness', [], `${HOME}/c122-remove-`);
        deepStrictEqual(
          [
            recordLines('notice', window),
            (await historyOf(driver)).harness?.filter(entry =>
              entry.path.startsWith(`${HOME}/c122-remove-`),
            ) ?? [],
          ],
          [[], []],
        );
      } finally {
        await closeWindow(second);
      }
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-21 (c122-solo-leaf): removing the last folder row of a host leaves the host row a leaf without a twisty', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-solo-view');
    const target = `${HOME}/c122-solo`;
    try {
      await recordVisit('jumped', target, 'c122-solo');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'jumped', [target]);
      await rowMenuAction(window, VIEW, 'c122-solo', REMOVE);
      await foldersSettled(window, 'jumped', []);
      const rows = (await viewRows(window, VIEW)) ?? [];
      const host = rows.find(
        entry => entry.level === 2 && entry.label === 'jumped',
      );
      deepStrictEqual(
        [
          host?.expanded,
          (await folderRowsOf(window, 'jumped')).length,
          (await historyOf(driver)).jumped,
        ],
        [undefined, 0, undefined],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-7 (c122-current): a current-window connect on a reachable folder reloads the same window into it, with no other window and no notice', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-current');
    const target = `${HOME}/c122-current-a`;
    try {
      await recordVisit('harness', target, 'c122-current-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [target],
        `${HOME}/c122-current-`,
      );
      const openBefore = windowNames().filter(isOpen);
      await rowAction(window, VIEW, 'c122-current-a', CURRENT);
      await waitFor(
        `window c122-current-a to stand on ssh-remote+harness`,
        async () =>
          (await windowState('c122-current-a')).remoteAuthority ===
          'ssh-remote+harness',
        120_000,
      );
      const firstCase = [
        openBefore.includes(window),
        isOpen(window),
        windowNames().filter(
          name => isOpen(name) && !openBefore.includes(name),
        ),
        await notifications('c122-current-a'),
        await quickPickFacts('c122-current-a'),
      ];
      // The SSH window on another folder of the same host: the same reload, with no other window.
      const second = `${HOME}/c122-current-b`;
      await recordVisit('harness', second, 'c122-current-b');
      const acting = `${HOME}/c122-current-other`;
      await onHost('mkdir', '-p', acting);
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${acting}`,
      );
      await waitFor(
        'window c122-current-other to activate its agent',
        () =>
          windowEvents('c122-current-other').some(
            each => each.event === 'activated',
          ),
        120_000,
      );
      await connectedTo('c122-current-other', 'harness');
      await inWindow('c122-current-other', 'workbench.view.remote');
      await titleAction('c122-current-other', VIEW, REFRESH);
      await foldersSettled(
        'c122-current-other',
        'harness',
        [acting, second, target],
        `${HOME}/c122-current-`,
      );
      const beforeSecond = windowNames().filter(isOpen);
      await rowAction('c122-current-other', VIEW, 'c122-current-b', CURRENT);
      await waitFor(
        'window c122-current-b to stand on ssh-remote+harness',
        async () =>
          windowNames().includes('c122-current-b') &&
          (await windowState('c122-current-b')).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      const newAfterSecond = windowNames().filter(
        name => isOpen(name) && !beforeSecond.includes(name),
      );
      // The SSH window on another folder of another host: the same reload onto the other host's folder.
      const third = `${HOME}/c122-current-c`;
      await recordVisit('harness', third, 'c122-current-c');
      const jumpedFolder = `${HOME}/c122-current-jumped`;
      await onHost('mkdir', '-p', jumpedFolder);
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+jumped${jumpedFolder}`,
      );
      await waitFor(
        'window c122-current-jumped to activate its agent',
        () =>
          windowEvents('c122-current-jumped').some(
            each => each.event === 'activated',
          ),
        120_000,
      );
      await connectedTo('c122-current-jumped', 'jumped');
      await inWindow('c122-current-jumped', 'workbench.view.remote');
      await titleAction('c122-current-jumped', VIEW, REFRESH);
      // The window stands on the other host's folder, and the harness rows it lists are the ones its history holds.
      await foldersSettled('c122-current-jumped', 'jumped', [jumpedFolder]);
      await foldersSettled(
        'c122-current-jumped',
        'harness',
        [third, second, acting, target],
        `${HOME}/c122-current-`,
      );
      const beforeThird = windowNames().filter(isOpen);
      await rowAction('c122-current-jumped', VIEW, 'c122-current-c', CURRENT);
      await waitFor(
        'window c122-current-c to stand on ssh-remote+harness',
        async () =>
          windowNames().includes('c122-current-c') &&
          (await windowState('c122-current-c')).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      // The second case reads the acting window itself: it reloads into the folder, so the name it stood on
      // is gone with it, and a connect that left the acting window standing would fail here.
      const restCases = [
        newAfterSecond,
        isOpen('c122-current-other'),
        (await windowState('c122-current-b')).folders.map(decodeURIComponent),
        await notifications('c122-current-b'),
        await quickPickFacts('c122-current-b'),
        windowNames().filter(isOpen).length === beforeThird.length,
        (await windowState('c122-current-c')).folders.map(decodeURIComponent),
        await notifications('c122-current-c'),
        await quickPickFacts('c122-current-c'),
      ];
      deepStrictEqual(
        [firstCase, restCases],
        [
          [true, false, ['c122-current-a'], [], undefined],
          [
            ['c122-current-b'],
            false,
            [`vscode-remote://ssh-remote+harness${second}`],
            [],
            undefined,
            true,
            [`vscode-remote://ssh-remote+harness${third}`],
            [],
            undefined,
          ],
        ],
      );
    } finally {
      await closeIfOpen('c122-current-b');
      await closeIfOpen('c122-current-c');
      await closeIfOpen('c122-current-a');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-8 (c122-first): after a current-window connect, the reloaded window lists the folder first under its host, unmarked', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-first-view');
    const older = `${HOME}/c122-first-a`;
    const newer = `${HOME}/c122-first-b`;
    try {
      await recordVisit('harness', older, 'c122-first-a');
      await recordVisit('harness', newer, 'c122-first-b');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [newer, older],
        `${HOME}/c122-first-`,
      );
      await rowAction(window, VIEW, 'c122-first-a', CURRENT);
      await waitFor(
        `window c122-first-a to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes('c122-first-a') &&
          (await windowState('c122-first-a')).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      const reloaded = 'c122-first-a';
      await inWindow(reloaded, 'workbench.view.remote');
      await titleAction(reloaded, VIEW, REFRESH);
      await foldersSettled(
        reloaded,
        'harness',
        [older, newer],
        `${HOME}/c122-first-`,
      );
      const detail = ((await rowDetails(reloaded, VIEW)) ?? []).find(
        each => each.label === 'c122-first-a',
      );
      deepStrictEqual(
        [
          (await folderRowsOf(reloaded, 'harness'))
            .map(entry => entry.description)
            .filter(each => each.startsWith(`${HOME}/c122-first-`)),
          detail?.icon,
          detail?.ariaLabel,
          isOpen('c122-first-view'),
        ],
        [[older, newer], '', `'${older}' on harness, has actions`, false],
      );
    } finally {
      await closeIfOpen('c122-first-a');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-9 (c122-newwin): a new-window connect opens exactly one window on the remote folder, and the acting window keeps its folder and view', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-newwin');
    const target = `${HOME}/c122-newwin-a`;
    try {
      await recordVisit('harness', target, 'c122-newwin-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-newwin-`);
      const openBefore = windowNames().filter(isOpen);
      await rowAction(window, VIEW, 'c122-newwin-a', IN_NEW);
      await waitFor(
        `window c122-newwin-a to stand on ssh-remote+harness`,
        async () =>
          (await windowState('c122-newwin-a')).remoteAuthority ===
          'ssh-remote+harness',
        120_000,
      );
      deepStrictEqual(
        [
          windowNames().filter(
            name => isOpen(name) && !openBefore.includes(name),
          ),
          (await windowState(window)).remoteAuthority,
          (await windowState(window)).folders.length,
          ((await viewRows(window, VIEW)) ?? []).length > 0,
        ],
        [['c122-newwin-a'], null, 1, true],
      );
    } finally {
      await closeIfOpen('c122-newwin-a');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-10 (c122-newwin-open): a new-window connect on a folder already open opens no window, shows no notice and changes no order', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-nwo-view');
    const target = `${HOME}/c122-nwo-a`;
    const open = 'c122-nwo-a';
    try {
      await onHost('mkdir', '-p', path.posix.dirname(target));
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${target}`,
      );
      await waitFor(
        `window ${open} to activate its agent`,
        () => windowEvents(open).some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo(open, 'harness');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-nwo-`);
      const before = windowNames();
      await rowAction(window, VIEW, 'c122-nwo-a', IN_NEW);
      const firstCase = [
        await newWindowsSince(before),
        await notificationsSettled(window),
        ((await historyOf(driver)).harness ?? [])
          .map(entry => entry.path)
          .filter(each => each.startsWith(`${HOME}/c122-nwo-`)),
      ];
      // The folder open in the acting window itself: the same nothing happens.
      await inWindow(open, 'workbench.view.remote');
      await titleAction(open, VIEW, REFRESH);
      await foldersSettled(open, 'harness', [target], `${HOME}/c122-nwo-`);
      const beforeSecond = windowNames();
      await rowAction(open, VIEW, 'c122-nwo-a', IN_NEW);
      const secondCase = [
        await newWindowsSince(beforeSecond),
        await notificationsSettled(open),
        ((await historyOf(driver)).harness ?? [])
          .map(entry => entry.path)
          .filter(each => each.startsWith(`${HOME}/c122-nwo-`)),
      ];
      deepStrictEqual(
        [firstCase, secondCase],
        [
          [[], [], [target]],
          [[], [], [target]],
        ],
      );
    } finally {
      await closeIfOpen(open);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-11 (c122-current-same): a current-window connect on the folder the acting window is already on does nothing', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-cs-view');
    const acted = `${HOME}/c122-cs-a`;
    const other = `${HOME}/c122-cs-b`;
    try {
      await onHost('mkdir', '-p', path.posix.dirname(acted));
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${acted}`,
      );
      await waitFor(
        `window c122-cs-a to activate its agent`,
        () =>
          windowEvents('c122-cs-a').some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo('c122-cs-a', 'harness');
      await recordVisit('harness', other, 'c122-cs-b');
      await inWindow('c122-cs-a', 'workbench.view.remote');
      await titleAction('c122-cs-a', VIEW, REFRESH);
      await foldersSettled(
        'c122-cs-a',
        'harness',
        [other, acted],
        `${HOME}/c122-cs-`,
      );
      const before = windowNames();
      const activatedBefore = windowEvents('c122-cs-a').filter(
        each => each.event === 'activated',
      ).length;
      await rowAction('c122-cs-a', VIEW, 'c122-cs-a', CURRENT);
      await foldersSettled(
        'c122-cs-a',
        'harness',
        [other, acted],
        `${HOME}/c122-cs-`,
      );
      deepStrictEqual(
        [
          await newWindowsSince(before),
          windowEvents('c122-cs-a').filter(each => each.event === 'activated')
            .length,
          await notifications('c122-cs-a'),
          (await windowState('c122-cs-a')).remoteAuthority,
          ((await historyOf(driver)).harness ?? [])
            .map(entry => entry.path)
            .filter(each => each.startsWith(`${HOME}/c122-cs-`)),
        ],
        [[], activatedBefore, [], 'ssh-remote+harness', [other, acted]],
      );
    } finally {
      await closeIfOpen('c122-cs-a');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-12 (c122-ws-current): a current-window connect on a workspace row opens the workspace', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-wsc-view');
    const folder = `${HOME}/c122-wsc`;
    const target = `${folder}/y.code-workspace`;
    try {
      await onHost('mkdir', '-p', folder);
      await onHost(
        'bash',
        '-c',
        `printf '%s' '{"folders":[{"path":"${folder}"}]}' > '${target}'`,
      );
      await recordVisit('harness', target, 'c122-wsc');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], folder);
      await rowAction(window, VIEW, 'y (Workspace)', CURRENT);
      await waitFor(
        `window c122-wsc to stand on the workspace`,
        async () =>
          windowNames().includes('c122-wsc') &&
          (await windowState('c122-wsc')).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      const state = await windowState('c122-wsc');
      deepStrictEqual(
        [
          await windowTitle('c122-wsc'),
          state.workspaceFile,
          state.remoteAuthority,
          isOpen('c122-wsc-view'),
        ],
        [
          '[y (Workspace) [SSH: harness]]SSH: harness',
          `vscode-remote://ssh-remote%2Bharness${target}`,
          'ssh-remote+harness',
          false,
        ],
      );
    } finally {
      await closeIfOpen('c122-wsc');
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-14 (c122-sort-change): a changed sort order keeps standing until the next Refresh or a window start, then follows the new value in both directions', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-sort-change');
    const first = `${HOME}/c122-sc-alpha`;
    const second = `${HOME}/c122-sc-bravo`;
    try {
      await recordVisit('harness', first, 'c122-sc-alpha');
      await recordVisit('harness', second, 'c122-sc-bravo');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c122-sc-`,
      );
      async function orderOf(): Promise<string[]> {
        return (await folderRowsOf(window, 'harness'))
          .map(entry => entry.description)
          .filter(each => each.startsWith(`${HOME}/c122-sc-`));
      }
      const before = await orderOf();
      await userSettings({'remote-explorer.foldersSortOrder': 'alphabetical'});
      // The window-start case: a window built after the change follows it at once, with no Refresh.
      const started = await viewWindowIn('c122-sort-start');
      await foldersSettled(
        started,
        'harness',
        [first, second],
        `${HOME}/c122-sc-`,
      );
      const atStart = (await folderRowsOf(started, 'harness'))
        .map(entry => entry.description)
        .filter(each => each.startsWith(`${HOME}/c122-sc-`));
      // The change has visibly reached the editor, so the standing window's own read now means something:
      // the order it holds until its Refresh is still the old one.
      const unchanged = await orderOf();
      await closeWindow(started);
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [first, second],
        `${HOME}/c122-sc-`,
      );
      const alphabetical = await orderOf();
      await userSettings({
        'remote-explorer.foldersSortOrder': 'most recently used',
      });
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c122-sc-`,
      );
      const back = await orderOf();
      deepStrictEqual(
        [before, unchanged, atStart, alphabetical, back],
        [
          [second, first],
          [second, first],
          [first, second],
          [first, second],
          [second, first],
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-15 (c122-sort-invalid): a mis-cased value, a folder-setting value and the legacy key all keep the most-recently-used order', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-sort-invalid');
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'explorer-folders',
      'c122-sort-invalid',
    );
    const first = `${HOME}/c122-si-alpha`;
    const second = `${HOME}/c122-si-bravo`;
    try {
      mkdirSync(path.join(folder, '.vscode'), {recursive: true});
      writeFileSync(
        path.join(folder, '.vscode', 'settings.json'),
        '{"remote-explorer.foldersSortOrder": "alphabetical"}',
      );
      await recordVisit('harness', first, 'c122-si-alpha');
      await recordVisit('harness', second, 'c122-si-bravo');
      async function orderOf(): Promise<string[]> {
        return (await folderRowsOf(window, 'harness'))
          .map(entry => entry.description)
          .filter(each => each.startsWith(`${HOME}/c122-si-`));
      }
      // The window started on the folder with the folder-setting value: the rows stand in the most-recently-used order.
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c122-si-`,
      );
      const fromFolderSetting = await orderOf();
      await userSettings({
        'remote-explorer.foldersSortOrder': 'Alphabetical',
      });
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c122-si-`,
      );
      const fromMisCased = await orderOf();
      await userSettings({
        'remote-explorer.foldersSortOrder': undefined,
        'remote.SSH.foldersSortOrder': 'alphabetical',
      });
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [second, first],
        `${HOME}/c122-si-`,
      );
      const fromLegacyKey = await orderOf();
      deepStrictEqual(
        [fromFolderSetting, fromMisCased, fromLegacyKey],
        [
          [second, first],
          [second, first],
          [second, first],
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-17 (c122-collapse-refresh): with collapse on, a Refresh keeps the history hosts as they stand and makes the bare hosts collapsed, and back again', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-collapse-refresh');
    const target = `${HOME}/c122-cfr-a`;
    try {
      await recordVisit('harness', target, 'c122-cfr-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-cfr-`);
      const atStart = [
        await hostExpanded(window, 'harness'),
        await hostExpanded(window, 'refused'),
      ];
      await userSettings({'remote-explorer.collapseRecentFolders': true});
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `the collapsed start of refused in window ${window}`,
        async () =>
          (await hostExpanded(window, 'refused')) === false &&
          (await hostExpanded(window, 'harness')) === true,
        30_000,
      );
      const collapseOn = [
        await hostExpanded(window, 'harness'),
        await hostExpanded(window, 'refused'),
      ];
      await toggleRow(window, VIEW, 'harness');
      await userSettings({'remote-explorer.collapseRecentFolders': false});
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `the leaf start of refused and the kept collapse of harness in window ${window}`,
        async () =>
          (await hostExpanded(window, 'refused')) === undefined &&
          (await hostExpanded(window, 'harness')) === false,
        30_000,
      );
      const collapseOff = [
        await hostExpanded(window, 'harness'),
        await hostExpanded(window, 'refused'),
      ];
      deepStrictEqual(
        [atStart, collapseOn, collapseOff],
        [
          [true, undefined],
          [true, false],
          [false, undefined],
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-18 (c122-collapse-restart): a manual expansion keeps standing through a Refresh and is back to the default after a window restart', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    let window = await viewWindowIn('c122-collapse-restart');
    const target = `${HOME}/c122-cpr-a`;
    try {
      await recordVisit('harness', target, 'c122-cpr-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-cpr-`);
      await toggleRow(window, VIEW, 'harness');
      await waitFor(
        `the manual collapse of harness in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === false,
        30_000,
      );
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `harness to keep its manual collapse in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === false,
        30_000,
      );
      const keptByRefresh = await hostExpanded(window, 'harness');
      await closeWindow(window);
      window = await viewWindowIn('c122-collapse-restart');
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `harness to stand expanded again in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === true,
        30_000,
      );
      const afterRestart = await hostExpanded(window, 'harness');
      await userSettings({'remote-explorer.collapseRecentFolders': true});
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `refused to stand collapsed in window ${window}`,
        async () => (await hostExpanded(window, 'refused')) === false,
        30_000,
      );
      await toggleRow(window, VIEW, 'refused');
      await waitFor(
        `the manual expansion of refused in window ${window}`,
        async () => (await hostExpanded(window, 'refused')) === true,
        30_000,
      );
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `refused to keep its manual expansion in window ${window}`,
        async () => (await hostExpanded(window, 'refused')) === true,
        30_000,
      );
      const keptExpanded = await hostExpanded(window, 'refused');
      await closeWindow(window);
      window = await viewWindowIn('c122-collapse-restart');
      await waitFor(
        `refused to stand collapsed again in window ${window}`,
        async () => (await hostExpanded(window, 'refused')) === false,
        30_000,
      );
      const afterSecondRestart = await hostExpanded(window, 'refused');
      // A host with history, expanded by hand under true: its rows show, the expansion keeps standing, and the
      // restart brings the default back as for a host without history.
      await toggleRow(window, VIEW, 'harness');
      await waitFor(
        `the manual expansion of harness in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === true,
        30_000,
      );
      await titleAction(window, VIEW, REFRESH);
      await waitFor(
        `harness to keep its manual expansion in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === true,
        30_000,
      );
      const keptHistory = await hostExpanded(window, 'harness');
      const historyChildren = (await folderRowsOf(window, 'harness')).filter(
        each => each.description.startsWith(`${HOME}/c122-cpr-`),
      ).length;
      // The restart of the with-history case: the default returns for a host with history too.
      await closeWindow(window);
      window = await viewWindowIn('c122-collapse-restart');
      await waitFor(
        `harness to stand collapsed again in window ${window}`,
        async () => (await hostExpanded(window, 'harness')) === false,
        30_000,
      );
      const afterThirdRestart = await hostExpanded(window, 'harness');
      deepStrictEqual(
        [
          keptByRefresh,
          afterRestart,
          keptExpanded,
          afterSecondRestart,
          keptHistory,
          historyChildren,
          afterThirdRestart,
        ],
        [false, true, true, false, true, 1, false],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-22 (c122-core-recent): the view remove leaves File Open Recent unchanged, and the core clear leaves the view rows unchanged', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-core');
    const target = `${HOME}/c122-core-a`;
    const saved = readUserSettings();
    try {
      // The clear stands core's confirmation dialog, so stand the custom dialog the reader can see.
      await userSettings({'window.dialogStyle': 'custom'});
      await recordVisit('harness', target, 'c122-core-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-core-`);
      async function holds(): Promise<boolean> {
        return (await quickPickRows(window)).some(
          each =>
            each.label.includes('c122-core-a') ||
            each.description.includes(target),
        );
      }
      await startInWindow(window, 'workbench.action.openRecent');
      await waitFor(
        `the recent list of window ${window} to hold the visited folder`,
        holds,
        15_000,
      );
      const recentBefore = await holds();
      await pressEscape(window);
      await waitFor(
        `the recent quick pick of window ${window} to close`,
        async () => (await quickPickFacts(window)) === undefined,
        15_000,
      );
      await rowMenuAction(window, VIEW, 'c122-core-a', REMOVE);
      await foldersSettled(window, 'harness', [], `${HOME}/c122-core-`);
      await startInWindow(window, 'workbench.action.openRecent');
      await waitFor(
        `the recent list of window ${window} to keep the removed folder`,
        holds,
        15_000,
      );
      const recentAfterRemove = await holds();
      await pressEscape(window);
      await waitFor(
        `the recent quick pick of window ${window} to close`,
        async () => (await quickPickFacts(window)) === undefined,
        15_000,
      );
      const beforeClear = (await folderRowsOf(window, 'harness')).map(
        each => each.description,
      );
      // The clear stands core's confirmation dialog, and the command finishes only once it is answered [oss]
      // ClearRecentFilesAction: start it without waiting, wait for the dialog to stand and answer it, then wait
      // for the dialog to stand away — the answer's close is the command's finish — before refresh.
      await startInWindow(window, 'workbench.action.clearRecentFiles');
      await waitForDialog(window, 60_000);
      await clickDialogButton(window, 'Clear');
      await waitFor(
        `the clear of window ${window} to finish`,
        async () => (await dialogOf(window)) === undefined,
        60_000,
      );
      await titleAction(window, VIEW, REFRESH);
      const afterClear = (await folderRowsOf(window, 'harness')).map(
        each => each.description,
      );
      deepStrictEqual(
        [recentBefore, recentAfterRemove, beforeClear, afterClear],
        [true, true, beforeClear, beforeClear],
      );
    } finally {
      // A failed assertion before the answer would leave the dialog up, and the close would queue behind it.
      if ((await dialogOf(window)) !== undefined) {
        await pressEscape(window);
      }
      restoreUserSettings(saved);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-23 (c122-remove-reconnect): a removed row stays gone on Refresh and comes back when its window reloads and reconnects', async function () {
    this.timeout(600_000);
    const opened = 'c122-rer-a';
    const target = `${HOME}/c122-rer-a`;
    try {
      await onHost('mkdir', '-p', path.posix.dirname(target));
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${target}`,
      );
      await waitFor(
        `window ${opened} to activate its agent`,
        () => windowEvents(opened).some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo(opened, 'harness');
      await inWindow(opened, 'workbench.view.remote');
      await titleAction(opened, VIEW, REFRESH);
      await foldersSettled(opened, 'harness', [target], `${HOME}/c122-rer-`);
      await rowMenuAction(opened, VIEW, 'c122-rer-a', REMOVE);
      await foldersSettled(opened, 'harness', [], `${HOME}/c122-rer-`);
      await titleAction(opened, VIEW, REFRESH);
      // The [] read below passes on the first read where no row is drawn, so the earlier rows come first:
      // the read then says the removed row did not come back, not that nothing had loaded.
      await waitFor(
        `window ${opened} to show the earlier rows`,
        async () =>
          (await folderRowsOf(opened, 'harness')).some(each =>
            each.description.startsWith(`${HOME}/c122-mru-`),
          ),
        15_000,
      );
      await foldersSettled(opened, 'harness', [], `${HOME}/c122-rer-`);
      const afterRemove =
        (await historyOf(driver)).harness?.filter(entry =>
          entry.path.startsWith(`${HOME}/c122-rer-`),
        ) ?? [];
      // The reload tears the window's agent down before the command can answer, so the harness's own
      // reloadWindow waits for the window's next activation instead of the command's answer.
      await reloadWindow(opened);
      await waitFor(
        `window ${opened} to reconnect after its reload`,
        async () => {
          try {
            return (
              (await windowState(opened)).remoteAuthority ===
              'ssh-remote+harness'
            );
          } catch {
            return false;
          }
        },
        180_000,
      );
      await inWindow(opened, 'workbench.view.remote');
      await titleAction(opened, VIEW, REFRESH);
      await foldersSettled(opened, 'harness', [target], `${HOME}/c122-rer-`);
      const afterReload =
        (await historyOf(driver)).harness?.filter(entry =>
          entry.path.startsWith(`${HOME}/c122-rer-`),
        ) ?? [];
      deepStrictEqual(
        [afterRemove, afterReload],
        [[], [{path: target, kind: 'folder'}]],
      );
    } finally {
      await closeIfOpen(opened);
    }
  });

  it('F-5104 AC-24 (c122-two-windows): a folder opened or removed in one window reaches the other only on its Refresh or restart', async () => {
    const first = await viewWindowIn('c122-tw-1');
    const second = await viewWindowIn('c122-tw-2');
    const target = `${HOME}/c122-tw-a`;
    /**
     * The step-1 measurement of #2556 (daedalus): window `window` Refreshes at least every 5 s for up to 120 s while
     * the measurement reads its own `getSshFoldersHistory` answer and its rendered rows; the seconds at which
     * `history` and `view` first hold it, or -1 when the window never does.
     */
    async function refreshMeasure(
      window: string,
      history: () => Promise<boolean>,
      view: () => Promise<boolean>,
    ): Promise<[number, number]> {
      const mark = Date.now();
      let last = mark;
      let historyAt = -1;
      let viewAt = -1;
      while (
        Date.now() - mark < 120_000 &&
        (historyAt === -1 || viewAt === -1)
      ) {
        const rest = last + 5_000 - Date.now();
        if (rest > 0) {
          await new Promise(resolve => setTimeout(resolve, rest));
        }
        await titleAction(window, VIEW, REFRESH);
        last = Date.now();
        if (historyAt === -1 && (await history())) {
          historyAt = Math.round((Date.now() - mark) / 1000);
        }
        if (viewAt === -1 && (await view())) {
          viewAt = Math.round((Date.now() - mark) / 1000);
        }
      }
      return [historyAt, viewAt];
    }
    const acting = 'c122-tw-a';
    let restarted = '';
    try {
      await recordVisit('harness', target, 'c122-tw-a');
      await titleAction(first, VIEW, REFRESH);
      await foldersSettled(first, 'harness', [target], `${HOME}/c122-tw-`);
      const firstHas = (await folderRowsOf(first, 'harness')).some(
        each => each.description === target,
      );
      // The opening is from one of the two windows: the first window reloads into the folder.
      await rowAction(first, VIEW, 'c122-tw-a', CURRENT);
      await waitFor(
        `window ${acting} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(acting) &&
          (await windowState(acting)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      await inWindow(acting, 'workbench.view.remote');
      await titleAction(acting, VIEW, REFRESH);
      await foldersSettled(acting, 'harness', [target], `${HOME}/c122-tw-`);
      // The other window hears of the opening only at its Refresh or restart: after a wait it still lacks it.
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const secondNotYet = (await folderRowsOf(second, 'harness')).some(
        each => each.description === target,
      );
      // The restart case: the other window itself restarts, closed and reopened on its own folder, and shows
      // the opening at once, with no Refresh.
      await closeWindow(second);
      restarted = await viewWindowIn('c122-tw-2');
      await foldersSettled(restarted, 'harness', [target], `${HOME}/c122-tw-`);
      const openByRestart = (await folderRowsOf(restarted, 'harness')).some(
        each => each.description === target,
      );
      // The removal is from the acting window: the restarted window hears of it only at its Refresh or restart.
      await rowMenuAction(acting, VIEW, 'c122-tw-a', REMOVE);
      await foldersSettled(acting, 'harness', [], `${HOME}/c122-tw-`);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const secondStillThere = (await folderRowsOf(restarted, 'harness')).some(
        each => each.description === target,
      );
      const [removedInHistory, removedInView] = await refreshMeasure(
        restarted,
        async () => {
          const entries = (await historyOf(restarted)).harness ?? [];
          return !entries.some(each => each.path === target);
        },
        async () =>
          !(await folderRowsOf(restarted, 'harness')).some(
            each => each.description === target,
          ),
      );
      console.log(
        `AC-24: after the acting window removed ${target}, the restarted window's own history ` +
          `answer first lacked it at ${String(removedInHistory)} s and its rows first lacked it ` +
          `at ${String(removedInView)} s (its Refresh at least every 5 s for up to 120 s)`,
      );
      deepStrictEqual(
        [
          firstHas,
          secondNotYet,
          openByRestart,
          secondStillThere,
          removedInView !== -1,
        ],
        [true, false, true, true, true],
      );
    } finally {
      await closeIfOpen(second);
      await closeIfOpen(restarted);
      await closeIfOpen(acting);
      await closeIfOpen(first);
    }
  }).timeout(900_000);

  it('F-5104 AC-25 (c122-keys): Enter and Space on a focused folder row run nothing, open no window and change no history', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-keys');
    const target = `${HOME}/c122-keys-a`;
    try {
      await recordVisit('harness', target, 'c122-keys-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-keys-`);
      await clickRowLabel(window, VIEW, 'c122-keys-a');
      const windowsBefore = windowNames();
      const historyBefore = await historyOf(driver);
      const settingsBefore = readUserSettings();
      await pressEnter(window);
      await pressSpace(window);
      deepStrictEqual(
        [
          windowNames(),
          await historyOf(driver),
          readUserSettings(),
          await notifications(window),
          await quickPickFacts(window),
        ],
        [windowsBefore, historyBefore, settingsBefore, [], undefined],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-33 (c122-keybindings): the bound connect and remove keys run nothing from the editor, a host row or a folder row', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-kbd');
    const target = `${HOME}/c122-kbd-a`;
    const unbind = await bindKeys([
      {
        key: 'ctrl+alt+f1',
        command: 'remote-explorer.connectToFolderInCurrentWindow',
      },
      {
        key: 'ctrl+alt+f2',
        command: 'remote-explorer.connectToFolderInNewWindow',
      },
      {key: 'ctrl+alt+f3', command: 'remote-explorer.deleteFolderHistoryItem'},
    ]);
    try {
      await recordVisit('harness', target, 'c122-kbd-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-kbd-`);
      const windowsBefore = windowNames();
      const historyBefore = await historyOf(driver);
      const settingsBefore = readUserSettings();
      const configBefore = readFileSync(variable('HARNESS_SSH_CONFIG'));
      const stateBefore = await windowState(window);
      async function press(
        keyNumber: number,
        focus: (name: string) => Promise<void>,
      ): Promise<void> {
        await focus(window);
        await pressControlAltF(window, keyNumber);
        await new Promise(resolve => setTimeout(resolve, 2_000));
      }
      try {
        for (const keyNumber of [1, 2, 3]) {
          await press(keyNumber, async name => {
            await moveFocusAway(name);
          });
          await press(keyNumber, async name => {
            // The list is virtualized: a read of its rows wheels the list to its top and leaves it there, so the
            // host row is drawn when the click looks for it. The label click that focuses the host row also
            // toggles it (VS Code core tree [oss]): the twistie opens it again, so the key press and the
            // folder-row click after stand on the host as it stood before.
            await viewRows(name, VIEW);
            await clickRowLabel(name, VIEW, 'harness');
            await toggleRow(name, VIEW, 'harness');
          });
          await press(keyNumber, async name => {
            await clickRowLabel(name, VIEW, 'c122-kbd-a');
          });
        }
      } catch (caught) {
        // A row that stood before the keys and is gone at a step says whether a key ran or the view lost it: the
        // window's authority and the rows it still shows stand with the failure.
        const failed = await windowState(window);
        console.log(
          `window ${window} stood ${JSON.stringify([
            failed.remoteAuthority,
            failed.folders,
            windowNames(),
            (await viewRows(window, VIEW)) ?? [],
          ])} when the keys row failed: ${String(caught)}`,
        );
        throw caught;
      }
      const stateAfter = await windowState(window);
      deepStrictEqual(
        [
          windowNames(),
          await historyOf(driver),
          readUserSettings(),
          readFileSync(variable('HARNESS_SSH_CONFIG')),
          [stateAfter.remoteAuthority, stateAfter.folders],
          await notifications(window),
          ((await viewRows(window, VIEW)) ?? []).length > 0,
        ],
        [
          windowsBefore,
          historyBefore,
          settingsBefore,
          configBefore,
          [stateBefore.remoteAuthority, stateBefore.folders],
          [],
          true,
        ],
      );
    } finally {
      unbind();
      await closeWindow(window);
    }
  });

  it('F-5104 AC-35 (c122-settings-editor): the two settings show the exact texts with the all-profiles mark, and the dropdown writes the user file', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-set');
    const saved = readUserSettings();
    try {
      // The @ext: filter takes the extension's id, not the publisher: the settings editor shows the
      // extension's own settings under it.
      await inWindow(
        window,
        'workbench.action.openSettings',
        '@ext:remote-oss.remote-explorer',
      );
      try {
        await waitFor(
          `the two settings of the extension in the editor of window ${window}`,
          async () => (await settingsItems(window)).length === 2,
          30_000,
        );
      } catch (error) {
        console.log(
          `the settings editor of window ${window} stood at ` +
            `${JSON.stringify(await settingsItems(window).catch(() => 'unreadable'))} ` +
            `under the title ${JSON.stringify(await windowTitle(window).catch(() => 'unreadable'))}`,
        );
        throw error;
      }
      const items = await settingsItems(window);
      const sort = items.find(each =>
        each.title.includes('Folders Sort Order'),
      );
      const collapse = items.find(each =>
        each.title.includes('Collapse Recent Folders'),
      );
      // The dropdown closes with Escape, so the user file holds the value it held before the dropdown opened.
      const valueBefore = readUserSettings();
      const options = await enumOptionsOf(
        window,
        'remote-explorer.foldersSortOrder',
      );
      const valueAfter = readUserSettings();
      await chooseSettingOption(window, 'alphabetical');
      await waitFor(
        `the user settings to hold the chosen sort order`,
        () =>
          (readUserSettings() ?? '').includes(
            '"remote-explorer.foldersSortOrder": "alphabetical"',
          ),
        15_000,
      );
      const written = (readUserSettings() ?? '').includes(
        '"remote-explorer.foldersSortOrder": "alphabetical"',
      );
      deepStrictEqual(
        [
          sort?.title,
          sort?.description,
          collapse?.title,
          collapse?.description,
          options,
          valueBefore === valueAfter,
          (sort?.control ?? []).includes('most recently used'),
          (sort?.control ?? []).includes('alphabetical'),
          written,
        ],
        [
          'Remote-explorer: Folders Sort Order(Applies to all profiles)',
          'Specifies the order in which to display folders under Remote targets in the Remote Explorer.',
          'Remote-explorer: Collapse Recent Folders(Applies to all profiles)',
          'Collapse the recent folders under Remote targets in the Remote Explorer.',
          [
            {
              label: 'most recently used',
              description:
                'Display folders in order of the most recently opened at the top',
            },
            {
              label: 'alphabetical',
              description: 'Display folders in alphabetical order',
            },
          ],
          true,
          true,
          true,
          true,
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-36 (c122-no-own-state): a connect and a remove write no state of the extension and show no notice of its own', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-state');
    const target = `${HOME}/c122-state-a`;
    const saved = readUserSettings();
    /** The extension's keys in the workspace state databases whose workspace.json names `folder`, if any. */
    function workspaceKeyNames(folder: string, prefix: string): string[] {
      const storage = path.join(
        variable('HARNESS_USER_DATA'),
        'User',
        'workspaceStorage',
      );
      if (!existsSync(storage)) {
        return [];
      }
      const keys: string[] = [];
      for (const entry of readdirSync(storage)) {
        const workspaceFile = path.join(storage, entry, 'workspace.json');
        if (!existsSync(workspaceFile)) {
          continue;
        }
        const recorded = JSON.parse(readFileSync(workspaceFile, 'utf8')) as {
          folder?: string;
          workspace?: string;
        };
        const source = [recorded.folder ?? '', recorded.workspace ?? ''].join(
          ' ',
        );
        if (!source.includes(folder)) {
          continue;
        }
        const database = path.join(storage, entry, 'state.vscdb');
        if (!existsSync(database)) {
          continue;
        }
        keys.push(
          ...readStateDatabase(database, connection =>
            (
              connection.prepare('SELECT key FROM ItemTable').all() as Array<{
                key: string;
              }>
            )
              .map(each => each.key)
              .filter(key => key.startsWith(prefix)),
          ),
        );
      }
      return keys;
    }
    try {
      await recordVisit('harness', target, 'c122-state-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-state-`);
      await rowAction(window, VIEW, 'c122-state-a', IN_NEW);
      await waitFor(
        `window c122-state-a to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes('c122-state-a') &&
          (await windowState('c122-state-a')).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      await rowMenuAction(window, VIEW, 'c122-state-a', REMOVE);
      await foldersSettled(window, 'harness', [], `${HOME}/c122-state-`);
      deepStrictEqual(
        [
          existsSync(
            path.join(
              variable('HARNESS_USER_DATA'),
              'User',
              'globalStorage',
              'remote-oss.remote-explorer',
            ),
          ),
          stateKeyNames('remote-oss.remote-explorer'),
          workspaceKeyNames(
            path.join(
              variable('HARNESS_RUN_FOLDER'),
              'explorer-folders',
              'c122-state',
            ),
            'remote-oss.remote-explorer',
          ),
          workspaceKeyNames(target, 'remote-oss.remote-explorer'),
          readUserSettings(),
          await notificationsSettled(window),
          await notificationsSettled('c122-state-a'),
        ],
        [false, [], [], [], saved, [], []],
      );
    } finally {
      await closeIfOpen('c122-state-a');
      await closeWindow(window);
    }
  });

  it('F-5104 AC-37 (c122-ws-newwin): a new-window connect on a workspace row opens one window on the workspace and the acting window stays as it was', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-wn-view');
    const folder = `${HOME}/c122-wn`;
    const target = `${folder}/z.code-workspace`;
    const opened = 'c122-wn';
    try {
      await onHost('mkdir', '-p', folder);
      await onHost(
        'bash',
        '-c',
        `printf '%s' '{"folders":[{"path":"${folder}"}]}' > '${target}'`,
      );
      await recordVisit('harness', target, opened);
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], folder);
      const openBefore = windowNames().filter(isOpen);
      const actingBefore = await windowState(window);
      await rowAction(window, VIEW, 'z (Workspace)', IN_NEW);
      await waitFor(
        `window ${opened} to stand on the workspace`,
        async () =>
          (await windowState(opened)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      deepStrictEqual(
        [
          windowNames().filter(
            name => isOpen(name) && !openBefore.includes(name),
          ),
          await windowTitle(opened),
          (await windowState(opened)).workspaceFile,
          [
            (await windowState(window)).remoteAuthority,
            (await windowState(window)).folders,
          ],
          await notifications(window),
        ],
        [
          [opened],
          '[z (Workspace) [SSH: harness]]SSH: harness',
          `vscode-remote://ssh-remote%2Bharness${target}`,
          [actingBefore.remoteAuthority, actingBefore.folders],
          [],
        ],
      );
    } finally {
      await closeIfOpen(opened);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-38 (c122-stale-connect): a connect on a row removed in another window opens the folder and records it again at the front', async function () {
    this.timeout(600_000);
    const first = await viewWindowIn('c122-stc-1');
    const second = await viewWindowIn('c122-stc-2');
    const opened = 'c122-stc-a';
    const target = `${HOME}/c122-stc-a`;
    const acting = 'c122-stc-b';
    try {
      await recordVisit('harness', target, opened);
      await titleAction(first, VIEW, REFRESH);
      await titleAction(second, VIEW, REFRESH);
      await foldersSettled(first, 'harness', [target], `${HOME}/c122-stc-`);
      await foldersSettled(second, 'harness', [target], `${HOME}/c122-stc-`);
      await rowMenuAction(second, VIEW, 'c122-stc-a', REMOVE);
      await foldersSettled(second, 'harness', [], `${HOME}/c122-stc-`);
      const openBefore = windowNames().filter(isOpen);
      await rowAction(first, VIEW, 'c122-stc-a', IN_NEW);
      await waitFor(
        `window ${opened} to stand on ssh-remote+harness`,
        async () =>
          (await windowState(opened)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      await waitFor(
        `the history of harness to re-record ${target} at the front`,
        async () =>
          ((await historyOf(driver)).harness ?? [])[0]?.path === target,
        120_000,
      );
      const recorded = (await historyOf(driver)).harness ?? [];
      const firstCase = [
        windowNames().filter(
          name => isOpen(name) && !openBefore.includes(name),
        ),
        await notifications(first),
        recorded[0]?.path,
        recorded.filter(entry => entry.path.startsWith(`${HOME}/c122-stc-`))
          .length,
      ];
      // The Connect in Current Window case: the stale row connects the acting window into the folder itself.
      const stcB = `${HOME}/c122-stc-b`;
      await recordVisit('harness', stcB, 'c122-stc-b');
      await titleAction(first, VIEW, REFRESH);
      await titleAction(second, VIEW, REFRESH);
      await foldersSettled(
        first,
        'harness',
        [stcB, target],
        `${HOME}/c122-stc-`,
      );
      await foldersSettled(
        second,
        'harness',
        [stcB, target],
        `${HOME}/c122-stc-`,
      );
      await rowMenuAction(second, VIEW, 'c122-stc-b', REMOVE);
      await foldersSettled(second, 'harness', [target], `${HOME}/c122-stc-`);
      const beforeSecond = windowNames().filter(isOpen);
      await rowAction(first, VIEW, 'c122-stc-b', CURRENT);
      await waitFor(
        `window ${acting} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(acting) &&
          (await windowState(acting)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      await waitFor(
        `the history of harness to record ${stcB} at the front`,
        async () => ((await historyOf(driver)).harness ?? [])[0]?.path === stcB,
        120_000,
      );
      deepStrictEqual(
        [
          firstCase,
          [
            windowNames().filter(isOpen).length === beforeSecond.length,
            (await windowState(acting)).remoteAuthority,
            ((await historyOf(driver)).harness ?? [])[0]?.path,
            await notifications(acting),
          ],
        ],
        [
          [[opened], [], target, 1],
          [true, 'ssh-remote+harness', stcB, []],
        ],
      );
    } finally {
      await closeIfOpen(opened);
      await closeIfOpen(acting);
      await closeIfOpen(first);
      await closeIfOpen(second);
    }
  });

  it('F-5104 AC-39 (c122-stale-remove): a remove on a row removed in another window disappears at once and touches only that entry', async function () {
    this.timeout(600_000);
    const first = await viewWindowIn('c122-str-1');
    const second = await viewWindowIn('c122-str-2');
    const older = `${HOME}/c122-str-a`;
    const newer = `${HOME}/c122-str-b`;
    try {
      await recordVisit('harness', older, 'c122-str-a');
      await recordVisit('harness', newer, 'c122-str-b');
      await titleAction(first, VIEW, REFRESH);
      await titleAction(second, VIEW, REFRESH);
      await foldersSettled(
        first,
        'harness',
        [newer, older],
        `${HOME}/c122-str-`,
      );
      await foldersSettled(
        second,
        'harness',
        [newer, older],
        `${HOME}/c122-str-`,
      );
      await rowMenuAction(second, VIEW, 'c122-str-b', REMOVE);
      await foldersSettled(second, 'harness', [older], `${HOME}/c122-str-`);
      await rowMenuAction(first, VIEW, 'c122-str-b', REMOVE);
      await foldersSettled(first, 'harness', [older], `${HOME}/c122-str-`);
      deepStrictEqual(
        [
          (await folderRowsOf(first, 'harness'))
            .filter(each => each.description.startsWith(`${HOME}/c122-str-`))
            .map(each => each.description),
          await notifications(first),
          (await historyOf(driver)).harness
            ?.map(entry => entry.path)
            .filter(each => each.startsWith(`${HOME}/c122-str-`)) ?? [],
        ],
        [[older], [], [older]],
      );
    } finally {
      await closeIfOpen(first);
      await closeIfOpen(second);
    }
  });

  it('F-5104 AC-40 (c122-nomulti): the Shift arrows keep the single selection and the remove that follows acts on one row only', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-nm');
    const older = `${HOME}/c122-nm-a`;
    const newer = `${HOME}/c122-nm-b`;
    try {
      await recordVisit('harness', older, 'c122-nm-a');
      await recordVisit('harness', newer, 'c122-nm-b');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [newer, older],
        `${HOME}/c122-nm-`,
      );
      await clickRowLabel(window, VIEW, 'c122-nm-b');
      const focusedBefore = await selectedRows(window, VIEW);
      await pressShiftArrow(window, 'ArrowDown');
      const afterDown = await selectedRows(window, VIEW);
      await pressShiftArrow(window, 'ArrowUp');
      const afterUp = await selectedRows(window, VIEW);
      await rowMenuAction(window, VIEW, 'c122-nm-b', REMOVE);
      await foldersSettled(window, 'harness', [older], `${HOME}/c122-nm-`);
      deepStrictEqual(
        [
          focusedBefore,
          afterDown,
          afterUp,
          (await historyOf(driver)).harness
            ?.map(entry => entry.path)
            .filter(each => each.startsWith(`${HOME}/c122-nm-`)) ?? [],
        ],
        [['c122-nm-b'], ['c122-nm-b'], ['c122-nm-b'], [older]],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-41 (c122-aria): the accessible name of a folder row is its tooltip with has actions appended', async () => {
    const window = await viewWindowIn('c122-aria');
    const target = `${HOME}/c122-aria-a`;
    try {
      await recordVisit('harness', target, 'c122-aria-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-aria-`);
      const detail = ((await rowDetails(window, VIEW)) ?? []).find(
        each => each.label === 'c122-aria-a',
      );
      deepStrictEqual(detail?.ariaLabel, `'${target}' on harness, has actions`);
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-42 (c122-empty-ssh): an empty SSH window on the host adds no folder row and no history entry', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-es');
    const target = `${HOME}/c122-es-a`;
    let empty = '';
    try {
      await recordVisit('harness', target, 'c122-es-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-es-`);
      const before = windowNames();
      const historyBefore = await historyOf(driver);
      // The new window is folder-less on the host, so its page is titled like the driver's; remembering the driver's
      // page leaves the new window's page the one left among the titles it matches.
      await rememberPage(driver);
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        'vscode-remote://ssh-remote+harness',
      );
      await waitFor(
        `an empty window to connect to harness`,
        async () => {
          const name = windowNames().find(each => !before.includes(each));
          if (name === undefined) {
            return false;
          }
          empty = name;
          try {
            return (
              (await windowState(name)).remoteAuthority === 'ssh-remote+harness'
            );
          } catch {
            return false;
          }
        },
        120_000,
      );
      await inWindow(empty, 'workbench.view.remote');
      await titleAction(empty, VIEW, REFRESH);
      await foldersSettled(empty, 'harness', [target], `${HOME}/c122-es-`);
      deepStrictEqual(
        [
          (await folderRowsOf(empty, 'harness'))
            .map(each => each.description)
            .filter(each => each.startsWith(`${HOME}/c122-es-`)),
          await historyOf(driver),
          windowNames().filter(name => !before.includes(name)),
        ],
        [[target], historyBefore, [empty]],
      );
    } finally {
      await closeIfOpen(empty);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-43 (c122-cfs): the collapse value set only in a folder setting leaves the hosts at their default at the window start', async () => {
    const window = 'c122-cfs';
    const target = `${HOME}/c122-cfs-a`;
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'explorer-folders',
      'c122-cfs',
    );
    try {
      mkdirSync(path.join(folder, '.vscode'), {recursive: true});
      writeFileSync(
        path.join(folder, '.vscode', 'settings.json'),
        '{"remote-explorer.collapseRecentFolders": true}',
      );
      await recordVisit('harness', target, 'c122-cfs-a');
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        pathToFileURL(folder).href,
      );
      await waitFor(
        `window ${window} to activate its agent`,
        () => windowEvents(window).some(each => each.event === 'activated'),
        120_000,
      );
      await inWindow(window, 'workbench.view.remote');
      await waitFor(
        `the hosts of window ${window} to stand at their start`,
        async () => {
          const rows = (await viewRows(window, VIEW)) ?? [];
          return (
            rows.some(
              entry => entry.level === 2 && entry.label === 'harness',
            ) &&
            rows.some(entry => entry.level === 2 && entry.label === 'refused')
          );
        },
        30_000,
      );
      const atStart = [
        await hostExpanded(window, 'harness'),
        await hostExpanded(window, 'refused'),
      ];
      deepStrictEqual(atStart, [true, undefined]);
    } finally {
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-44 (c122-ssh-view): the view in an SSH window lists the same rows as the local one, with the connected look on its host', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-sv');
    const opened = 'c122-sv-a';
    const target = `${HOME}/c122-sv-a`;
    try {
      await onHost('mkdir', '-p', path.posix.dirname(target));
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${target}`,
      );
      await waitFor(
        `window ${opened} to activate its agent`,
        () => windowEvents(opened).some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo(opened, 'harness');
      await titleAction(window, VIEW, REFRESH);
      await inWindow(opened, 'workbench.view.remote');
      await titleAction(opened, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-sv-`);
      await foldersSettled(opened, 'harness', [target], `${HOME}/c122-sv-`);
      async function hostLook(
        name: string,
      ): Promise<[boolean | undefined, string | undefined]> {
        const rows = (await viewRows(name, VIEW)) ?? [];
        const host = rows.find(
          entry => entry.level === 2 && entry.label === 'harness',
        );
        return [host?.expanded, host?.description];
      }
      const localFolders = (await folderRowsOf(window, 'harness')).map(
        each => each.description,
      );
      const sshFolders = (await folderRowsOf(opened, 'harness')).map(
        each => each.description,
      );
      deepStrictEqual(
        [sshFolders, await hostLook(window), await hostLook(opened)],
        [localFolders, [true, ''], [true, 'connected']],
      );
    } finally {
      await closeIfOpen(opened);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-45 (c122-shift-f10): Shift+F10 on a focused folder row opens its context menu with the three entries in order', async () => {
    const window = await viewWindowIn('c122-f10');
    const target = `${HOME}/c122-f10-a`;
    try {
      await recordVisit('harness', target, 'c122-f10-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target], `${HOME}/c122-f10-`);
      const menu = await rowContextMenuByKey(window, VIEW, 'c122-f10-a');
      deepStrictEqual(menu, [CURRENT, IN_NEW, REMOVE]);
    } finally {
      await closeWindow(window);
    }
  });

  it('F-5104 AC-46 (c122-cross-current): a current-window connect on a folder open in another window changes nothing', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-xc');
    const opened = 'c122-xc-b';
    const target = `${HOME}/c122-xc-b`;
    const older = `${HOME}/c122-xc-a`;
    try {
      await onHost('mkdir', '-p', path.posix.dirname(target));
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${target}`,
      );
      await waitFor(
        `window ${opened} to activate its agent`,
        () => windowEvents(opened).some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo(opened, 'harness');
      await recordVisit('harness', older, 'c122-xc-a');
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [older, target],
        `${HOME}/c122-xc-`,
      );
      const before = windowNames();
      const stateBefore = await windowState(window);
      const activatedBefore = windowEvents(window).filter(
        each => each.event === 'activated',
      ).length;
      // The windows open before the click, including the one holding the folder the connect acts on,
      // must all still be open after it.
      const openBefore = windowNames().filter(isOpen);
      await rowAction(window, VIEW, 'c122-xc-b', CURRENT);
      await new Promise(resolve => setTimeout(resolve, 5_000));
      const firstCase = [
        await newWindowsSince(before),
        (await windowState(window)).remoteAuthority,
        (await windowState(window)).folders,
        await notifications(window),
        (await historyOf(driver)).harness
          ?.map(entry => entry.path)
          .filter(each => each.startsWith(`${HOME}/c122-xc-`)) ?? [],
        windowEvents(window).filter(each => each.event === 'activated').length,
        openBefore.filter(name => !isOpen(name)),
      ];
      // The acting window is an SSH window on another folder of the same host.
      await inWindow(
        driver,
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+harness${older}`,
      );
      await waitFor(
        `window ${older} to activate its agent`,
        () =>
          windowEvents('c122-xc-a').some(each => each.event === 'activated'),
        120_000,
      );
      await connectedTo('c122-xc-a', 'harness');
      await inWindow('c122-xc-a', 'workbench.view.remote');
      await titleAction('c122-xc-a', VIEW, REFRESH);
      await foldersSettled(
        'c122-xc-a',
        'harness',
        [older, target],
        `${HOME}/c122-xc-`,
      );
      const beforeSecond = windowNames();
      const stateBeforeSecond = await windowState('c122-xc-a');
      const activatedBeforeSecond = windowEvents('c122-xc-a').filter(
        each => each.event === 'activated',
      ).length;
      const openBeforeSecond = windowNames().filter(isOpen);
      await rowAction('c122-xc-a', VIEW, 'c122-xc-b', CURRENT);
      await new Promise(resolve => setTimeout(resolve, 5_000));
      const secondCase = [
        await newWindowsSince(beforeSecond),
        (await windowState('c122-xc-a')).remoteAuthority,
        (await windowState('c122-xc-a')).folders,
        await notifications('c122-xc-a'),
        (await historyOf(driver)).harness
          ?.map(entry => entry.path)
          .filter(each => each.startsWith(`${HOME}/c122-xc-`)) ?? [],
        windowEvents('c122-xc-a').filter(each => each.event === 'activated')
          .length,
        openBeforeSecond.filter(name => !isOpen(name)),
      ];
      deepStrictEqual(
        [firstCase, secondCase],
        [
          [
            [],
            stateBefore.remoteAuthority,
            stateBefore.folders,
            [],
            [older, target],
            activatedBefore,
            [],
          ],
          [
            [],
            stateBeforeSecond.remoteAuthority,
            stateBeforeSecond.folders,
            [],
            [older, target],
            activatedBeforeSecond,
            [],
          ],
        ],
      );
    } finally {
      await closeIfOpen('c122-xc-a');
      await closeIfOpen(opened);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-49 (c122-truthy): the collapse setting takes its truth from the value the user settings hold at the window start', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const target = `${HOME}/c122-tr-a`;
    try {
      await recordVisit('harness', target, 'c122-tr-a');
      async function startWith(
        value: unknown,
        label: string,
      ): Promise<[boolean | undefined, boolean | undefined]> {
        await userSettings({'remote-explorer.collapseRecentFolders': value});
        const window = await viewWindowIn(label);
        try {
          try {
            await waitFor(
              `the hosts of window ${label} to stand at their start`,
              async () => {
                const rows = (await viewRows(window, VIEW)) ?? [];
                return (
                  rows.some(
                    entry => entry.level === 2 && entry.label === 'harness',
                  ) &&
                  rows.some(
                    entry => entry.level === 2 && entry.label === 'refused',
                  )
                );
              },
              30_000,
            );
          } catch (error) {
            console.log(
              `window ${label} stood at ${JSON.stringify(await viewRows(window, VIEW).catch(() => 'unreadable'))} ` +
                `while the setting held ${JSON.stringify(value)}`,
            );
            throw error;
          }
          return [
            await hostExpanded(window, 'harness'),
            await hostExpanded(window, 'refused'),
          ];
        } finally {
          await closeWindow(window);
        }
      }
      deepStrictEqual(
        [
          await startWith('true', 'c122-tr-t1'),
          await startWith(1, 'c122-tr-n1'),
          await startWith('false', 'c122-tr-f1'),
          await startWith(0, 'c122-tr-z0'),
          await startWith('', 'c122-tr-e0'),
        ],
        [
          [false, false],
          [false, false],
          [false, false],
          [true, undefined],
          [true, undefined],
        ],
      );
    } finally {
      restoreUserSettings(saved);
    }
  });

  it('F-5104 AC-28 (c122-missing): a new-window connect on a path that does not exist on the host shows nothing of its own, and the row is the first only after the Refresh', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-miss');
    const older = `${HOME}/c122-miss-a`;
    const missing = `${HOME}/c122-miss-b`;
    const opened = 'c122-miss-b';
    try {
      await onHost('mkdir', '-p', older);
      await onHost('bash', '-c', `rm -f '${missing}'`);
      await seedHistory(window, [
        {
          hostKey: 'harness',
          entries: [
            {path: older, kind: 'folder'},
            {path: missing, kind: 'folder'},
          ],
        },
      ]);
      await userSettings({'window.dialogStyle': 'custom'});
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [older, missing],
        `${HOME}/c122-`,
      );
      const before = windowNames();
      await rowAction(window, VIEW, 'c122-miss-b', IN_NEW);
      await waitFor(
        `window ${opened} to activate its agent`,
        () => windowEvents(opened).some(each => each.event === 'activated'),
        120_000,
      );
      const dialog = await waitForDialog(opened, 60_000);
      await clickDialogButton(opened, 'Cancel');
      await waitFor(
        `window ${opened} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(opened) &&
          (await windowState(opened)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      const rowsBefore = (await folderRowsOf(window, 'harness')).map(
        each => each.description,
      );
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [missing, older],
        `${HOME}/c122-`,
      );
      deepStrictEqual(
        [
          windowNames().filter(name => !before.includes(name)),
          dialog.message,
          dialog.buttons,
          await notifications(window),
          rowsBefore,
        ],
        [
          [opened],
          'Workspace does not exist',
          ['Cancel', 'Open Workspace...'],
          [],
          [older, missing],
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(opened);
      await closeWindow(window);
    }
  });

  it('F-5104 AC-29 (c122-unreach): a current-window connect on a row under an unreachable host fails the window, keeps the history order, and a reachable row from it recovers', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    const window = await viewWindowIn('c122-un');
    const first = `${HOME}/c122-un-a`;
    const second = `${HOME}/c122-un-b`;
    const reachable = `${HOME}/c122-un-c`;
    const failed = 'c122-un-b';
    const recoveredName = 'c122-un-c';
    try {
      await onHost('mkdir', '-p', reachable);
      await seedHistory(window, [
        {
          hostKey: 'nowhere',
          entries: [
            {path: first, kind: 'folder'},
            {path: second, kind: 'folder'},
          ],
        },
        {hostKey: 'harness', entries: [{path: reachable, kind: 'folder'}]},
      ]);
      // The relaunch stood the launch's own window on a new page, and the recovered one comes back folder-less beside
      // it; remembering the launch's own page now leaves the recovered window's page the one left among the '[]' pages.
      await rememberPage(driver);
      await userSettings({'window.dialogStyle': 'custom'});
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'nowhere', [first, second], `${HOME}/c122-`);
      await foldersSettled(window, 'harness', [reachable], `${HOME}/c122-`);
      appendScript([
        {
          surface: 'failureDialog',
          match: 'Could not establish connection',
          answer: {button: 'Close Remote'},
          window: failed,
        },
      ]);
      await rowAction(window, VIEW, 'c122-un-b', CURRENT);
      await waitFor(
        `window ${failed} to stand`,
        () => windowNames().includes(failed),
        120_000,
      );
      await waitFor(
        `the failure dialog of window ${failed}`,
        () => recordLines('failureDialog', failed).length > 0,
        120_000,
      );
      const dialog = recordLines('failureDialog', failed).at(-1);
      async function comesLocal(): Promise<string> {
        for (const name of windowNames()) {
          if (name === 'local' || !isOpen(name)) {
            continue;
          }
          const state = await windowState(name).catch(() => undefined);
          if (state?.remoteAuthority === null) {
            return name;
          }
        }
        return '';
      }
      await waitFor(
        `the window ${failed} to come back local`,
        async () => (await comesLocal()) !== '',
        120_000,
      );
      const recovered = await comesLocal();
      await inWindow(recovered, 'workbench.view.remote');
      await titleAction(recovered, VIEW, REFRESH);
      await foldersSettled(recovered, 'harness', [reachable], `${HOME}/c122-`);
      await rowAction(recovered, VIEW, 'c122-un-c', CURRENT);
      await waitFor(
        `window ${recoveredName} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(recoveredName) &&
          (await windowState(recoveredName)).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      // The setup progress toast outlives the window's authority switch, and the final ask asks for the steady state:
      // wait for it to clear, so a progress that sticks fails this wait with its own message, not the final ask.
      await waitFor(
        `window ${recoveredName} to show no notifications`,
        async () => (await notifications(recoveredName)).length === 0,
        120_000,
      );
      deepStrictEqual(
        [
          dialog?.question.includes('nowhere'),
          dialog?.buttons,
          await notifications(recoveredName),
          (await historyOf(recoveredName)).nowhere?.map(entry => entry.path) ??
            [],
          (await windowState(recoveredName)).remoteAuthority,
        ],
        [
          true,
          recordedButtons(['Close Remote', 'Retry', 'More Actions...']),
          [],
          [first, second],
          'ssh-remote+harness',
        ],
      );
    } finally {
      restoreUserSettings(saved);
      await closeIfOpen(recoveredName);
      await closeIfOpen(failed);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-47 (c122-case): only the lower-case suffix counts as a workspace file, and a new-window connect on a mis-cased one opens one new SSH window to the same host with no notification, and what the window shows is decided by core', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-case');
    const lower = `${HOME}/c122-case/x.code-workspace`;
    const upper = `${HOME}/c122-case/UP.CODE-WORKSPACE`;
    const mixed = `${HOME}/c122-case/Mixed.Code-Workspace`;
    let upperWindow = '';
    let mixedWindow = '';
    try {
      await onHost(
        'bash',
        '-c',
        [
          `mkdir -p '${HOME}/c122-case'`,
          `printf '' > '${upper}'`,
          `printf '' > '${mixed}'`,
          `rm -f '${lower}'`,
        ].join(' && '),
      );
      await seedHistory(window, [
        {
          hostKey: 'harness',
          entries: [
            {path: lower, kind: 'workspace'},
            {path: upper, kind: 'folder'},
            {path: mixed, kind: 'folder'},
          ],
        },
      ]);
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(
        window,
        'harness',
        [lower, upper, mixed],
        `${HOME}/c122-`,
      );
      const labels = (await folderRowsOf(window, 'harness')).map(
        each => each.label,
      );
      const stateBefore = await windowState(window);
      const before = windowNames();
      await rowAction(window, VIEW, 'UP.CODE-WORKSPACE', IN_NEW);
      await waitFor(
        `the new window of ${window}`,
        () => windowNames().some(name => !before.includes(name)),
        120_000,
      );
      upperWindow = windowNames().find(name => !before.includes(name)) ?? '';
      await waitFor(
        `window ${upperWindow} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(upperWindow) &&
          (await windowState(upperWindow)).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      // The connect on the third entry: the mixed-cased workspace file opens its own window the same way.
      await rowAction(window, VIEW, 'Mixed.Code-Workspace', IN_NEW);
      await waitFor(
        `the two new windows of ${window}`,
        () => windowNames().filter(name => !before.includes(name)).length === 2,
        120_000,
      );
      mixedWindow =
        windowNames().find(
          name => !before.includes(name) && name !== upperWindow,
        ) ?? '';
      await waitFor(
        `window ${mixedWindow} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(mixedWindow) &&
          (await windowState(mixedWindow)).remoteAuthority ===
            'ssh-remote+harness',
        120_000,
      );
      deepStrictEqual(
        [
          labels,
          windowNames()
            .filter(name => !before.includes(name))
            .sort(),
          (await windowState(upperWindow)).workspaceFile === null,
          (await windowState(mixedWindow)).workspaceFile === null,
          [
            (await windowState(window)).remoteAuthority,
            (await windowState(window)).workspaceFile,
            (await windowState(window)).folders,
          ],
          await notifications(window),
        ],
        [
          ['x (Workspace)', 'UP.CODE-WORKSPACE', 'Mixed.Code-Workspace'],
          ['Mixed.Code-Workspace', 'UP.CODE-WORKSPACE'],
          true,
          true,
          [
            stateBefore.remoteAuthority,
            stateBefore.workspaceFile,
            stateBefore.folders,
          ],
          [],
        ],
      );
    } finally {
      await closeIfOpen(upperWindow);
      await closeIfOpen(mixedWindow);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-30 (c122-memfs): the current-window connect of an untitled workspace window stands the save dialog first, Cancel keeps the window, and the discard button opens the remote folder in the same window', async function () {
    this.timeout(600_000);
    const saved = readUserSettings();
    // The virtual workspace window of the criterion (set C5): the agent's memfs window, made untitled below.
    const window = await openMemoryWindow();
    const target = `${HOME}/c122-memfs-a`;
    const opened = 'c122-memfs-a';
    try {
      await onHost('mkdir', '-p', target);
      await seedHistory(window, [
        {hostKey: 'harness', entries: [{path: target, kind: 'folder'}]},
      ]);
      // Core's dialog is drawn in the window, where the reader sees it.
      await userSettings({'window.dialogStyle': 'custom'});
      // A folder of the in-memory file system makes the window an untitled workspace; it must exist to be added.
      await writeMemoryFile(window, '/c122-memfs-w/seed', 'x');
      await inWindow(window, 'acceptance.agent.updateWorkspaceFolders', 1, 0, [
        'memfs:/c122-memfs-w',
      ]);
      await waitFor(
        `window ${window} to become an untitled workspace`,
        async () =>
          (
            await windowState(window).catch(() => undefined)
          )?.workspaceFile?.startsWith('untitled:') === true,
        60_000,
      );
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target]);
      const initial = await windowState(window);
      const before = windowNames().filter(isOpen);
      await rowAction(window, VIEW, 'c122-memfs-a', CURRENT);
      const dialog = await waitForDialog(window, 60_000);
      // The dialog stands first: the window keeps its workspace while it is up.
      const standing = await windowState(window);
      await clickDialogButton(window, 'Cancel');
      await waitFor(
        `the dialog of window ${window} to close`,
        async () => (await dialogOf(window)) === undefined,
        60_000,
      );
      const kept = await windowState(window);
      await rowAction(window, VIEW, 'c122-memfs-a', CURRENT);
      const second = await waitForDialog(window, 60_000);
      await clickDialogButton(window, "Don't Save");
      await waitFor(
        `window ${opened} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(opened) &&
          (await windowState(opened)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      const state = await windowState(opened);
      deepStrictEqual(
        [
          dialog.message,
          dialog.details,
          dialog.buttons,
          standing.workspaceFile === initial.workspaceFile &&
            kept.workspaceFile === initial.workspaceFile &&
            kept.remoteAuthority === null &&
            JSON.stringify(kept.folders) === JSON.stringify(initial.folders),
          second.message,
          state.workspaceFile,
          state.folders,
          before.includes(window),
          isOpen(window),
          windowNames().filter(name => isOpen(name) && !before.includes(name)),
        ],
        [
          'Do you want to save your workspace configuration as a file?',
          'Save your workspace if you plan to open it again.',
          ["Don't Save", 'Cancel', 'Save'],
          true,
          'Do you want to save your workspace configuration as a file?',
          null,
          [`vscode-remote://ssh-remote%2Bharness${target}`],
          true,
          false,
          [opened],
        ],
      );
    } finally {
      for (const name of [opened, window]) {
        if (
          isOpen(name) &&
          (await dialogOf(name).catch(() => undefined)) !== undefined
        ) {
          await pressEscape(name).catch(() => undefined);
        }
      }
      restoreUserSettings(saved);
      await closeIfOpen(opened);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-53 (c122-dotws): the row of a .code-workspace base name shows the path unchanged with no workspace suffix, and the current-window connect hands it to core as a folder', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-dotws');
    const target = `${HOME}/c122-dotws/.code-workspace`;
    const opened = '.code-workspace';
    try {
      await onHost('mkdir', '-p', target);
      await seedHistory(window, [
        {hostKey: 'harness', entries: [{path: target, kind: 'folder'}]},
      ]);
      await titleAction(window, VIEW, REFRESH);
      await foldersSettled(window, 'harness', [target]);
      // The row shows: the label is the whole base name, and the description and the tooltip use the path unchanged.
      const detail = ((await rowDetails(window, VIEW)) ?? []).find(
        each => each.label === '.code-workspace',
      );
      const tooltip = await rowTooltip(window, VIEW, '.code-workspace');
      await rowAction(window, VIEW, '.code-workspace', CURRENT);
      await waitFor(
        `window ${opened} to stand on ssh-remote+harness`,
        async () =>
          windowNames().includes(opened) &&
          (await windowState(opened)).remoteAuthority === 'ssh-remote+harness',
        120_000,
      );
      const state = await windowState(opened);
      deepStrictEqual(
        [
          detail?.description,
          tooltip,
          state.workspaceFile,
          state.folders,
          await windowTitle(opened),
        ],
        [
          target,
          `'${target}' on harness`,
          null,
          [`vscode-remote://ssh-remote%2Bharness${target}`],
          '[.code-workspace [SSH: harness]]SSH: harness',
        ],
      );
    } finally {
      await closeIfOpen(opened);
      await closeIfOpen(window);
    }
  });

  it('F-5104 AC-31 (c122-kinds-part): an empty local window and an empty SSH window show the same folder rows and the same actions as a local folder window', async function () {
    this.timeout(600_000);
    const window = await viewWindowIn('c122-kinds');
    const older = `${HOME}/c122-kinds-a`;
    const newer = `${HOME}/c122-kinds-b`;
    let emptyLocal = '';
    let emptySsh = '';
    const scope = `${HOME}/c122-kinds-`;
    /** The folder rows of the host and the actions and menu of one of its folder rows in window `name`. */
    async function rowsAndActions(
      name: string,
    ): Promise<[string[], string[], string[]]> {
      await showRemoteView(name);
      await titleAction(name, VIEW, REFRESH);
      await foldersSettled(name, 'harness', [newer, older], scope);
      const rows = (await folderRowsOf(name, 'harness'))
        .map(entry => entry.description)
        .filter(description => description.startsWith(scope));
      await hoverRow(name, VIEW, 'c122-kinds-b');
      const actions = await shownRowActionTitles(name, VIEW, 'c122-kinds-b');
      const menu = await rowContextMenu(name, VIEW, 'c122-kinds-b');
      return [rows, actions, menu];
    }
    /**
     * Opens a window on `address` from the driver and returns its name, waiting for its agent among the open empty
     * windows: a relaunch frees the names the stopped editor's windows claimed, so the new window can take a name
     * whose events file already stands, and a wait on names that never stood would never see it.
     */
    function openEmptyFrom(address: string): Promise<string> {
      return nextEmptyWindow(() =>
        inWindow(driver, 'acceptance.agent.openWindow', address),
      );
    }
    try {
      await recordVisit('harness', older, 'c122-kinds-a');
      await recordVisit('harness', newer, 'c122-kinds-b');
      const stood = await rowsAndActions(window);
      // Each new window is folder-less, so its page is titled like the driver's whenever the driver is folder-less
      // too; remembering the driver's page leaves each new window's page the one left among the titles it matches.
      await rememberPage(driver);
      emptyLocal = await openEmptyFrom('vscode-remote://');
      const local = await rowsAndActions(emptyLocal);
      emptySsh = await openEmptyFrom('vscode-remote://ssh-remote+harness');
      await waitFor(
        `window ${emptySsh} to resolve harness`,
        async () => {
          try {
            return (
              (await windowState(emptySsh)).remoteAuthority ===
              'ssh-remote+harness'
            );
          } catch {
            return false;
          }
        },
        120_000,
      );
      const sshRows = await rowsAndActions(emptySsh);
      // The folder rows are the two recorded folders, most recent first, in every window; the actions of a folder row
      // and its menu are the same in every window as in the local folder window.
      deepStrictEqual(
        {
          localRows: local[0],
          sshRows: sshRows[0],
          localActions: local[1],
          localMenu: local[2],
          sshActions: sshRows[1],
          sshMenu: sshRows[2],
        },
        {
          localRows: [newer, older],
          sshRows: [newer, older],
          localActions: stood[1],
          localMenu: stood[2],
          sshActions: stood[1],
          sshMenu: stood[2],
        },
      );
    } finally {
      await closeIfOpen(emptyLocal);
      await closeIfOpen(emptySsh);
      await closeWindow(window);
    }
  });
});
