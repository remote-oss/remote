import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  attachedWindow,
  attachFileOf,
  listingOnly,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {
  menuOf,
  rowsWhen,
  underDevContainers,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {closeWindow, inWindow, variable} from '../windows/harness.ts';
import {
  pressEscape,
  rememberPage,
  rowInlineActions,
} from '../windows/renderer.ts';

const ATTACH_ITEMS = ['Attach in Current Window', 'Attach in New Window'];

/** The label of the row of a plain container of the harness's image. */
function imageLabel(): string {
  return variable('HARNESS_DEVCONTAINER_IMAGE');
}

/** Writes the attach file of container `name` so that its windows open `folder`. */
function openingFolder(name: string, folder: string): void {
  mkdirSync(path.dirname(attachFileOf(name)), {recursive: true});
  writeFileSync(attachFileOf(name), JSON.stringify({workspaceFolder: folder}));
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
    for (const file of files.splice(0)) {
      rmSync(file, {force: true});
    }
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  /** Starts the container `name` of group `group` and lists only it, in the view and in the picker. */
  async function listed(name: string, group: string): Promise<void> {
    await started(name, group);
    await setUserSetting('dev.containers.dockerPath', listingOnly(name, group));
  }

  it('F-0901 AC-28, F-0902 AC-14, AC-30 (c165-own): the row of the window’s own plain container is under Other Containers with the active icon and the Connected tooltip, offers only the Attach actions inline, and has no Stop, Start or Remove in its menu', async () => {
    const name = 'c165-own';
    try {
      await listed(name, 'own');
      const attached = await attachedWindow(name);
      windows.push(attached);
      await inWindow(attached, 'workbench.view.remote');
      const rows = await rowsWhen(attached, shown =>
        shown.some(
          each => each.label === imageLabel() && each.icon === 'vm-active.svg',
        ),
      );
      const own = rows.find(each => each.label === imageLabel());
      deepStrictEqual(
        [
          underDevContainers(rows, imageLabel()),
          own?.description,
          own?.ariaLabel.startsWith(`${imageLabel()} (${name}) Connected`),
          await rowInlineActions(attached, VIEW, imageLabel()),
          await menuOf(imageLabel(), attached),
        ],
        [
          false,
          name,
          true,
          ATTACH_ITEMS,
          [...ATTACH_ITEMS, 'Show Details', 'Inspect', 'Show Container Log'],
        ],
      );
    } finally {
      await removeGroup('own');
    }
  });

  it('F-0901 AC-33 (c165-folder): when a folder is opened in the attached window the row moves from Other Containers to Dev Containers in another window, with the same label and actions', async () => {
    const name = 'c165-folder';
    try {
      await listed(name, 'folder');
      await inWindow('local', 'workbench.view.remote');
      const before = await rowsWhen('local', shown =>
        shown.some(each => each.label === imageLabel()),
      );
      const beforeInline = await rowInlineActions('local', VIEW, imageLabel());
      openingFolder(name, '/tmp');
      files.push(attachFileOf(name));
      windows.push(await attachedWindow(name));
      const after = await rowsWhen('local', shown =>
        underDevContainers(shown, imageLabel()),
      );
      deepStrictEqual(
        [
          underDevContainers(before, imageLabel()),
          underDevContainers(after, imageLabel()),
          after.find(each => each.label === imageLabel())?.description,
          await rowInlineActions('local', VIEW, imageLabel()),
        ],
        [false, true, name, beforeInline],
      );
    } finally {
      await removeGroup('folder');
    }
  });
});
