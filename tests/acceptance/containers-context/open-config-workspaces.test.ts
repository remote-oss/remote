/**
 * @fileoverview "Open Container Configuration File" in a workspace of several folders (F-0812, card #4295 part 4, BR-8):
 * untitled and saved workspaces, a virtual folder with and without the configuration, a virtual root `.devcontainer.json`,
 * a folder whose file system provider is not active, and the folder removed from a saved workspace.
 */

import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  closeContained,
  containersLog,
  isOpen,
  openWindowNames,
  startInWindow,
  inWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  activations,
  openFolderWindow,
  openMemoryWindow,
  openWorkspaceWindow,
  writeMemoryFile,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  editorTabNames,
  notificationCentre,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  waitForDialogReading,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.openDevContainerFile';
const MAIN = '.devcontainer/devcontainer.json';
const SAVE_FIRST =
  'You need to first save your workspace in a folder containing all its workspace folders.';
const WIZARD_TITLE = 'Add Dev Container Configuration Files';

/** The warning of a saved workspace that lists the folder at `address`, which is not on this machine. */
function warningFor(address: string): string {
  return `The workspace could fail to open in a container: Workspace contains folder '${address}' not on the local file system.`;
}

/** An empty folder of the run named `name`, with the files `files` by relative path. */
function folderWith(
  name: string,
  files: Readonly<Record<string, string>> = {},
): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, relative)), {recursive: true});
    writeFileSync(path.join(folder, relative), text);
  }
  return folder;
}

/** A `.code-workspace` file of the run named `name` that lists `folders`. */
function workspaceFileOf(name: string, folders: readonly object[]): string {
  const file = path.join(
    variable('HARNESS_RUN_FOLDER'),
    `${name}.code-workspace`,
  );
  writeFileSync(file, JSON.stringify({folders}));
  return file;
}

/** What window `name` shows that the command could change: a dialog, a pick, the editor tabs, and the notices of ours. */
async function shownIn(name: string): Promise<unknown[]> {
  return [
    await dialogOf(name),
    await quickPickOf(name),
    await editorTabNames(name),
    (await notificationCentre(name)).filter(text =>
      text.includes('Dev Container'),
    ),
  ];
}

/** The files below `folder` with their text, to compare a folder before and after. */
function filesIn(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  function walk(current: string): void {
    for (const entry of readdirSync(current, {withFileTypes: true})) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        found[path.relative(folder, full)] = readFileSync(full, 'utf8');
      }
    }
  }
  walk(folder);
  return found;
}

