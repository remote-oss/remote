import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {
  closeContained,
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isOpen,
  openWindowNames,
  reloadWindow,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  openMemoryWindow,
  openUntitledWorkspace,
  openWorkspaceWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  coreButtons,
  engineMountSourceOf,
  engineSuffix,
} from '../windows/platform-forms.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {
  answerDialog,
  answerFileDialog,
  answerNotification,
  notificationButtons,
  notificationCentre,
  folderDialogFacts,
  dialogOf,
  folderDialogOpen,
  notificationLinks,
  type NotificationLink,
  pressEscape,
  quickPickFacts,
  quickPickRows,
  toastFacts,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {closeScreen, rowsOf} from '../windows/authoring-support.ts';
import {showsNotice} from './resolve-support.ts';

const execFileAsync = promisify(execFile);

/** The workspace variant of the reopen notification, the link as its words (F-0402 S427 with S405). */
const WORKSPACE_NOTICE =
  'Workspace contains a Dev Container configuration file. Reopen workspace to develop in a container (learn more).';

const WORKSPACE_NOTICE_START =
  'Workspace contains a Dev Container configuration file.';

/** The follow-up of Don't Show Again... in a workspace window (S152). */
const WORKSPACE_FOLLOW_UP =
  "Don't show again for the current workspace or for any workspace?";

/** The reopen notification a folder added to a window carries, the links as their words. */
const ADDED_NOTICE =
  'There is a Dev Container configuration available for this repository. Reopen folder to develop in a container (learn more).';

/** The start of the notification a folder added to a window carries. */
const ADDED_NOTICE_START =
  'There is a Dev Container configuration available for this repository.';

/** The start of the notification a folder window with a configuration carries (S186), which stays on screen when a folder is added. */
const FOLDER_NOTICE_START =
  'Folder contains a Dev Container configuration file.';

/** The follow-up of Don't Show Again... in a folder window. */
const FOLDER_FOLLOW_UP =
  "Don't show again for the current folder or for any folder?";

/** The page the notification's link opens. */
const INTRODUCTION =
  'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md';

/** The command that forgets every Don't Show Again choice, so that a row leaves none behind. */
const NOTIFICATION_RESET =
  'remote-containers.showReopenInContainerNotificationReset';

/** The modal an untitled multi-root workspace gets (S415). */
const SAVE_FIRST =
  'You need to first save your workspace in a folder containing all its workspace folders.';

/** The frame and the rows of the pick that asks where to create the configuration. */
const WHERE = {
  title: 'Add Dev Container Configuration Files',
  rows: [
    [
      'Add configuration to workspace',
      '',
      'This allows you to share the configuration with others via source control',
      true,
    ],
    [
      'Add configuration to user data folder',
      '',
      'This avoids having outgoing changes in your workspace folder',
      false,
    ],
  ],
};

/** A saved workspace: the folder that holds its file, and the file. */
interface SavedWorkspace {
  folder: string;
  file: string;
}

/**
 * Makes `<run>/<label>/`, empty first, with the roots `roots` (each a folder of its own, with a configuration named
 * after it when its value is true) and the workspace file `<label>.code-workspace` listing them, and gives both.
 */
function workspaceWith(
  label: string,
  roots: Readonly<Record<string, boolean>>,
): SavedWorkspace {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  for (const [root, configured] of Object.entries(roots)) {
    if (configured) {
      devContainerFolder(path.join(label, root), {name: root});
    } else {
      mkdirSync(path.join(folder, root));
    }
  }
  const file = path.join(folder, `${label}.code-workspace`);
  writeFileSync(
    file,
    JSON.stringify({folders: Object.keys(roots).map(root => ({path: root}))}),
  );
  return {folder, file};
}

/** Writes a configuration named `name` at `relative` under `folder`, as the run's dev containers are made. */
function configurationAt(folder: string, relative: string, name: string): void {
  const file = path.join(folder, relative);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(
    file,
    JSON.stringify({
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      name,
    }),
  );
}

/** Polls until window `name` shows the workspace notification, for up to 20 s. */
function workspaceNoticeShown(name: string): Promise<void> {
  return waitFor(
    `the workspace notification in window ${name}`,
    async () =>
      (await notificationCentre(name)).some(text =>
        text.startsWith(WORKSPACE_NOTICE_START),
      ),
    20_000,
  );
}

/** Whether window `name` shows the workspace notification within 10 s of opening. */
async function showsWorkspaceNotice(name: string): Promise<boolean> {
  return workspaceNoticeShown(name).then(
    () => true,
    () => false,
  );
}

/**
 * Answers the untitled workspace's save prompt with Don't Save, so
 * the close ends the window; Escape answers it with Cancel, which
 * leaves the window open and its next close asks again.
 */
async function dontSave(name: string): Promise<void> {
  await answerDialog(name, "Don't Save");
}

/**
 * Ends each open window of a row with a contained close, so a window that will not close cannot fail the rows after
 * it, and the row can read that none of its windows stands open afterwards.
 */
async function closeOpenWindows(windows: readonly string[]): Promise<void> {
  for (const window of windows) {
    if (isOpen(window)) {
      await closeContained(window, pressEscape).catch(() => undefined);
    }
  }
}

/**
 * Whether the notification `text` is in the notification centre of `window`, given a few seconds to appear: the answer
 * to a notification's button raises its follow-up a moment later, and a read at once can miss it.
 */
async function shownAfterAnswer(
  window: string,
  text: string,
): Promise<boolean> {
  return waitFor(
    `the notification ${text} in window ${window}`,
    async () => (await notificationCentre(window)).includes(text),
    20_000,
  ).then(
    () => true,
    () => false,
  );
}

