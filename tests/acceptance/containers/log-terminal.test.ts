/**
 * @fileoverview The Dev Containers log terminal of a local window (card #2093, F-0104): "Show Container Log" opens the
 * terminal "Dev Containers" focused, showing the activation's log from its first line; running it again makes no
 * second terminal; with the editor as the terminals' location it is an editor tab.
 */

import {deepStrictEqual} from 'node:assert';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  inWindow,
  isTrusted,
  readUserSettings,
  reopenInContainer,
  restoreUserSettings,
  terminalNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  activeEditorTab,
  allQuickPickRows,
  clickStatusItem,
  clickToastLink,
  answerDialog,
  editorTabNames,
  notifications,
  panelTerminalsOf,
  paletteRows,
  pressEscape,
  quickPickFacts,
  quickPickRows,
  statusItem,
  statusBarText,
  statusItemIcons,
  terminalFocused,
  terminalTabsOf,
  toastDetails,
  waitForDialogReading,
  waitForQuickPick,
  windowTitle,
  terminalText,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

/** The label of the editor tab of the terminal. */
const EDITOR_TAB = 'Dev Containers';

/** The command of "Dev Containers: Show Container Log". */
const REVEAL = 'remote-containers.revealLogTerminal';

/** How the reopen notification of a folder with a configuration starts: the window shows it by itself, and the command is not what shows it. */
const REOPEN_OFFER = 'Folder contains a Dev Container configuration file.';

/** What the log terminal's first line says of the extension, whatever the version. */
const BANNER = /Dev Containers \S+ in /u;

/** The notification of a start in progress, S087, whose whole text is its link. */
const PROGRESS = 'Connecting to Dev Container (show log)';

/** The highest `c2093-held-<n>` line `text` holds, 0 when it holds none. */
function heldCountIn(text: string): number {
  return Math.max(
    0,
    ...[...text.matchAll(/c2093-held-(\d+)/gu)].map(each => Number(each[1])),
  );
}

