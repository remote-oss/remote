import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  nextEmptyWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  openMemoryWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerFolderDialog,
  dialogOf,
  notifications,
  rememberPage,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {dockerObjects} from './resolve-support.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  closedAfterOutcome,
  folderPickIn,
  LOCAL_HOME_START,
  WHERE_TO_PICK,
  whereToPickIn,
} from '../windows/where-to-pick.ts';

describe('F-0403 Open Folder in Container in virtual workspaces (card coverage-71)', function () {
  this.timeout(600_000);

  it('F-0403 AC-4 (c71-virtual-window): in a window of the virtual folder memfs:/ the indicator menu has no Open Folder in Container, the command opens the ordinary folder dialog at the local home directory, a folder with no configuration gives the where-to pick with its two rows and no Back button, and the user data folder leaves the folder unchanged, writes the configuration and its marker and reloads into a container labelled with the stored file', async () => {
    const name = await openMemoryWindow();
    try {
      const {menu, outcome, expected, ...seen} = await whereToPickIn(
        name,
        'c71-bare-virtual',
        true,
      );
      deepStrictEqual(
        {
          menu: menu.includes('Open Folder in Container...'),
          start: seen.start,
          facts: seen.facts,
          rows: seen.rows,
          outcome,
        },
        {
          menu: false,
          start: LOCAL_HOME_START,
          ...WHERE_TO_PICK,
          outcome: expected,
        },
      );
    } finally {
      await closedAfterOutcome(name, 'c71-bare-virtual');
    }
  });

  it('F-0403 AC-4 (c71-empty-window): in a window with no folder a folder with no configuration gives the where-to pick with its two rows and no Back button, and the user data folder leaves the folder unchanged, writes the configuration and its marker and reloads into a container labelled with the stored file', async () => {
    // A further folder-less window has the title of `local`: its page is told from the first one's once that is remembered.
    await rememberPage('local');
    const name = await nextEmptyWindow(async () => {
      await inWindow('local', 'workbench.action.newWindow');
    });
    await rememberPage(name);
    try {
      const {outcome, expected, ...seen} = await whereToPickIn(
        name,
        'c71-bare-empty',
        true,
      );
      deepStrictEqual(
        {
          start: seen.start,
          facts: seen.facts,
          rows: seen.rows,
          outcome,
        },
        {
          start: LOCAL_HOME_START,
          ...WHERE_TO_PICK,
          outcome: expected,
        },
      );
    } finally {
      await closedAfterOutcome(name, 'c71-bare-empty');
    }
  });

  it('F-0403 AC-28 (c71-untitled): in an untitled workspace core asks whether to save the workspace configuration before the window changes; Cancel leaves the window and creates nothing, and Don’t Save reloads the same window into one container', async () => {
    const base = path.join(variable('HARNESS_RUN_FOLDER'), 'c71-untitled-base');
    mkdirSync(base, {recursive: true});
    const target = devContainerFolder('c71-untitled-target', {
      name: 'Untitled Target',
    });
    const name = await openFolderWindow(base);
    try {
      await inWindow(name, 'acceptance.agent.updateWorkspaceFolders', 1, 0, [
        'memfs:/',
      ]);
      await waitFor(
        'the untitled workspace',
        async () =>
          (await windowTitle(name).catch(() => '')) ===
          '[Untitled (Workspace)]',
        60_000,
      );
      const before = await dockerObjects();
      await folderPickIn(name);
      await answerFolderDialog(name, target);
      const asked = await waitForDialog(name, 120_000);
      const question = [asked.message, asked.details, [...asked.buttons]];
      await answerDialog(name, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 5000));
      const afterCancel = {
        title: await windowTitle(name),
        dialog: await dialogOf(name),
        notifications: await notifications(name),
        unchanged: (await dockerObjects()) === before,
      };
      await folderPickIn(name);
      await answerFolderDialog(name, target);
      await waitForDialog(name, 120_000);
      await answerDialog(name, "Don't Save");
      await connectedToContainer('c71-untitled-target');
      deepStrictEqual(
        {
          question,
          afterCancel,
          containers: (await devContainersOf(target)).length,
        },
        {
          question: [
            'Do you want to save your workspace configuration as a file?',
            'Save your workspace if you plan to open it again.',
            coreButtons(["Don't Save", 'Cancel', 'Save']),
          ],
          afterCancel: {
            title: '[Untitled (Workspace)]',
            dialog: undefined,
            notifications: [],
            unchanged: true,
          },
          containers: 1,
        },
      );
    } finally {
      await closeWindow('c71-untitled-target').catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
      await removeContainers(target);
    }
  });
});