/**
 * Opens `first`, adds `second` to it as the user's Add Folder to Workspace does, and gives the window and the lines
 * its notification centre gained: the window becomes an untitled workspace, and the notification of the roots that
 * carry a configuration follows. A first folder with a configuration shows its own notification, which stays when the
 * folder is added; `firstNotice` is its start, waited for before the lines are counted, so that a slow window does not
 * show it as a line the add gained. A step that fails leaves no window behind: the contained close ends it, and the
 * failure goes on to the row.
 */
async function addedTo(
  label: string,
  first: string,
  second: string,
  firstNotice?: string,
): Promise<{window: string; added: string[]}> {
  const window = await openFolderWindow(first);
  try {
    if (firstNotice !== undefined) {
      await waitFor(
        `the notification of the folder window of ${label} (${firstNotice})`,
        async () =>
          (await notificationCentre(window)).some(text =>
            text.startsWith(firstNotice),
          ),
        60_000,
      );
    }
    const before = await notificationCentre(window);
    await inWindow(window, 'acceptance.agent.addFolder', second);
    await waitFor(
      `window ${window} of ${label} to become an untitled workspace`,
      async () =>
        (
          await windowState(window).catch(() => undefined)
        )?.workspaceFile?.startsWith('untitled:') === true,
      60_000,
    );
    await waitFor(
      `a new line of the notification centre for ${label} in window ${window}`,
      async () =>
        (await notificationCentre(window)).some(text => !before.includes(text)),
      20_000,
    ).then(
      () => true,
      () => false,
    );
    return {
      window,
      added: (await notificationCentre(window)).filter(
        text => !before.includes(text),
      ),
    };
  } catch (failure) {
    await closeContained(window, dontSave).catch(() => undefined);
    throw failure;
  }
}

/**
 * Whether the dialog's `shown` value names `folder`: the dialog writes the folder's path with a trailing separator, and
 * on Windows its backslashes and its drive letter's case may differ from the harness's own form of the path.
 */
function sameFolder(shown: string, folder: string): boolean {
  function normal(value: string): string {
    const slashed = value.replace(/\\/g, '/').replace(/\/$/, '');
    return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
  }
  return normal(shown) === normal(folder);
}

/**
 * The folder a saved workspace's entry `entry` names, as an absolute path in the harness's form: a `path` is relative
 * to the file, and an entry core writes with a `uri` names its folder by a `file:` URI or, for a local folder on
 * Windows, by its bare path. An entry with neither is an error that shows the entry.
 */
function savedFolder(
  file: string,
  entry: {path?: string; uri?: string},
): string {
  if (entry.path !== undefined) {
    return path.resolve(path.dirname(file), entry.path);
  }
  if (entry.uri !== undefined) {
    if (entry.uri.startsWith('file:')) {
      return fileURLToPath(entry.uri);
    }
    // Core writes a local folder's entry on Windows as a `uri` holding the folder's bare path.
    if (path.isAbsolute(entry.uri)) {
      return entry.uri;
    }
    throw new Error(
      `a folder of ${file} is named by a uri that is neither a file one nor an absolute path: ${JSON.stringify(entry)}`,
    );
  }
  throw new Error(
    `a folder of ${file} has neither path nor uri: ${JSON.stringify(entry)}`,
  );
}

/** The bind mounts of container `containerId`: their sources. */
async function bindSources(containerId: string): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Source}}{{end}}{{end}}',
    containerId,
  ]);
  return stdout.split('\n').filter(line => line !== '');
}

