/**
 * @fileoverview "Open Container Configuration File" in a local window with a folder (F-0812, card #4295 part 2): the one
 * configuration opens as a preview, a flat root file is found, several configurations show the picker, and a pick opens
 * that file, with no connection and no container made.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  dockerVolumes,
  openWindowNames,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  chooseQuickPickRow,
  detailedQuickPickRows,
  editorTabNames,
  quickPickFacts,
  quickPickOf,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.openDevContainerFile';
const SETTING = 'dev.containers.repositoryConfigurationPaths';

/** Waits until window `name` shows a preview tab named `file`, as the tab names itself. */
async function previewOf(name: string, file: string): Promise<void> {
  await waitFor(
    `${file} to open as a preview tab`,
    async () =>
      (await editorTabNames(name))
        .flat()
        .some(label => label === `${file}, preview`),
    60_000,
  );
}

/** A folder of the run with the files `files` (relative path to text), and no other. */
function folderWith(name: string, files: Record<string, string>): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, relative)), {recursive: true});
    writeFileSync(path.join(folder, relative), text);
  }
  return folder;
}

describe('Open Container Configuration File in a local window (card #4295 part 2, F-0812)', function () {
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

  it('F-0812 AC-1 (c4295-one-file): a folder with exactly one configuration gets that file as the active preview tab, with no picker, no dialog and no new window', async () => {
    const folder = devContainerFolder('c4295-one-file', {name: 'One'});
    const window = await windowOn(folder);
    const before = openWindowNames();
    await startInWindow(window, COMMAND);
    await previewOf(window, 'devcontainer.json');
    deepStrictEqual(
      [await quickPickOf(window), openWindowNames()],
      [undefined, before],
    );
  });

  it('F-0812 AC-2 (c4295-flat-file): a configuration at the flat root .devcontainer.json opens the same way', async () => {
    const folder = folderWith('c4295-flat-file', {
      '.devcontainer.json': '{"image": "alpine"}',
    });
    const window = await windowOn(folder);
    await startInWindow(window, COMMAND);
    await previewOf(window, '.devcontainer.json');
    deepStrictEqual(await quickPickOf(window), undefined);
  });

  it('F-0812 AC-4, AC-5, AC-34, F-0301 AC-19 (c4295-several): several configurations show the picker with the placeholder and a label of each, the mirrored one first and described by its absolute path and the folder’s own by their relative paths, the first row focused; picking a row opens that file as a preview with no connection and no volume made', async () => {
    const folder = folderWith('c4295-several', {
      '.devcontainer/devcontainer.json': '{"name": "Main", "image": "alpine"}',
      '.devcontainer/other/devcontainer.json':
        '{"name": "Other", "image": "alpine"}',
    });
    execFileSync('git', ['init', '-q', folder]);
    execFileSync('git', [
      '-C',
      folder,
      'remote',
      'add',
      'origin',
      'https://github.com/o/c4295-several.git',
    ]);
    const root = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-several-root',
    );
    rmSync(root, {recursive: true, force: true});
    const mirrored = path.join(
      root,
      'github.com',
      'o',
      'c4295-several',
      '.devcontainer',
      'devcontainer.json',
    );
    mkdirSync(path.dirname(mirrored), {recursive: true});
    writeFileSync(mirrored, '{"name": "Mirror", "image": "alpine"}');
    await setUserSetting(SETTING, [root]);
    const window = await windowOn(folder);
    const volumes = await dockerVolumes();
    await startInWindow(window, COMMAND);
    await waitForQuickPick(window, 60_000);
    const facts = await quickPickFacts(window);
    const rows = await detailedQuickPickRows(window);
    await chooseQuickPickRow(window, 'Other');
    await previewOf(window, 'devcontainer.json');
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf(window)) === undefined,
      30_000,
    );
    deepStrictEqual(
      [
        facts?.placeholder,
        rows.map(entry => [
          entry.label,
          entry.description,
          entry.buttons,
          entry.focused,
        ]),
        await quickPickOf(window),
        (await dockerVolumes()).length === volumes.length,
        (await editorTabNames(window)).flat().filter(label => label !== ''),
      ],
      [
        'Select a devcontainer.json file.',
        [
          ['Mirror', mirrored, ['Open File'], true],
          ['Main', '.devcontainer/devcontainer.json', ['Open File'], false],
          [
            'Other',
            '.devcontainer/other/devcontainer.json',
            ['Open File'],
            false,
          ],
        ],
        undefined,
        true,
        ['devcontainer.json, preview'],
      ],
    );
  });
});
