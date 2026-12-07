/**
 * @fileoverview "Open Container Configuration File" over the other places a configuration can be (F-0812, card #4295
 * part 2b): a mirrored folder of `dev.containers.repositoryConfigurationPaths` by itself and beside the folder's own, the
 * remote URLs that resolve and those that don't, several roots, a folder with no configuration, the picker's Escape, a
 * file made after the window opened or unreadable, and no change to Docker or the settings.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile, execFileSync} from 'node:child_process';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  activeEditorOf,
  closeWindow,
  dockerContainers,
  dockerImages,
  devContainersOf,
  dockerVolumes,
  inWindow,
  readUserSettings,
  reloadWindow,
  reopenInContainer,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  emptyStore,
  slotNames,
  storeRoot,
  writeToStore,
} from '../windows/authoring-support.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  chooseQuickPickRow,
  clickToastLink,
  detailedQuickPickRows,
  dialogOf,
  editorTabNames,
  notificationCentre,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  viewRows,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';

const execFileAsync = promisify(execFile);

const COMMAND = 'remote-containers.openDevContainerFile';
const SETTING = 'dev.containers.repositoryConfigurationPaths';
const MAIN = '.devcontainer/devcontainer.json';
/** The first pick of F-0801's wizard, which a folder with no configuration reaches. */
const WIZARD_PLACEHOLDER =
  'Where would you like to create your container configuration?';
/** The start of the notice that the repository has a configuration outside it. */
const EXTERNAL_NOTICE =
  'There is a Dev Container configuration available for this repository.';

/** The start of the notice that the folder has a configuration. */
const FOLDER_NOTICE = 'Folder contains a Dev Container configuration file.';

/** Writes `text` to `relative` below `folder`, making its folders. */
function write(folder: string, relative: string, text: string): string {
  const file = path.join(folder, relative);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, text);
  return file;
}

/** The text of a configuration named `name`. */
function configurationNamed(name: string): string {
  return JSON.stringify({name, image: 'alpine'});
}

/** A folder of the run, empty, and a Git repository whose `origin` is `remote`. */
function repository(name: string, remote: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  execFileSync('git', ['init', '-q', folder]);
  execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', remote]);
  return folder;
}

/** The root of mirrored folders `name` of the run, holding `name` for `github.com/o/<repo>`, as the setting reads it. */
function mirroredRoot(
  name: string,
  repo: string,
  configName: string,
  host = 'github.com',
): {root: string; file: string} {
  const root = path.join(variable('HARNESS_RUN_FOLDER'), name);
  rmSync(root, {recursive: true, force: true});
  return {
    root,
    file: write(
      root,
      path.join(host, 'o', repo, MAIN),
      configurationNamed(configName),
    ),
  };
}