describe('multi-root workspaces (card coverage-104)', function () {
  this.timeout(900_000);

  it('F-0301 AC-22 (c104-roots): a saved workspace whose roots each carry a configuration, with none beside its file, gives the wizard, not a picker or a connection', async () => {
    const workspace = workspaceWith('c104-roots', {
      'c104-roots-a': true,
      'c104-roots-b': true,
    });
    const window = await openWorkspaceWindow(workspace.file);
    const windows = [window];
    let facts: [
      string | undefined,
      Array<[string, string, string, boolean]>,
      string | null,
      string[],
      string[],
    ];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      await waitForQuickPick(window, 180_000);
      const seen: [
        string | undefined,
        Array<[string, string, string, boolean]>,
      ] = [(await quickPickFacts(window))?.title, await rowsOf(window)];
      await closeScreen(window);
      facts = [
        ...seen,
        (await windowState(window)).remoteName,
        await devContainersOf(path.join(workspace.folder, 'c104-roots-a')),
        await devContainersOf(workspace.folder),
      ];
    } finally {
      await closeOpenWindows(windows);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [[WHERE.title, WHERE.rows, null, [], []], []],
    );
  });

  it('F-0402 AC-6, F-0301 AC-50, F-0101 AC-3b (c104-notice): a workspace of two configured roots, and one of a configured root beside a plain one, each show the workspace notification with its link, severity, source and buttons', async () => {
    const seen: unknown[] = [];
    const windows: string[] = [];
    try {
      for (const [label, roots] of [
        [
          'c104-notice-both',
          {'c104-notice-both-a': true, 'c104-notice-both-b': true},
        ],
        [
          'c104-notice-one',
          {'c104-notice-one-a': true, 'c104-notice-one-b': false},
        ],
      ] as const) {
        const window = await openWorkspaceWindow(
          workspaceWith(label, roots).file,
        );
        windows.push(window);
        await workspaceNoticeShown(window);
        seen.push([
          (await notificationCentre(window)).filter(text =>
            text.startsWith(WORKSPACE_NOTICE_START),
          ),
          await notificationLinks(window, WORKSPACE_NOTICE_START),
          await notificationButtons(window, WORKSPACE_NOTICE_START),
          (await toastFacts(window))
            .filter(each => each.message.startsWith(WORKSPACE_NOTICE_START))
            .map(each => [
              each.source,
              each.severity,
              each.buttons.map(button => button.primary),
            ]),
        ]);
      }
    } finally {
      await closeOpenWindows(windows);
    }
    const shown = [
      [WORKSPACE_NOTICE],
      [{text: 'learn more', href: INTRODUCTION}],
      ['Reopen in Container', "Don't Show Again..."],
      [['Source: Dev Containers', 'info', [true, false]]],
    ];
    deepStrictEqual([seen, windows.filter(isOpen)], [[shown, shown], []]);
  });

  it('F-0402 AC-6, AC-7, F-0301 AC-50 (c104-current): Don’t Show Again... asks with Any Workspace and Current Workspace, and Current Workspace keeps the notification away from that workspace only', async () => {
    const kept = workspaceWith('c104-current', {'c104-current-a': true});
    const other = workspaceWith('c104-other', {'c104-other-a': true});
    const windows: string[] = [];
    let facts: [[boolean, string[]], boolean[][], boolean, boolean];
    try {
      const window = await openWorkspaceWindow(kept.file);
      windows.push(window);
      await workspaceNoticeShown(window);
      await answerNotification(
        window,
        WORKSPACE_NOTICE_START,
        "Don't Show Again...",
      );
      const followUp: [boolean, string[]] = [
        await shownAfterAnswer(window, WORKSPACE_FOLLOW_UP),
        await notificationButtons(window, WORKSPACE_FOLLOW_UP),
      ];
      const primaries = (await toastFacts(window))
        .filter(each => each.message === WORKSPACE_FOLLOW_UP)
        .map(each => each.buttons.map(button => button.primary));
      await answerNotification(
        window,
        WORKSPACE_FOLLOW_UP,
        'Current Workspace',
      );
      await closeWindow(window);
      const again = await openWorkspaceWindow(kept.file);
      windows.push(again);
      const keptShows = await showsWorkspaceNotice(again);
      await closeWindow(again);
      const elsewhere = await openWorkspaceWindow(other.file);
      windows.push(elsewhere);
      const otherShows = await showsWorkspaceNotice(elsewhere);
      await closeWindow(elsewhere);
      facts = [followUp, primaries, keptShows, otherShows];
    } finally {
      await closeOpenWindows(windows);
      await inWindow('local', NOTIFICATION_RESET);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [
        [
          [true, ['Any Workspace', 'Current Workspace']],
          [[true, false]],
          false,
          true,
        ],
        [],
      ],
    );
  });

  it('F-0402 AC-7 (c104-any): Any Workspace keeps the notification away from every workspace and every folder', async () => {
    const first = workspaceWith('c104-any', {'c104-any-a': true});
    const second = workspaceWith('c104-any-second', {
      'c104-any-second-a': true,
    });
    const windows: string[] = [];
    let otherShows: boolean;
    try {
      const window = await openWorkspaceWindow(first.file);
      windows.push(window);
      await workspaceNoticeShown(window);
      await answerNotification(
        window,
        WORKSPACE_NOTICE_START,
        "Don't Show Again...",
      );
      await answerNotification(window, WORKSPACE_FOLLOW_UP, 'Any Workspace');
      await closeWindow(window);
      const elsewhere = await openWorkspaceWindow(second.file);
      windows.push(elsewhere);
      otherShows = await showsWorkspaceNotice(elsewhere);
      await closeWindow(elsewhere);
    } finally {
      await closeOpenWindows(windows);
      await inWindow('local', NOTIFICATION_RESET);
    }
    deepStrictEqual([otherShows, windows.filter(isOpen)], [false, []]);
  });

  it('F-0401 AC-10 (c104-sibling): a saved workspace with one configuration beside its file connects directly, titled as the workspace in its container, with one bind mount of the file’s folder', async () => {
    const workspace = workspaceWith('c104-sibling', {
      'c104-sibling-a': false,
      'c104-sibling-b': false,
    });
    configurationAt(
      workspace.folder,
      '.devcontainer/devcontainer.json',
      'Sibling',
    );
    const window = await openWorkspaceWindow(workspace.file);
    // In its container the window has no folders when its agent starts, so it is named after the workspace file's folder.
    const remote = path.basename(workspace.folder);
    const windows = [remote, window];
    let facts: [string | null, string, number, string[]];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      await connectedToContainer(remote);
      const containers = await devContainersOf(workspace.folder);
      facts = [
        (await windowState(remote)).remoteName,
        withoutAdministratorMark(await windowTitle(remote)),
        containers.length,
        await bindSources(containers[0] ?? ''),
      ];
    } finally {
      await closeOpenWindows(windows);
      await removeContainers(workspace.folder);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [
        [
          'dev-container',
          `[c104-sibling (Workspace) [Dev Container: Sibling${engineSuffix()}]]`,
          1,
          [engineMountSourceOf(workspace.folder)],
        ],
        [],
      ],
    );
  });

  it('c104-siblings, the workspace route’s second shape: two configurations beside the workspace file give the configuration picker, and no container', async () => {
    const workspace = workspaceWith('c104-siblings', {
      'c104-siblings-a': false,
    });
    configurationAt(
      workspace.folder,
      '.devcontainer/one/devcontainer.json',
      'One',
    );
    configurationAt(
      workspace.folder,
      '.devcontainer/two/devcontainer.json',
      'Two',
    );
    const window = await openWorkspaceWindow(workspace.file);
    const windows = [window];
    let facts: [string[], string | null, string[]];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      await waitForQuickPick(window, 180_000);
      const labels = (await quickPickRows(window)).map(
        pickRow => pickRow.label,
      );
      await closeScreen(window);
      facts = [
        labels.filter(label => label === 'One' || label === 'Two').sort(),
        (await windowState(window)).remoteName,
        await devContainersOf(workspace.folder),
      ];
    } finally {
      await closeOpenWindows(windows);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [[['One', 'Two'], null, []], []],
    );
  });

  it('F-0401 AC-9 (c104-untitled): an untitled multi-root workspace gets the modal that asks to save it first, with OK only, and the window stays local', async () => {
    const first = devContainerFolder('c104-untitled-a', {name: 'First'});
    const second = devContainerFolder('c104-untitled-b', {name: 'Second'});
    const window = await openFolderWindow(first);
    let shown: [string, string[], string | null, string[], string[]];
    try {
      await inWindow(window, 'acceptance.agent.addFolder', second);
      await waitFor(
        `window ${window} to become an untitled workspace`,
        async () =>
          (
            await windowState(window).catch(() => undefined)
          )?.workspaceFile?.startsWith('untitled:') === true,
        60_000,
      );
      await startInWindow(window, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, dialog.buttons[0] ?? '');
      shown = [
        dialog.details,
        dialog.buttons,
        (await windowState(window)).remoteName,
        await devContainersOf(first),
        await devContainersOf(second),
      ];
    } finally {
      if (isOpen(window)) {
        await closeContained(window, dontSave).catch(() => undefined);
      }
    }
    deepStrictEqual(
      [shown, isOpen(window)],
      [[SAVE_FIRST, ['OK'], null, [], []], false],
    );
  });

  it('F-0402 AC-15 (c3013-added): a folder added to a folder window makes an untitled workspace whose notification has the folder wording with the repository sentence, for one configured root and for two; Current Folder keeps it from that workspace only; two plain roots show nothing', async () => {
    const windows: string[] = [];
    let facts: [
      string[],
      NotificationLink[],
      string[],
      string[],
      [boolean, string[]],
      boolean,
      boolean,
      boolean,
      string[],
    ];
    try {
      const onePlain = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'c3013-added-one-a',
      );
      mkdirSync(onePlain, {recursive: true});
      const single = await addedTo(
        'c3013-one',
        onePlain,
        devContainerFolder('c3013-added-one-b'),
      );
      windows.push(single.window);
      const singleLinks = await notificationLinks(
        single.window,
        ADDED_NOTICE_START,
      );
      const singleButtons = await notificationButtons(
        single.window,
        ADDED_NOTICE_START,
      );
      await closeWindow(single.window).catch(() => undefined);

      const both = await addedTo(
        'c3013-both',
        devContainerFolder('c3013-added-both-a'),
        devContainerFolder('c3013-added-both-b'),
        FOLDER_NOTICE_START,
      );
      windows.push(both.window);
      await answerNotification(
        both.window,
        ADDED_NOTICE_START,
        "Don't Show Again...",
      );
      const followUp: [boolean, string[]] = [
        await shownAfterAnswer(both.window, FOLDER_FOLLOW_UP),
        await notificationButtons(both.window, FOLDER_FOLLOW_UP),
      ];
      await answerNotification(both.window, FOLDER_FOLLOW_UP, 'Current Folder');
      await reloadWindow(both.window);
      await waitFor(
        `window ${both.window} to become an untitled workspace again`,
        async () =>
          (
            await windowState(both.window).catch(() => undefined)
          )?.workspaceFile?.startsWith('untitled:') === true,
        60_000,
      );
      const afterReload = await waitFor(
        `the added-folder notification in window ${both.window}`,
        async () =>
          (await notificationCentre(both.window)).some(text =>
            text.startsWith(ADDED_NOTICE_START),
          ),
        20_000,
      ).then(
        () => true,
        () => false,
      );
      await closeWindow(both.window).catch(() => undefined);

      const rootA = await openFolderWindow(
        devContainerFolder('c3013-added-both-a'),
      );
      windows.push(rootA);
      const rootAShows = await showsNotice(rootA);
      await closeWindow(rootA).catch(() => undefined);
      const rootB = await openFolderWindow(
        devContainerFolder('c3013-added-both-b'),
      );
      windows.push(rootB);
      const rootBShows = await showsNotice(rootB);
      await closeWindow(rootB).catch(() => undefined);

      const nonePlainA = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'c3013-added-none-a',
      );
      mkdirSync(nonePlainA, {recursive: true});
      const nonePlainB = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'c3013-added-none-b',
      );
      mkdirSync(nonePlainB, {recursive: true});
      const plain = await addedTo('c3013-none', nonePlainA, nonePlainB);
      windows.push(plain.window);
      await closeWindow(plain.window).catch(() => undefined);

      facts = [
        single.added,
        singleLinks,
        singleButtons,
        both.added,
        followUp,
        afterReload,
        rootAShows,
        rootBShows,
        plain.added,
      ];
    } finally {
      for (const window of windows) {
        if (isOpen(window)) {
          await closeContained(window, dontSave).catch(() => undefined);
        }
      }
      await inWindow('local', NOTIFICATION_RESET);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [
        [
          [ADDED_NOTICE],
          [
            {
              text: 'Dev Container configuration',
              href: 'command:remote-containers.openDevContainerFile',
            },
            {text: 'learn more', href: INTRODUCTION},
          ],
          ['Reopen in Container', "Don't Show Again..."],
          [ADDED_NOTICE],
          [true, ['Any Folder', 'Current Folder']],
          false,
          true,
          true,
          [],
        ],
        [],
      ],
    );
  });

  it('F-0404 AC-28 (c104-ws-cancel-part): a saved workspace with a folder that resolves outside its root asks the S363 dialog with the S185 detail, and Cancel leaves the window unchanged, with no container', async () => {
    const label = 'c104-ws-cancel';
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(path.join(folder, `${label}-a`), {recursive: true});
    const file = path.join(folder, `${label}.code-workspace`);
    writeFileSync(
      file,
      JSON.stringify({
        folders: [{path: `${label}-a`}, {path: `../${label}-out`}],
      }),
    );
    const window = await openWorkspaceWindow(file);
    let shown: [string, string[], string | null, string[]];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, 'Cancel');
      shown = [
        dialog.details,
        dialog.buttons,
        (await windowState(window)).remoteName,
        await devContainersOf(folder),
      ];
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
    deepStrictEqual(shown, [
      `The workspace could fail to open in a container: Folder '${editorFolderOf(path.join(variable('HARNESS_RUN_FOLDER'), `${label}-out`))}' is not a subfolder of shared root folder '${editorFolderOf(folder)}'.`,
      coreButtons(['Cancel', 'Continue']),
      null,
      [],
    ]);
  });

  it('F-0404 AC-28 (c104-ws-continue-part): the same dialog answered with Continue opens the container on the shared root alone: one bind mount of the root, the offending folder an empty, unmounted root', async () => {
    const label = 'c104-ws-continue';
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(path.join(folder, `${label}-a`), {recursive: true});
    configurationAt(folder, '.devcontainer/devcontainer.json', 'Continue');
    const file = path.join(folder, `${label}.code-workspace`);
    writeFileSync(
      file,
      JSON.stringify({
        folders: [{path: `${label}-a`}, {path: `../${label}-out`}],
      }),
    );
    const window = await openWorkspaceWindow(file);
    const remote = label;
    let shown: [string, string, number, string[], string[]];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, 'Continue');
      await connectedToContainer(remote);
      const containers = await devContainersOf(folder);
      shown = [
        dialog.details,
        withoutAdministratorMark(await windowTitle(remote)),
        containers.length,
        await bindSources(containers[0] ?? ''),
        (await windowState(remote)).folders
          .map(folderUri => decodeURIComponent(new URL(folderUri).pathname))
          .sort(),
      ];
    } finally {
      await closeWindow(remote).catch(() => undefined);
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
    deepStrictEqual(shown, [
      `The workspace could fail to open in a container: Folder '${editorFolderOf(path.join(variable('HARNESS_RUN_FOLDER'), `${label}-out`))}' is not a subfolder of shared root folder '${editorFolderOf(folder)}'.`,
      `[${label} (Workspace) [Dev Container: Continue${engineSuffix()}]]`,
      1,
      [engineMountSourceOf(folder)],
      [`/workspaces/${label}-out`, `/workspaces/${label}/${label}-a`],
    ]);
  });

  it('F-0404 AC-23 (c104-addfiles): an untitled workspace of two roots, one already configured, gets the save-first modal from the add-configuration command, and stays local', async () => {
    const first = devContainerFolder('c104-addfiles-a', {name: 'Configured'});
    const second = path.join(variable('HARNESS_RUN_FOLDER'), 'c104-addfiles-b');
    rmSync(second, {recursive: true, force: true});
    mkdirSync(second, {recursive: true});
    const window = await openFolderWindow(first);
    let shown: [string, string[], string | null, string[], string[]];
    try {
      await inWindow(window, 'acceptance.agent.addFolder', second);
      await waitFor(
        `window ${window} to become an untitled workspace`,
        async () =>
          (
            await windowState(window).catch(() => undefined)
          )?.workspaceFile?.startsWith('untitled:') === true,
        60_000,
      );
      await startInWindow(window, 'remote-containers.createDevContainerFile');
      const dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, dialog.buttons[0] ?? '');
      shown = [
        dialog.details,
        dialog.buttons,
        (await windowState(window)).remoteName,
        await devContainersOf(first),
        await devContainersOf(second),
      ];
    } finally {
      if (isOpen(window)) {
        await closeContained(window, dontSave).catch(() => undefined);
      }
    }
    deepStrictEqual(shown, [SAVE_FIRST, ['OK'], null, [], []]);
  });

  it('F-0404 AC-28 (c104-trust-first-part): Reopen of an already-open saved workspace with a failing entry shows the S363 dialog naming the first problem, and Cancel leaves the window unchanged', async () => {
    const label = 'c104-trust-first';
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(path.join(folder, `${label}-a`), {recursive: true});
    const file = path.join(folder, `${label}.code-workspace`);
    writeFileSync(
      file,
      JSON.stringify({
        folders: [{path: '/abs/elsewhere'}, {path: `${label}-a`}],
      }),
    );
    const window = await openWorkspaceWindow(file);
    let shown: [string, string[], string | null, string[]];
    try {
      await startInWindow(window, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, 'Cancel');
      shown = [
        dialog.details,
        dialog.buttons,
        (await windowState(window)).remoteName,
        await devContainersOf(folder),
      ];
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
    deepStrictEqual(shown, [
      "The workspace could fail to open in a container: Workspace contains an absolute folder path '/abs/elsewhere'.",
      coreButtons(['Cancel', 'Continue']),
      null,
      [],
    ]);
  });

  it('F-0404 AC-31 (c104-virtual-orders-part): Reopen of a saved workspace of a virtual folder and a local sub-folder shows the S363 dialog naming the virtual folder, with either order in the file', async () => {
    const seen: Array<[string, string[], string | null]> = [];
    for (const virtualFirst of [true, false]) {
      const label = `c104-virtual-orders-${virtualFirst ? 'virtual' : 'local'}`;
      const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
      rmSync(folder, {recursive: true, force: true});
      mkdirSync(path.join(folder, `${label}-a`), {recursive: true});
      const file = path.join(folder, `${label}.code-workspace`);
      writeFileSync(
        file,
        JSON.stringify({
          folders: [
            ...(virtualFirst ? [{uri: 'memfs:/'}] : []),
            {path: `${label}-a`},
            ...(virtualFirst ? [] : [{uri: 'memfs:/'}]),
          ],
        }),
      );
      const window = virtualFirst
        ? await openMemoryWindow(file)
        : await openWorkspaceWindow(file);
      try {
        await startInWindow(window, 'remote-containers.reopenInContainer');
        const dialog = await waitForDialog(window, 60_000);
        await answerDialog(window, 'Cancel');
        seen.push([
          dialog.details,
          dialog.buttons,
          (await windowState(window)).remoteName,
        ]);
      } finally {
        await closeWindow(window).catch(() => undefined);
      }
    }
    const shown: [string, string[], string | null] = [
      "The workspace could fail to open in a container: Workspace contains folder 'memfs:/' not on the local file system.",
      coreButtons(['Cancel', 'Continue']),
      null,
    ];
    deepStrictEqual(seen, [shown, shown]);
  });
});

