/**
 * @fileoverview The configurations outside a repository in an untrusted folder (card containers-161, F-0302 AC-17,
 * BR-6): nothing is looked up, the `git` read included, until the folder is trusted.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile, execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {harnessFolderOf} from '../windows/editor-folder.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  inWindow,
  reloadWindow,
  runLabelArguments,
  variable,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  dialogText,
  notificationCentre,
  pressEscape,
  primaryButtonOf,
  quickPickRows,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  chooseWorkspace,
  CONFIGURATION,
  containersAt,
  emptyStore,
  removeContainersAt,
  startCommand,
  storeRoot,
  USER_DATA_ROW,
  WORKSPACE_ROW,
  written,
  writeToStore,
} from '../windows/authoring-support.ts';

const execFileAsync = promisify(execFile);

const SETTING = 'dev.containers.repositoryConfigurationPaths';
const REOPEN = 'remote-containers.reopenInContainer';
const EXTERNAL_NOTICE_START =
  'There is a Dev Container configuration available for this repository.';
const MAIN = '.devcontainer/devcontainer.json';
const STORED_NOTICE_START = 'There is a Dev Container configuration';
/** The notification a stored configuration gets at the folder's opening, which PRE-1 of the spec shows for an untrusted folder too. */
const STORED_NOTICE =
  'There is a Dev Container configuration available for this repository. Reopen folder to develop in a container (learn more).';
const COPY_ROW = 'Copy existing configuration to workspace';

/** The first row of the template list, which a window with nothing stored gets directly after its location pick. */
const TEMPLATES_FIRST_ROW = 'Learn More';

/** The first row of the chooser the Add command shows when a configuration is stored: the template, then the copy. */
const CHOOSER_FIRST_ROW =
  'From a predefined container configuration template...';
const DELETE_QUESTION = 'Delete the configuration from the user data folder?';

/** Writes a configuration named `name` at `relative` below `folder`. */
function configurationAt(folder: string, relative: string, name: string): void {
  const file = path.join(folder, relative);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(
    file,
    JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
    }),
  );
}