describe('Open Container Configuration File over the places of a configuration (card #4295 part 2b, F-0812)', function () {
  this.timeout(600_000);
  const windows: string[] = [];
  const folders: string[] = [];

  afterEach(async () => {
    await setUserSetting(SETTING, undefined);
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder).catch(() => undefined);
    }
  });

  /** Opens `folder` in a window of its own. */
  async function windowOn(folder: string): Promise<string> {
    folders.push(folder);
    const window = await openFolderWindow(folder);
    windows.push(window);
    return window;
  }

  /** The preview tabs of `window`, once one is open. */
  async function previewTabs(window: string): Promise<string[]> {
    await waitFor(
      'a preview tab',
      async () =>
        (await editorTabNames(window))
          .flat()
          .some(label => label.endsWith(', preview')),
      60_000,
    );
    return (await editorTabNames(window)).flat().filter(label => label !== '');
  }

  it('F-0812 AC-10 (c4295-mirrored-only): with a mirrored configuration for the Git origin and none in the folder, the command opens the mirrored file, not one in the folder', async () => {
    const folder = repository(
      'c4295-mirrored-only',
      'https://github.com/o/c4295-mirrored-only.git',
    );
    const {root, file} = mirroredRoot(
      'c4295-mirrored-only-root',
      'c4295-mirrored-only',
      'Mirror',
    );
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    deepStrictEqual(
      [
        tabs,
        (await activeEditorOf(window))?.endsWith(file),
        await quickPickOf(window),
      ],
      [['devcontainer.json, preview'], true, undefined],
    );
  });

  it('F-0812 AC-11 (c4295-discovery-link): the "Dev Container configuration" link of the notice about a mirrored file opens that same file', async () => {
    const folder = repository(
      'c4295-discovery-link',
      'https://github.com/o/c4295-discovery-link.git',
    );
    const {root, file} = mirroredRoot(
      'c4295-discovery-link-root',
      'c4295-discovery-link',
      'Mirror',
    );
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    await waitFor(
      'the notice about the mirrored configuration',
      async () => {
        try {
          await clickToastLink(
            window,
            EXTERNAL_NOTICE,
            'Dev Container configuration',
          );
          return true;
        } catch {
          return false;
        }
      },
      90_000,
    );
    const tabs = await previewTabs(window);
    deepStrictEqual(
      [tabs, (await activeEditorOf(window))?.endsWith(file)],
      [['devcontainer.json, preview'], true],
    );
  });

  it('F-0812 AC-12 (c4295-mirrored-and-own): with a mirrored file and the folder’s own, the picker lists both, the mirrored one first and focused, and each pick opens its own file', async () => {
    const folder = repository(
      'c4295-mirrored-and-own',
      'https://github.com/o/c4295-mirrored-and-own.git',
    );
    write(folder, MAIN, configurationNamed('Own'));
    const {root, file} = mirroredRoot(
      'c4295-mirrored-and-own-root',
      'c4295-mirrored-and-own',
      'Mirror',
    );
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    const rows = (await detailedQuickPickRows(window)).map(entry => [
      entry.label,
      entry.focused,
    ]);
    await chooseQuickPickRow(window, 'Mirror');
    await previewTabs(window);
    const mirrored = (await activeEditorOf(window))?.endsWith(file);
    await startInWindow(window, 'workbench.action.closeAllEditors');
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    await chooseQuickPickRow(window, 'Own');
    await previewTabs(window);
    deepStrictEqual(
      [
        rows,
        mirrored,
        (await activeEditorOf(window))?.endsWith(path.join(folder, MAIN)),
      ],
      [
        [
          ['Mirror', true],
          ['Own', false],
        ],
        true,
        true,
      ],
    );
  });

  it('F-0812 AC-13 (c4295-remote-shapes): an origin of the http:// kind finds no mirrored file and the command goes on to the wizard, while the same host and path as https://, user@host:path and, by F-0302 Q2 (a deviation from the reference), git:// and ssh://, with a port too, opens it', async () => {
    const shapes: Array<[string, string]> = [
      ['git', 'git://github.com/o/'],
      ['ssh', 'ssh://git@github.com/o/'],
      ['http', 'http://github.com/o/'],
      ['https', 'https://github.com/o/'],
      ['scp', 'git@github.com:o/'],
      ['ssh-port', 'ssh://git@github.com:2222/o/'],
    ];
    const outcomes: Array<[string, string]> = [];
    for (const [shape, prefix] of shapes) {
      const name = `c4295-shape-${shape}`;
      const folder = repository(name, `${prefix}${name}.git`);
      const {root} = mirroredRoot(
        `${name}-root`,
        name,
        'Mirror',
        shape === 'ssh-port' ? 'github.com/2222' : 'github.com',
      );
      await setUserSetting(SETTING, [root]);
      const window = await windowOn(folder);
      await startInWindow(window, COMMAND);
      await waitFor(
        'the preview tab or the wizard',
        async () =>
          (await quickPickFacts(window))?.placeholder === WIZARD_PLACEHOLDER ||
          (await editorTabNames(window))
            .flat()
            .some(label => label.endsWith(', preview')),
        60_000,
      );
      outcomes.push([
        shape,
        (await quickPickFacts(window))?.placeholder === WIZARD_PLACEHOLDER
          ? 'wizard'
          : 'mirrored file',
      ]);
      await pressEscape(window);
      await closeWindow(window);
      windows.splice(windows.indexOf(window), 1);
    }
    deepStrictEqual(outcomes, [
      ['git', 'mirrored file'],
      ['ssh', 'mirrored file'],
      ['http', 'wizard'],
      ['https', 'mirrored file'],
      ['scp', 'mirrored file'],
      ['ssh-port', 'mirrored file'],
    ]);
  });

  it('F-0812 AC-17, AC-18 (c4295-nothing-found): a folder with no configuration anywhere shows the wizard’s first pick with no error or notice, and Escape closes it and leaves the window as it was', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-nothing-found',
    );
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    const window = await windowOn(folder);
    const tabsBefore = await editorTabNames(window);
    await startInWindow(window, COMMAND);
    await waitFor(
      'the wizard’s first pick',
      async () =>
        (await quickPickFacts(window))?.placeholder === WIZARD_PLACEHOLDER,
      60_000,
    );
    const shown = [
      await dialogOf(window),
      (await notificationCentre(window)).filter(text =>
        text.includes('Dev Container'),
      ),
    ];
    await pressEscape(window);
    deepStrictEqual(
      [
        shown,
        await quickPickOf(window),
        await editorTabNames(window),
        await dialogOf(window),
      ],
      [[undefined, []], undefined, tabsBefore, undefined],
    );
  });

  it('F-0812 AC-22 (c4295-several-escape): with several configurations Escape closes the picker, opens no file and shows no message', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-several-escape',
    );
    rmSync(folder, {recursive: true, force: true});
    write(folder, MAIN, configurationNamed('Main'));
    write(
      folder,
      '.devcontainer/other/devcontainer.json',
      configurationNamed('Other'),
    );
    const window = await windowOn(folder);
    const tabsBefore = await editorTabNames(window);
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    await pressEscape(window);
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf(window)) === undefined,
      30_000,
    );
    deepStrictEqual(
      [
        await editorTabNames(window),
        await dialogOf(window),
        (await notificationCentre(window)).filter(
          text => !text.startsWith(FOLDER_NOTICE),
        ),
      ],
      [tabsBefore, undefined, []],
    );
  });

  it('F-0812 AC-25 (c4295-two-roots): with a mirrored file in each of two roots the picker lists the first root’s first, whatever the labels', async () => {
    const folder = repository(
      'c4295-two-roots',
      'https://github.com/o/c4295-two-roots.git',
    );
    const first = mirroredRoot('c4295-two-roots-one', 'c4295-two-roots', 'Zed');
    const second = mirroredRoot(
      'c4295-two-roots-two',
      'c4295-two-roots',
      'Aye',
    );
    await setUserSetting(SETTING, [first.root, second.root]);
    const window = await windowOn(folder);
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    deepStrictEqual(
      (await detailedQuickPickRows(window)).map(entry => entry.label),
      ['Zed', 'Aye'],
    );
  });

  it('F-0812 AC-21 (c4295-no-side-effects): opening the one file, the mirrored one and a picked one creates, starts, stops or changes no container, image or volume and writes no setting', async () => {
    const folder = repository(
      'c4295-no-side-effects',
      'https://github.com/o/c4295-no-side-effects.git',
    );
    write(folder, MAIN, configurationNamed('Own'));
    const {root} = mirroredRoot(
      'c4295-no-side-effects-root',
      'c4295-no-side-effects',
      'Mirror',
    );
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    async function state(): Promise<unknown[]> {
      return [
        await dockerContainers(),
        await dockerImages(),
        await dockerVolumes(),
        readUserSettings(),
      ];
    }
    const before = await state();
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    await chooseQuickPickRow(window, 'Own');
    await previewTabs(window);
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    await pressEscape(window);
    deepStrictEqual(await state(), before);
  });

  it('F-0812 AC-32 (c4295-user-data-only): a folder with no configuration of its own whose configuration was stored in the user data folder opens the stored file at once, with no picker and no wizard', async () => {
    emptyStore();
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-user-data-only',
    );
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    const window = await windowOn(folder);
    await writeToStore(window);
    await waitFor(
      'a slot in the store',
      () => Promise.resolve(slotNames().length > 0),
      60_000,
    );
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    deepStrictEqual(
      [
        tabs,
        (await activeEditorOf(window))?.startsWith(storeRoot()),
        await quickPickOf(window),
      ],
      [['devcontainer.json, preview'], true, undefined],
    );
  });

  it('F-0812 AC-33 (c4295-user-data-and-own): with a stored configuration and the folder’s own, the picker lists the stored one first and focused, described by its absolute path, and the folder’s own second, described by its relative path', async () => {
    emptyStore();
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-user-data-and-own',
    );
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    const window = await windowOn(folder);
    await writeToStore(window);
    await waitFor(
      'a slot in the store',
      () => Promise.resolve(slotNames().length > 0),
      60_000,
    );
    write(folder, MAIN, configurationNamed('Own'));
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    const rows = (await detailedQuickPickRows(window)).map(entry => [
      entry.description.startsWith(storeRoot()),
      entry.description === MAIN,
      entry.focused,
    ]);
    deepStrictEqual(rows, [
      [true, false, true],
      [false, true, false],
    ]);
  });

  it('F-0812 AC-29 (c4295-mirrored-container): in a window connected to a container built from a mirrored configuration the command opens that same mirrored file, the Details view’s Configuration row names it, and the mirrored folder is not mounted in the container', async () => {
    const name = 'c4295-mirrored-container';
    const folder = repository(name, `https://github.com/o/${name}.git`);
    const {root, file} = mirroredRoot(`${name}-root`, name, 'Mirrored');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'Mirrored',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    await reopenInContainer(window);
    const [container = ''] = await devContainersOf(folder);
    const {stdout: mounts} = await execFileAsync('docker', [
      'inspect',
      '-f',
      '{{range .Mounts}}{{.Source}}\n{{end}}',
      container,
    ]);
    await inWindow(window, 'workbench.view.remote');
    const section = path.basename(folder);
    await waitFor(
      'the Details section',
      async () => ((await viewRows(window, section)) ?? []).length > 0,
      60_000,
    );
    const configuration = (await viewRows(window, section))?.find(
      entry => entry.label === 'Configuration',
    )?.description;
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    deepStrictEqual(
      [
        mounts.split('\n').some(source => source.startsWith(root)),
        configuration,
        tabs,
        (await activeEditorOf(window))?.endsWith(file),
      ],
      [false, editorFolderOf(file), ['devcontainer.json, preview'], true],
    );
  });

  it('F-0301 AC-28 (c4295-created-later): a configuration made after the window opened gives no notice at once, the command finds it, and after a reload the notice shows', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-created-later',
    );
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(folder, {recursive: true});
    const window = await windowOn(folder);
    const noticesBefore = await notificationCentre(window);
    write(folder, MAIN, configurationNamed('Late'));
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    const opened = (await activeEditorOf(window))?.endsWith(
      path.join(folder, MAIN),
    );
    await reloadWindow(window);
    await waitFor(
      'the notice about the folder’s configuration after the reload',
      async () =>
        (await notificationCentre(window)).some(text =>
          text.startsWith(FOLDER_NOTICE),
        ),
      90_000,
    );
    deepStrictEqual(
      [
        noticesBefore.filter(text => text.startsWith(FOLDER_NOTICE)),
        tabs,
        opened,
      ],
      [[], ['devcontainer.json, preview'], true],
    );
  });

  it('F-0301 AC-57 (c4295-unreadable-file): a configuration that cannot be read opens in the editor’s own error state, with no dialog of ours and no container', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-unreadable-file',
    );
    rmSync(folder, {recursive: true, force: true});
    const file = write(folder, MAIN, configurationNamed('Locked'));
    chmodSync(file, 0o000);
    const window = await windowOn(folder);
    const containers = await dockerContainers();
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    chmodSync(file, 0o644);
    deepStrictEqual(
      [tabs, await dialogOf(window), await dockerContainers()],
      [['devcontainer.json, preview'], undefined, containers],
    );
  });
});