/** Runs Open Workspace in Container in window `name` without waiting for it, which a reload would end unanswered. */
function startOpenWorkspace(name: string): Promise<void> {
  const running = inWindow(name, 'remote-containers.openWorkspace');
  running.catch(() => undefined);
  return running;
}

describe('Open Workspace in Container (card #3256)', function () {
  this.timeout(900_000);

  it('F-0404 AC-1, AC-15 (c3256-dialog): the command opens a file dialog at the window’s first folder, placeholder, buttons and all, with nothing picked, also when the window shows the workspace that would be picked', async () => {
    const workspace = workspaceWith('c3256-dialog', {'c3256-dialog-a': false});
    const window = await openWorkspaceWindow(workspace.file);
    const windows = [window];
    let facts: [boolean | string, string, string[], string[]];
    try {
      void startOpenWorkspace(window);
      await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
      const start = path.join(workspace.folder, 'c3256-dialog-a');
      await waitFor(
        'the dialog to show the first folder',
        async () => sameFolder((await folderDialogFacts(window)).value, start),
        20_000,
      ).catch(() => undefined);
      const shown = await folderDialogFacts(window);
      facts = [
        sameFolder(shown.value, start) ? true : shown.value,
        shown.placeholder,
        shown.buttons,
        shown.titleButtons,
      ];
      await pressEscape(window);
    } finally {
      await closeOpenWindows(windows);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [[true, 'Folder path', ['Open'], ['Hide dot files']], []],
    );
  });

  it('F-0404 AC-2, AC-3 (c3256-connect): picking a saved workspace whose shared root has a configuration reloads the window into one dev container, titled as the workspace, with the shared root as its one bind mount', async () => {
    const workspace = workspaceWith('c3256-connect', {
      'c3256-connect-a': false,
      'c3256-connect-b': false,
    });
    configurationAt(
      workspace.folder,
      '.devcontainer/devcontainer.json',
      'Opened',
    );
    const window = await openFolderWindow(
      devContainerFolder('c3256-connect-from'),
    );
    // In its container the window has no folders when its agent starts, so it is named after the workspace file's folder.
    const remote = path.basename(workspace.folder);
    const windows = [remote, window];
    let facts: [string | null, string, number, string[]];
    try {
      void startOpenWorkspace(window);
      await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
      await answerFileDialog(window, workspace.file);
      await connectedToContainer(remote);
      const containers = await devContainersOf(workspace.folder);
      facts = [
        (await windowState(remote)).remoteName,
        withoutAdministratorMark(await windowTitle(remote)),
        containers.length,
        await bindSources(containers[0] ?? ''),
      ];
    } finally {
      await closeOpenWindows(windows);
      await removeContainers(workspace.folder);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [
        [
          'dev-container',
          `[c3256-connect (Workspace) [Dev Container: Opened${engineSuffix()}]]`,
          1,
          [engineMountSourceOf(workspace.folder)],
        ],
        [],
      ],
    );
  });

  it('F-0404 AC-20 (c3256-no-configuration): a workspace file whose shared root has no configuration opens the Add Dev Container Configuration Files pick, and Escape leaves the window local and unchanged', async () => {
    const workspace = workspaceWith('c3256-none', {'c3256-none-a': false});
    const window = await openFolderWindow(
      devContainerFolder('c3256-none-from'),
    );
    const windows = [window];
    let facts: [string | undefined, string | null, boolean];
    try {
      const title = await windowTitle(window);
      void startOpenWorkspace(window);
      await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
      await answerFileDialog(window, workspace.file);
      await waitForQuickPick(window, 180_000);
      const pick = await quickPickFacts(window);
      await pressEscape(window);
      facts = [
        pick?.title,
        (await windowState(window)).remoteName,
        (await windowTitle(window)) === title,
      ];
    } finally {
      await closeOpenWindows(windows);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [[WHERE.title, null, true], []],
    );
  });

  it('F-0404 AC-29 (c3256-no-docker-first): with a docker that does not exist the engine dialog shows and no file dialog opens', async () => {
    const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'c3256-no-docker');
    await setUserSetting('dev.containers.dockerPath', bogus);
    const window = await openFolderWindow(
      devContainerFolder('c3256-docker-from'),
    );
    const windows = [window];
    let facts: [string, boolean];
    try {
      void startOpenWorkspace(window);
      const shown = await waitForDialog(window, 60_000);
      await answerDialog(window, 'Cancel');
      facts = [shown.message, await folderDialogOpen(window)];
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await closeOpenWindows(windows);
    }
    deepStrictEqual(
      [facts, windows.filter(isOpen)],
      [[missingDockerReading(bogus).message, false], []],
    );
  });
});