describe('Open Container Configuration File in a workspace (card #4295 part 4, F-0812)', function () {
  this.timeout(600_000);
  const windows: string[] = [];

  afterEach(async () => {
    for (const window of windows.splice(0)) {
      if (isOpen(window)) {
        await closeContained(window, async name => {
          await answerDialog(name, "Don't Save");
        }).catch(() => undefined);
      }
    }
  });

  /** Opens an untitled workspace of `first` and then the folders `others`, local ones by path and virtual ones by address. */
  async function untitled(
    first: string | undefined,
    others: readonly string[],
  ): Promise<string> {
    const window =
      first === undefined
        ? await openMemoryWindow()
        : await openFolderWindow(first);
    windows.push(window);
    let count = 1;
    for (const other of others) {
      if (other.includes(':')) {
        await inWindow(
          window,
          'acceptance.agent.updateWorkspaceFolders',
          count,
          0,
          [other],
        );
      } else {
        await inWindow(window, 'acceptance.agent.addFolder', other);
      }
      count += 1;
      await waitFor(
        `window ${window} to list ${String(count)} folders`,
        async () =>
          (await windowState(window).catch(() => undefined))?.folders.length ===
          count,
        60_000,
      );
    }
    await waitFor(
      `window ${window} to become an untitled workspace`,
      async () =>
        (
          await windowState(window).catch(() => undefined)
        )?.workspaceFile?.startsWith('untitled:') === true,
      60_000,
    );
    return window;
  }

  /** Opens the saved workspace `file`, of the window named by its first folder, which is virtual when `virtualFirst`. */
  async function saved(file: string, virtualFirst: boolean): Promise<string> {
    const window = virtualFirst
      ? await openMemoryWindow(file)
      : await openWorkspaceWindow(file);
    windows.push(window);
    return window;
  }

  /** Runs the command in `window` and gives what it showed once it has had time to show anything. */
  async function quietAfter(window: string): Promise<unknown[]> {
    const before = containersLog().length;
    await startInWindow(window, COMMAND);
    await new Promise(resolve => setTimeout(resolve, 5000));
    return [...(await shownIn(window)), containersLog().length - before];
  }

  /** The state of the window before a row that shows nothing, in the shape `quietAfter` gives afterwards. */
  async function stillnessOf(window: string): Promise<unknown[]> {
    return [...(await shownIn(window)), 0];
  }

  /** Runs the command in `window` and answers the one dialog it shows, giving it as its text and its buttons. */
  async function dialogAfter(
    window: string,
    answer: string,
  ): Promise<[string, string[], string | undefined]> {
    await startInWindow(window, COMMAND);
    const dialog = await waitForDialogReading(window, 60_000);
    await answerDialog(window, answer);
    return [dialog.details, dialog.buttons, dialog.primary];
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

  it('F-0812 AC-27 (c4295-ws-untitled-virtual): in an unsaved workspace of a local folder and a virtual one with no configuration the command shows the save-first dialog with one OK, and so does the remote indicator’s entry in a workspace of virtual folders only; OK leaves the window as it was', async () => {
    const mixed = await untitled(folderWith('c4295-ws-mixed'), ['memfs:/']);
    const mixedBefore = await shownIn(mixed);
    const fromPalette = await dialogAfter(mixed, 'OK');
    const virtual = await untitled(undefined, ['memfs:/second']);
    const virtualBefore = await shownIn(virtual);
    await startInWindow(virtual, 'workbench.action.remote.showMenu');
    await waitForQuickPick(virtual, 60_000);
    await chooseQuickPickRow(virtual, 'Open Container Configuration File');
    const dialog = await waitForDialogReading(virtual, 60_000);
    await answerDialog(virtual, 'OK');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        fromPalette,
        [dialog.details, dialog.buttons],
        await shownIn(mixed),
        await shownIn(virtual),
      ],
      [
        [SAVE_FIRST, ['OK'], 'OK'],
        [SAVE_FIRST, ['OK']],
        mixedBefore,
        virtualBefore,
      ],
    );
  });

  it('F-0812 AC-28 (c4295-ws-untitled-local): in an unsaved workspace of local folders with no configuration the command shows the same dialog, and not the wizard’s pick', async () => {
    const window = await untitled(folderWith('c4295-ws-local-a'), [
      folderWith('c4295-ws-local-b'),
    ]);
    const before = await shownIn(window);
    const dialog = await dialogAfter(window, 'OK');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual([dialog[0], await shownIn(window)], [SAVE_FIRST, before]);
  });

  it('F-0812 AC-30 (c4295-ws-untitled-config): in an unsaved workspace one local folder’s configuration opens as a preview with no dialog, whether the other folder is local or virtual', async () => {
    const withFile = folderWith('c4295-ws-config', {[MAIN]: '{"image":"a"}'});
    const local = await untitled(withFile, [folderWith('c4295-ws-config-b')]);
    await startInWindow(local, COMMAND);
    const localTabs = await previewTabs(local);
    const localShown = [await dialogOf(local), await quickPickOf(local)];
    const mixed = await untitled(withFile, ['memfs:/']);
    await startInWindow(mixed, COMMAND);
    const mixedTabs = await previewTabs(mixed);
    deepStrictEqual(
      [
        localTabs,
        localShown,
        mixedTabs,
        await dialogOf(mixed),
        filesIn(withFile),
      ],
      [
        ['devcontainer.json, preview'],
        [undefined, undefined],
        ['devcontainer.json, preview'],
        undefined,
        {[MAIN]: '{"image":"a"}'},
      ],
    );
  });

  it('F-0812 AC-31 (c4295-ws-untitled-virtual-config): in an unsaved workspace whose virtual folder holds the configuration the command shows nothing and logs nothing, though a local folder holds one too', async () => {
    const window = await untitled(
      folderWith('c4295-ws-virtual-config', {[MAIN]: '{"image":"a"}'}),
      ['memfs:/'],
    );
    await writeMemoryFile(window, `/${MAIN}`, '{"image":"b"}');
    const before = await stillnessOf(window);
    deepStrictEqual(await quietAfter(window), before);
  });

  it('F-0812 AC-35 (c4295-ws-saved-warning): in a saved workspace of the virtual memfs:/ root and an empty local folder the command shows an info dialog with no message line, the problem of the workspace file and Cancel and Continue (Continue primary); Cancel leaves the window as it was and Continue shows the wizard’s location pick, with nothing written', async () => {
    const local = folderWith('c4295-ws-saved-local');
    const file = workspaceFileOf('c4295-ws-saved-warning', [
      {uri: 'memfs:/'},
      {path: path.basename(local)},
    ]);
    const window = await saved(file, true);
    const before = await shownIn(window);
    await startInWindow(window, COMMAND);
    const reading = await waitForDialogReading(window, 60_000);
    await answerDialog(window, 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    const afterCancel = await shownIn(window);
    await startInWindow(window, COMMAND);
    await waitForDialogReading(window, 60_000);
    await answerDialog(window, 'Continue');
    await waitFor(
      'the wizard’s location pick',
      async () => (await quickPickFacts(window))?.title === WIZARD_TITLE,
      60_000,
    );
    await pressEscape(window);
    deepStrictEqual(
      [
        [
          reading.kind,
          reading.message,
          reading.details,
          reading.buttons,
          reading.primary,
        ],
        afterCancel,
        filesIn(local),
      ],
      [
        ['info', '', warningFor('memfs:/'), ['Cancel', 'Continue'], 'Continue'],
        before,
        {},
      ],
    );
  });

  it('F-0812 AC-36 (c4295-ws-saved-virtual-config): in that saved workspace with the configuration in its virtual folder the command shows nothing and the Dev Containers log gains no line', async () => {
    const file = workspaceFileOf('c4295-ws-saved-config', [
      {uri: 'memfs:/'},
      {path: path.basename(folderWith('c4295-ws-saved-config-local'))},
    ]);
    const window = await saved(file, true);
    await writeMemoryFile(window, `/${MAIN}`, '{"image":"b"}');
    const before = await stillnessOf(window);
    deepStrictEqual(await quietAfter(window), before);
  });

  it('F-0812 AC-37 (c4295-ws-saved-removed): once the virtual folder is removed from the saved workspace the wizard’s location pick appears at once with no warning, and a saved mixed workspace with a configuration only in its local folder opens that file with no dialog', async () => {
    const local = folderWith('c4295-ws-removed-local');
    const file = workspaceFileOf('c4295-ws-removed', [
      {uri: 'memfs:/'},
      {path: path.basename(local)},
    ]);
    const window = await saved(file, true);
    const before = openWindowNames();
    await inWindow(window, 'acceptance.agent.updateWorkspaceFolders', 0, 1, []);
    await waitFor(
      'the workspace file without the virtual folder',
      () => !readFileSync(file, 'utf8').includes('memfs'),
      60_000,
    );
    // Once its virtual folder is gone the window may restart its extensions under a name of its own, the folder that remains or `local`; when it does not within the wait, the window keeps its name.
    let remaining = 'memfs';
    await waitFor(
      'the window to restart under a name of its own',
      () => {
        remaining =
          openWindowNames().find(each => !before.includes(each)) ?? 'memfs';
        return Promise.resolve(remaining !== 'memfs');
      },
      30_000,
    ).catch(() => undefined);
    windows.push(remaining);
    await startInWindow(remaining, COMMAND);
    await waitFor(
      'the wizard’s location pick',
      async () => (await quickPickFacts(remaining))?.title === WIZARD_TITLE,
      60_000,
    );
    const warned = await dialogOf(remaining);
    await pressEscape(remaining);
    const withFile = folderWith('c4295-ws-removed-config', {
      [MAIN]: '{"image":"a"}',
    });
    const mixed = await saved(
      workspaceFileOf('c4295-ws-removed-mixed', [
        {path: path.basename(withFile)},
        {uri: 'memfs:/'},
      ]),
      false,
    );
    await startInWindow(mixed, COMMAND);
    const tabs = await previewTabs(mixed);
    deepStrictEqual(
      [warned, tabs, await dialogOf(mixed), filesIn(local)],
      [undefined, ['devcontainer.json, preview'], undefined, {}],
    );
  });

  it('F-0812 AC-38 (c4295-ws-provider-inactive): in a saved workspace that lists a folder whose file system provider is not active the command ends as if the folder were not there: the local configuration opens as a preview, with no error dialog, no reload and nothing written', async () => {
    const local = folderWith('c4295-ws-inactive', {[MAIN]: '{"image":"a"}'});
    const window = await saved(
      workspaceFileOf('c4295-ws-inactive', [
        {path: path.basename(local)},
        {uri: 'nofs:/'},
      ]),
      false,
    );
    const activated = activations(window);
    await startInWindow(window, COMMAND);
    const tabs = await previewTabs(window);
    deepStrictEqual(
      [
        tabs,
        await dialogOf(window),
        activations(window) - activated,
        filesIn(local),
      ],
      [['devcontainer.json, preview'], undefined, 0, {[MAIN]: '{"image":"a"}'}],
    );
  });

  it('F-0812 AC-42 (c4295-ws-root-dotfile): a virtual root `.devcontainer.json` is no configuration: an unsaved workspace gets the save-first dialog and a saved one the warning, and once the virtual folder holds `.devcontainer/devcontainer.json` the command does nothing', async () => {
    const unsaved = await untitled(folderWith('c4295-ws-dotfile-a'), [
      'memfs:/',
    ]);
    await writeMemoryFile(unsaved, '/.devcontainer.json', '{"image":"b"}');
    const fromUnsaved = await dialogAfter(unsaved, 'OK');
    const file = workspaceFileOf('c4295-ws-dotfile', [
      {uri: 'memfs:/'},
      {path: path.basename(folderWith('c4295-ws-dotfile-b'))},
    ]);
    const window = await saved(file, true);
    await writeMemoryFile(window, '/.devcontainer.json', '{"image":"b"}');
    const fromSaved = await dialogAfter(window, 'Cancel');
    await writeMemoryFile(window, `/${MAIN}`, '{"image":"b"}');
    const before = await stillnessOf(window);
    deepStrictEqual(
      [
        fromUnsaved.slice(0, 2),
        fromSaved.slice(0, 2),
        await quietAfter(window),
      ],
      [
        [SAVE_FIRST, ['OK']],
        [warningFor('memfs:/'), ['Cancel', 'Continue']],
        before,
      ],
    );
  });

  it('F-0812 AC-43 (c4295-ws-dotfile-and-local): a virtual root `.devcontainer.json` next to a local configuration, in an unsaved and in a saved workspace, ends with the local file open as a preview, no dialog, no reload and nothing written', async () => {
    const local = folderWith('c4295-ws-both', {[MAIN]: '{"image":"a"}'});
    const unsaved = await untitled(local, ['memfs:/']);
    await writeMemoryFile(unsaved, '/.devcontainer.json', '{"image":"b"}');
    const activatedUnsaved = activations(unsaved);
    await startInWindow(unsaved, COMMAND);
    const unsavedTabs = await previewTabs(unsaved);
    const window = await saved(
      workspaceFileOf('c4295-ws-both', [
        {path: path.basename(local)},
        {uri: 'memfs:/'},
      ]),
      false,
    );
    await writeMemoryFile(window, '/.devcontainer.json', '{"image":"b"}');
    const activatedSaved = activations(window);
    await startInWindow(window, COMMAND);
    const savedTabs = await previewTabs(window);
    deepStrictEqual(
      [
        unsavedTabs,
        await dialogOf(unsaved),
        activations(unsaved) - activatedUnsaved,
        savedTabs,
        await dialogOf(window),
        activations(window) - activatedSaved,
        filesIn(local),
      ],
      [
        ['devcontainer.json, preview'],
        undefined,
        0,
        ['devcontainer.json, preview'],
        undefined,
        0,
        {[MAIN]: '{"image":"a"}'},
      ],
    );
  });
});