describe('configurations outside the repository in an untrusted folder (card containers-161, F-0302)', function () {
  this.timeout(900_000);

  afterEach(async () => {
    await setUserSetting(SETTING, undefined);
  });

  it('F-0302 AC-17 (c161-trust-mirrored): in an untrusted folder the reopen notification of a mirrored file does not show and nothing is looked up or logged, and Add Dev Container Configuration Files offers its location pick and a stage pick without the copy row, with no dialog and no lookup; after the trust dialog’s Cancel still nothing, and after trust the pick lists the mirrored files', async () => {
    const name = 'c161-trust';
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    execFileSync('git', ['init', '-q', folder]);
    execFileSync('git', [
      '-C',
      folder,
      'remote',
      'add',
      'origin',
      `https://github.com/o/${name}.git`,
    ]);
    const first = path.join(variable('HARNESS_RUN_FOLDER'), `${name}-one`);
    const second = path.join(variable('HARNESS_RUN_FOLDER'), `${name}-two`);
    for (const [root, title] of [
      [first, 'One'],
      [second, 'Two'],
    ] as const) {
      rmSync(root, {recursive: true, force: true});
      configurationAt(root, path.join('github.com', 'o', name, MAIN), title);
    }
    await setUserSetting(SETTING, [first, second]);
    const mark = containersLog().length;
    const window = await openFolderWindow(folder);
    try {
      await new Promise(resolve => setTimeout(resolve, 12_000));
      function lookups(): string[] {
        return containersLog()
          .slice(mark)
          .filter(line => line.includes('looking for a configuration in'));
      }
      const beforeCommand = [
        (await notificationCentre(window)).filter(text =>
          text.startsWith(EXTERNAL_NOTICE_START),
        ),
        lookups(),
      ];
      await startCommand(window);
      await waitForQuickPick(window, 60_000);
      const locations = (await quickPickRows(window)).map(entry => entry.label);
      await chooseWorkspace(window);
      const stage = (await quickPickRows(window)).map(entry => entry.label);
      await pressEscape(window);
      await new Promise(resolve => setTimeout(resolve, 2000));
      const addRun = [
        locations,
        stage.slice(0, 1),
        stage.includes(COPY_ROW),
        await dialogOf(window),
        lookups(),
      ];
      inWindow(window, REOPEN).catch(() => undefined);
      await waitForDialog(window, 60_000);
      await answerDialog(window, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      const afterCancel = lookups();
      inWindow(window, REOPEN).catch(() => undefined);
      await waitForDialog(window, 60_000);
      await answerDialog(window, 'Trust Folder & Continue');
      await waitForQuickPick(window, 180_000);
      const rows = (await quickPickRows(window)).map(entry => entry.label);
      await pressEscape(window);
      deepStrictEqual(
        [beforeCommand, addRun, afterCancel, rows, lookups().length > 0],
        [
          [[], []],
          [
            [WORKSPACE_ROW, USER_DATA_ROW],
            [TEMPLATES_FIRST_ROW],
            false,
            undefined,
            [],
          ],
          [],
          ['One', 'Two'],
          true,
        ],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
  /**
   * Opens the untrusted folder `name`, with nothing of its own, and takes the stored configuration of Add Dev Container
   * Configuration Files into the user data folder, as the command does in a folder that is not trusted; it gives the
   * window, the folder and the stored file once the command has ended and the window holds no editor and no notice.
   */
  async function withStoredConfiguration(
    name: string,
  ): Promise<{window: string; folder: string; stored: string}> {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    emptyStore();
    const window = await openFolderWindow(folder);
    await writeToStore(window);
    const stored = path.join(storeRoot(), name, CONFIGURATION);
    await written(stored);
    await new Promise(resolve => setTimeout(resolve, 10_000));
    await inWindow(window, 'workbench.action.closeAllEditors');
    await inWindow(window, 'notifications.clearAll');
    return {window, folder, stored};
  }

  it('F-0302 AC-17 (c161-trust-stored): in an untrusted folder the configuration stored for it in the user data folder is offered by its notification, but the trust dialog blocks Reopen in Container until Trust Folder & Continue, and then the container is made from the stored file', async () => {
    const name = 'c161-trust-stored';
    const {window, folder, stored} = await withStoredConfiguration(name);
    try {
      await reloadWindow(window);
      await new Promise(resolve => setTimeout(resolve, 12_000));
      async function notices(): Promise<string[]> {
        return (await notificationCentre(window)).filter(text =>
          text.startsWith(STORED_NOTICE_START),
        );
      }
      const beforeCommand = await notices();
      inWindow(window, REOPEN).catch(() => undefined);
      await waitForDialog(window, 60_000);
      await answerDialog(window, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      const afterCancel = [
        (await windowState(window)).remoteName,
        await containersAt(folder),
      ];
      inWindow(window, REOPEN).catch(() => undefined);
      await waitForDialog(window, 60_000);
      await answerDialog(window, 'Trust Folder & Continue');
      await connectedToContainer(name, 900_000);
      const [container = ''] = await containersAt(folder);
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '--format',
        '{{index .Config.Labels "devcontainer.config_file"}}',
        container,
      ]);
      deepStrictEqual(
        [beforeCommand, afterCancel, harnessFolderOf(stdout.trim())],
        [[STORED_NOTICE], [null, []], stored],
      );
      await closeWindow(name);
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainersAt(folder);
      emptyStore();
    }
  });

  it('F-0302 AC-17 (c161-trust-add): Add Dev Container Configuration Files runs in an untrusted folder with no trust dialog: its location pick and chooser work, the first run stores a configuration, and the second offers its copy, which asks S108 before it deletes the stored file', async () => {
    const name = 'c161-trust-add';
    const {window, folder, stored} = await withStoredConfiguration(name);
    try {
      await startCommand(window);
      await chooseWorkspace(window);
      const rows = (await quickPickRows(window)).map(entry => entry.label);
      await chooseQuickPickRow(window, COPY_ROW);
      const dialog = await waitForDialog(window, 60_000);
      const said = await dialogText(window);
      const primary = await primaryButtonOf(window);
      await answerDialog(window, 'Keep');
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        {
          rows: rows.slice(0, 2),
          buttons: dialog.buttons,
          question: said?.includes(DELETE_QUESTION),
          primary,
          identical: readFileSync(path.join(folder, CONFIGURATION)).equals(
            readFileSync(stored),
          ),
          after: await dialogOf(window),
          remoteName: (await windowState(window)).remoteName,
        },
        {
          rows: [CHOOSER_FIRST_ROW, COPY_ROW],
          buttons: coreButtons(['Delete', 'Cancel', 'Keep']),
          question: true,
          primary: 'Keep',
          identical: true,
          after: undefined,
          remoteName: null,
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      emptyStore();
    }
  });
});