/** Core's question before a window that holds an untitled workspace is replaced, as the window shows it. */
const SAVE_PROMPT = [
  'Do you want to save your workspace configuration as a file?',
  'Save your workspace if you plan to open it again.',
  coreButtons(["Don't Save", 'Cancel', 'Save']),
];

/** What the title, the remote and the dialog of an untitled workspace window read when nothing has changed it. */
interface Unchanged {
  title: string;
  dialog: string | undefined;
  notifications: string[];
  windows: number;
  containers: number;
}

/** Runs the command in the untitled workspace window `window` and picks the workspace file `file`. */
async function pickFromUntitled(window: string, file: string): Promise<void> {
  void startOpenWorkspace(window);
  await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
  await answerFileDialog(window, file);
}

/** Reads core's save prompt of window `name`, with the title and the remote the window has while it is asked. */
async function readSavePrompt(
  name: string,
): Promise<[Array<string | string[]>, string, string | null]> {
  const asked = await waitForDialog(name, 120_000);
  return [
    [asked.message, asked.details, [...asked.buttons]],
    withoutAdministratorMark(await windowTitle(name)),
    (await windowState(name)).remoteName,
  ];
}

/** What window `name` reads once the prompt was dismissed, for the folders `folder` and the window count `windows`. */
async function readUnchanged(
  name: string,
  folder: string,
  windows: number,
): Promise<Unchanged> {
  await new Promise(resolve => setTimeout(resolve, 5000));
  return {
    title: withoutAdministratorMark(await windowTitle(name)),
    dialog: (await dialogOf(name))?.message,
    notifications: await notificationCentre(name),
    windows: openWindowNames().length - windows,
    containers: (await devContainersOf(folder)).length,
  };
}