describe('the Dev Containers log terminal (card #2093, F-0104)', function () {
  this.timeout(600_000);

  it('F-0104 AC-1, AC-3 (c186-reveal): Show Container Log in a trusted local window opens the terminal Dev Containers focused with the activation’s log from its first line and no notification, and running it again makes no second terminal', async () => {
    const window = await openFolderWindow(devContainerFolder('c186-reveal'));
    try {
      const trusted = await isTrusted(window);
      await inWindow(window, REVEAL);
      await waitFor(
        'the Dev Containers terminal focused',
        async () => await terminalFocused(window),
        30_000,
      ).catch(async (caught: unknown) => {
        throw new Error(
          `${String(caught)}; trusted ${String(trusted)}, terminals ${JSON.stringify(await terminalNames(window))}, the log's last lines ${JSON.stringify(containersLog().slice(-12))}`,
          {cause: caught},
        );
      });
      await waitFor(
        'the activation’s banner in the terminal',
        async () => BANNER.test(await terminalText(window)),
        60_000,
      );
      const first = {
        names: await terminalNames(window),
        focused: await terminalFocused(window),
        banner: BANNER.test(await terminalText(window)),
        notices: (await notifications(window)).filter(
          text => !text.startsWith(REOPEN_OFFER),
        ),
      };
      await inWindow(window, REVEAL);
      const second = {
        names: await terminalNames(window),
        focused: await terminalFocused(window),
      };
      deepStrictEqual(
        {trusted, first, second},
        {
          trusted: true,
          first: {
            names: ['Dev Containers'],
            focused: true,
            banner: true,
            notices: [],
          },
          second: {names: ['Dev Containers'], focused: true},
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0104 AC-27 (c186-editor): with terminal.integrated.defaultLocation at editor the terminal Dev Containers opens as a focused editor tab and the panel has none, a second run leaves one, a closed one is made again, and moved into the panel it shows the log from its first line', async () => {
    const before = readUserSettings();
    const window = await openFolderWindow(devContainerFolder('c186-editor'));
    try {
      await setUserSetting('terminal.integrated.defaultLocation', 'editor');
      // The harness title names the folder only; the active editor's name follows it, so the row reads the tab's name there.
      await setUserSetting(
        'window.title',
        '[${rootName}] ${activeEditorShort}',
      );
      await inWindow(window, REVEAL);
      await waitFor(
        'the Dev Containers editor tab',
        async () => (await editorTabNames(window)).flat().includes(EDITOR_TAB),
        30_000,
      );
      const opened = {
        tabs: (await editorTabNames(window))
          .flat()
          .filter(each => each === EDITOR_TAB),
        panel: await terminalTabsOf(window),
        active: await activeEditorTab(window),
        title: withoutAdministratorMark(await windowTitle(window)),
      };
      await inWindow(window, REVEAL);
      const again = {
        tabs: (await editorTabNames(window))
          .flat()
          .filter(each => each === EDITOR_TAB).length,
        active: await activeEditorTab(window),
      };
      await inWindow(window, 'workbench.action.closeActiveEditor');
      await waitFor(
        'the tab to close',
        async () => !(await editorTabNames(window)).flat().includes(EDITOR_TAB),
        30_000,
      );
      await inWindow(window, REVEAL);
      await waitFor(
        'the new editor tab',
        async () => (await editorTabNames(window)).flat().includes(EDITOR_TAB),
        30_000,
      );
      await inWindow(window, 'workbench.action.terminal.moveToTerminalPanel');
      await waitFor(
        'the log from its first line in the panel',
        async () => BANNER.test(await terminalText(window)),
        30_000,
      );
      deepStrictEqual(
        {
          opened,
          again,
          names: await terminalNames(window),
          banner: BANNER.test(await terminalText(window)),
        },
        {
          opened: {
            tabs: [EDITOR_TAB],
            panel: [],
            active: EDITOR_TAB,
            title: `[c186-editor] ${EDITOR_TAB}`,
          },
          again: {tabs: 1, active: EDITOR_TAB},
          names: ['Dev Containers'],
          banner: true,
        },
      );
    } finally {
      restoreUserSettings(before);
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-0401 AC-12 (c2093-build-fails): a Dockerfile that fails to build shows the setup error dialog with Retry as the primary button, the pick of four actions with Reload Window focused, the disconnected title and indicator with the alert icon, the Dev Containers terminal with the build’s log, not shown while the build runs, and no Reopen in Container in the palette', async () => {
    const folder = devContainerFolder('c2093-build-fails', {
      name: 'Build Fails',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN sleep 20 && false\n`,
    );
    const name = await openFolderWindow(folder);
    try {
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await waitFor(
        'the connect’s progress notification',
        async () =>
          (await toastDetails(name)).some(toast => toast.message === PROGRESS),
        300_000,
      );
      const duringBuild = (await panelTerminalsOf(name)).filter(
        each => each === 'Dev Containers',
      );
      const dialog = await waitForDialogReading(name, 300_000);
      const seen = {
        message: dialog.message,
        details: dialog.details,
        buttons: dialog.buttons,
        primary: dialog.primary,
        kind: dialog.kind,
        notified: (await toastDetails(name)).some(
          toast => toast.message === PROGRESS,
        ),
      };
      const terminals = await panelTerminalsOf(name);
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      const pick = {
        placeholder: (await quickPickFacts(name))?.placeholder,
        rows: (await quickPickRows(name)).map(entry => [
          entry.label,
          entry.focused,
        ]),
        title: withoutAdministratorMark(await windowTitle(name)),
        indicator: (await statusItem(name, 'status.host')).text,
        icons: await statusItemIcons(name, 'status.host'),
      };
      await pressEscape(name);
      const log = await terminalText(name);
      const palette = await paletteRows(name, 'Reopen in Container');
      await clickStatusItem(name, 'status.host');
      await waitFor(
        'the remote indicator’s menu',
        async () => (await quickPickFacts(name)) !== undefined,
        15_000,
      );
      const menu = (await allQuickPickRows(name)).map(entry => entry.label);
      await pressEscape(name);
      deepStrictEqual(
        {
          seen,
          pick,
          terminals,
          duringBuild,
          logged: log.includes('devContainersSpecCLI.js'),
          palette,
          menu: [
            menu.length > 0,
            menu.filter(label => label.includes('Reopen in Container')),
          ],
        },
        {
          seen: {
            message: '',
            details: 'An error occurred setting up the container.',
            buttons: recoveryButtons(),
            primary: 'Retry',
            kind: 'error',
            notified: false,
          },
          pick: {
            placeholder: 'Pick an action to help resolve the problem.',
            rows: [
              ['Reload Window', true],
              ['Edit devcontainer.json Locally', false],
              ['Open Recent...', false],
              ['Open Documentation', false],
            ],
            title: '[c2093-build-fails [Dev Container]]',
            indicator: 'Disconnected from Dev Container',
            icons: ['alert'],
          },
          terminals: ['Dev Containers'],
          duringBuild: [],
          logged: true,
          palette: [
            'Dev Containers: Reopen Folder Locally',
            "Dev Containers: Reset Don't Show Reopen Notification",
            'View: Reopen Closed Editor',
          ],
          menu: [true, []],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0104 AC-2, F-0408 AC-17 (c2093-show-log-live): the one link of the progress notification, for the whole start whether it is building or connecting, opens the terminal Dev Containers focused in the panel with the start’s live output while the indicator reads Opening Remote... and the notification stays, and a second click reuses the terminal', async () => {
    const folder = devContainerFolder('c2093-held', {
      name: 'Held',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo c2093-held-$i; sleep 1; done\n`,
    );
    const window = await openFolderWindow(folder);
    let reopening: Promise<unknown> = Promise.resolve();
    try {
      reopening = reopenInContainer(window);
      reopening.catch(() => undefined);
      await waitFor(
        'the progress notification and Opening Remote...',
        async () =>
          (await toastDetails(window)).some(
            toast => toast.message === PROGRESS,
          ) &&
          (await statusBarText(window, 'status.host')) === 'Opening Remote...',
        120_000,
      );
      await clickToastLink(window, 'Connecting to Dev Container', PROGRESS);
      await waitFor(
        'the Dev Containers terminal focused',
        async () => await terminalFocused(window),
        30_000,
      );
      await waitFor(
        'a held line in the terminal',
        async () => heldCountIn(await terminalText(window)) > 0,
        120_000,
      );
      const earlier = heldCountIn(await terminalText(window));
      await new Promise(resolve => setTimeout(resolve, 3000));
      const later = heldCountIn(await terminalText(window));
      const first = {
        terminals: await panelTerminalsOf(window),
        focused: await terminalFocused(window),
        editorTabs: (await editorTabNames(window)).flat(),
        indicator: await statusBarText(window, 'status.host'),
        progress: (await toastDetails(window)).some(
          toast => toast.message === PROGRESS,
        ),
        live: [earlier > 0, later > earlier],
      };
      await clickToastLink(window, 'Connecting to Dev Container', PROGRESS);
      const second = {
        terminals: await panelTerminalsOf(window),
        focused: await terminalFocused(window),
      };
      deepStrictEqual(
        {first, second},
        {
          first: {
            terminals: ['Dev Containers'],
            focused: true,
            editorTabs: [],
            indicator: 'Opening Remote...',
            progress: true,
            live: [true, true],
          },
          second: {terminals: ['Dev Containers'], focused: true},
        },
      );
    } finally {
      await reopening.then(
        () => undefined,
        () => undefined,
      );
      await closeWindow(window);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