describe('Open Workspace in Container from an untitled workspace (card #5160)', function () {
  this.timeout(900_000);

  it('F-0404 AC-14 (c3256-untitled-browse): in an untitled workspace the command opens the ordinary file browser with no workspace file to pick, and no S415', async () => {
    const base = path.join(variable('HARNESS_RUN_FOLDER'), 'c3256-browse');
    rmSync(base, {recursive: true, force: true});
    mkdirSync(path.join(base, 'c3256-browse-a'), {recursive: true});
    mkdirSync(path.join(base, 'c3256-browse-b'), {recursive: true});
    writeFileSync(path.join(base, 'c3256-browse-a', 'notes.txt'), 'notes');
    const windows: string[] = [];
    let facts: [boolean, boolean, string, number];
    try {
      const window = await openUntitledWorkspace(
        path.join(base, 'c3256-browse-a'),
        [path.join(base, 'c3256-browse-b')],
        name => windows.push(name),
      );
      void startOpenWorkspace(window);
      await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
      const shown = await folderDialogFacts(window);
      await pressEscape(window);
      await new Promise(resolve => setTimeout(resolve, 3000));
      facts = [
        shown.rows.some(
          entry =>
            entry.endsWith('.code-workspace') || entry.includes('notes.txt'),
        ),
        (await dialogOf(window)) === undefined,
        withoutAdministratorMark(await windowTitle(window)),
        (await windowState(window)).folders.length,
      ];
    } finally {
      await closeUntitled(windows);
    }
    deepStrictEqual(facts, [false, true, '[Untitled (Workspace)]', 2]);
  });

  it('F-0404 AC-14, AC-34 (c3256-untitled-local): the pick of a saved workspace file in the untitled window works, the folder check comes first, then core’s save prompt before the window is replaced; Cancel and Escape leave the untitled workspace as it was, and Save writes its folders to the chosen file and connects the same window', async () => {
    const label = 'c3256-untitled-local';
    const base = path.join(variable('HARNESS_RUN_FOLDER'), `${label}-base`);
    const first = path.join(base, 'first');
    const second = path.join(base, 'second');
    mkdirSync(first, {recursive: true});
    mkdirSync(second, {recursive: true});
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(path.join(folder, `${label}-a`), {recursive: true});
    configurationAt(folder, '.devcontainer/devcontainer.json', 'Untitled');
    const file = path.join(folder, `${label}.code-workspace`);
    writeFileSync(
      file,
      JSON.stringify({
        folders: [{path: `${label}-a`}, {path: `../${label}-out`}],
      }),
    );
    const saved = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c3256-untitled-saved.code-workspace',
    );
    rmSync(saved, {force: true});
    const windows: string[] = [];
    let seen: [
      string[],
      Array<[Array<string | string[]>, string, string | null]>,
      Unchanged[],
      [string | null, number, string[], number],
    ];
    try {
      const window = await openUntitledWorkspace(first, [second], name =>
        windows.push(name),
      );
      const before = openWindowNames().length;
      const checks: string[] = [];
      const prompts: Array<[Array<string | string[]>, string, string | null]> =
        [];
      const unchanged: Unchanged[] = [];
      for (const answer of ['Cancel', 'Escape']) {
        await pickFromUntitled(window, file);
        checks.push((await waitForDialog(window, 60_000)).details);
        await answerDialog(window, 'Continue');
        prompts.push(await readSavePrompt(window));
        if (answer === 'Cancel') {
          await answerDialog(window, 'Cancel');
        } else {
          await pressEscape(window);
        }
        unchanged.push(await readUnchanged(window, folder, before));
      }
      await pickFromUntitled(window, file);
      checks.push((await waitForDialog(window, 60_000)).details);
      await answerDialog(window, 'Continue');
      prompts.push(await readSavePrompt(window));
      await answerDialog(window, 'Save');
      await waitFor(
        'core’s save dialog',
        () => folderDialogOpen(window),
        60_000,
      );
      await answerFileDialog(window, saved);
      const remote = path.basename(folder);
      windows.push(remote);
      await connectedToContainer(remote);
      const listed = (
        JSON.parse(readFileSync(saved, 'utf8')) as {
          folders: Array<{path?: string; uri?: string}>;
        }
      ).folders
        .map(each => savedFolder(saved, each))
        .sort();
      seen = [
        checks,
        prompts,
        unchanged,
        [
          (await windowState(remote)).remoteName,
          openWindowNames().length - before,
          listed,
          (await devContainersOf(folder)).length,
        ],
      ];
    } finally {
      await closeUntitled(windows);
      await removeContainers(folder);
    }
    const check = `The workspace could fail to open in a container: Folder '${editorFolderOf(path.join(variable('HARNESS_RUN_FOLDER'), `${label}-out`))}' is not a subfolder of shared root folder '${editorFolderOf(folder)}'.`;
    const prompt = [SAVE_PROMPT, '[Untitled (Workspace)]', null];
    const kept = {
      title: '[Untitled (Workspace)]',
      dialog: undefined,
      notifications: [],
      windows: 0,
      containers: 0,
    };
    deepStrictEqual(seen, [
      [check, check, check],
      [prompt, prompt, prompt],
      [kept, kept],
      ['dev-container', 0, [first, second].sort(), 1],
    ]);
  });

  it('F-0404 AC-34 (c3256-untitled-virtual): in an untitled workspace of virtual folders only, core’s save prompt comes before the window is replaced, and Don’t Save connects the same window', async () => {
    const workspace = workspaceWith('c3256-virtual', {
      'c3256-virtual-a': false,
    });
    configurationAt(
      workspace.folder,
      '.devcontainer/devcontainer.json',
      'Virtual',
    );
    const windows: string[] = [];
    let seen: [
      [Array<string | string[]>, string, string | null],
      number,
      number,
    ];
    try {
      const window = await openUntitledWorkspace(
        undefined,
        ['memfs:/second'],
        name => windows.push(name),
      );
      const before = openWindowNames().length;
      await pickFromUntitled(window, workspace.file);
      const prompt = await readSavePrompt(window);
      await dontSave(window);
      const remote = path.basename(workspace.folder);
      windows.push(remote);
      await connectedToContainer(remote);
      seen = [
        prompt,
        (await devContainersOf(workspace.folder)).length,
        openWindowNames().length - before,
      ];
    } finally {
      await closeUntitled(windows);
      await removeContainers(workspace.folder);
    }
    deepStrictEqual(seen, [
      [SAVE_PROMPT, '[Untitled (Workspace)]', null],
      1,
      0,
    ]);
  });

  it('F-0404 AC-34 (c3256-untitled-no-prompt): with window.confirmSaveUntitledWorkspace false no save prompt appears and the window connects', async () => {
    const workspace = workspaceWith('c3256-no-prompt', {
      'c3256-no-prompt-a': false,
    });
    configurationAt(
      workspace.folder,
      '.devcontainer/devcontainer.json',
      'Quiet',
    );
    const base = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c3256-no-prompt-base',
    );
    mkdirSync(path.join(base, 'first'), {recursive: true});
    mkdirSync(path.join(base, 'second'), {recursive: true});
    const windows: string[] = [];
    const asked: string[] = [];
    let seen: [number, string | null];
    await setUserSetting('window.confirmSaveUntitledWorkspace', false);
    try {
      const window = await openUntitledWorkspace(
        path.join(base, 'first'),
        [path.join(base, 'second')],
        name => windows.push(name),
      );
      await pickFromUntitled(window, workspace.file);
      const remote = path.basename(workspace.folder);
      windows.push(remote);
      await waitFor(
        'the connect',
        async () => {
          const shown = await dialogOf(window).catch(() => undefined);
          if (shown !== undefined) {
            asked.push(shown.message);
          }
          return (
            (await windowState(remote).catch(() => undefined))?.remoteName ===
              'dev-container' &&
            (await devContainersOf(workspace.folder)).length === 1
          );
        },
        600_000,
      );
      seen = [
        (await devContainersOf(workspace.folder)).length,
        (await windowState(remote)).remoteName,
      ];
    } finally {
      await setUserSetting('window.confirmSaveUntitledWorkspace', undefined);
      await closeUntitled(windows);
      await removeContainers(workspace.folder);
    }
    deepStrictEqual([asked, seen], [[], [1, 'dev-container']]);
  });
});

/** Ends each window of an untitled-workspace row, answering the save question of one that still holds its workspace. */
async function closeUntitled(windows: readonly string[]): Promise<void> {
  for (const window of windows) {
    if (isOpen(window)) {
      await closeContained(window, dontSave).catch(() => undefined);
    }
  }
}
