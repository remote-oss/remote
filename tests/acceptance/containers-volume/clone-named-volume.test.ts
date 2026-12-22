import {deepStrictEqual, strictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  inWindow,
  isTrusted,
  startInWindow,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  closeStrayWindows,
  openFolderWindow,
  openMemoryWindow,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {setWorkspaceTrust} from '../windows/trust-setting.ts';
import {
  acceptQuickPick,
  answerDialog,
  answerFileDialog,
  answerInputBox,
  cancelFolderDialog,
  chooseQuickPickItem,
  detailedQuickPickRows,
  folderDialogOpen,
  hasStatusItem,
  inputBoxOf,
  notifications,
  pageCount,
  pressEscape,
  primaryButtonOf,
  quickPickFacts,
  quickPickOf,
  statusBarText,
  toastDetails,
  windowTitle,
  typeInQuickPick,
  withoutAdministratorMark,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {type Sampled, sampledWindow} from './volume-clones.ts';
import {
  containerLabels,
  containersWith,
  createVolume,
  docker,
  type Labels,
  reloadedName,
  removeContainers,
  removeVolume,
  volumeLabels,
} from './volume-docker.ts';
import {createdAtOf} from '../../../packages/remote-containers/src/volumes/volume-name-rules.ts';

const execFileAsync = promisify(execFile);

/** The repository a new volume is cloned with: public, with a `.devcontainer/devcontainer.json`. */
const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';

/** A second repository with its own configuration, for a second folder in one volume. */
const SECOND = 'https://github.com/microsoft/vscode-remote-try-python';

/** The trust confirmation's message, owned by F-0106 and shared with F-0701. */
const TRUST =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The standard hint VS Code core appends to an input box's message. */
const HINT = "(Press 'Enter' to confirm or 'Escape' to cancel)";

/** The prompt of the volume-name box, S167. */
const VOLUME_NAME_PROMPT = 'Enter the volume name.';

/** The live message of a volume name under two characters, S397. */
const SHORT_NAME_MESSAGE =
  'Volume names should be at least two characters and the first character must be alphanumeric.';

/** The live message of a volume name of two characters or more that breaks the character rule, S248. */
const COMBINED_NAME_MESSAGE =
  'Only [a-zA-Z0-9_.-] are allowed and the first character must be alphanumeric.';

/** The buttons of the failure dialogs of a clone or a setup that failed after the window reloaded, sorted. */
const FAILURE_BUTTONS = [
  'Close Remote',
  'Edit devcontainer.json in Recovery Container',
  'More Actions...',
  'Retry',
].toSorted();

/** What an attempt that ended silently leaves: no volume, no container, no dialog, no notification, a local window. */
const SILENT_END = {
  volume: 'absent',
  containers: [],
  dialog: 'none',
  notifications: [],
  remoteName: null,
};

/** The prompt of the folder-name box, S166. */
const FOLDER_NAME_PROMPT = 'Enter the target folder name.';

/** A named volume of the daemon, by its name and creation date. */
interface NamedVolume {
  name: string;
  created: string;
}

/** The volumes carrying the repository label and the named mark, by name and creation date. */
async function namedVolumes(): Promise<NamedVolume[]> {
  const stdout = await docker(
    'volume',
    'ls',
    '-q',
    '--filter',
    'label=vsch.local.repository',
    '--filter',
    'label=vsch.local.repository.unique=false',
  );
  if (stdout === '') {
    return [];
  }
  const names = stdout.split('\n');
  const detailed = await docker(
    'volume',
    'inspect',
    '--format',
    '{{.Name}}|{{.CreatedAt}}',
    ...names,
  );
  return detailed.split('\n').map(line => {
    const [name, created] = line.split('|');
    return {name: String(name), created: String(created)};
  });
}

/** The creation time Docker holds for the volume `name`. */
function createdAtOfVolume(name: string): Promise<string> {
  return docker('volume', 'inspect', '--format', '{{.CreatedAt}}', name);
}

/** What the window of `name` showed beside its connecting toast while it reloaded: the toast's toolbars, and whether the Restricted Mode item was ever there. */
interface SampledChrome {
  toolbars: string[];
  restricted: boolean;
}

/** Samples window `name` every 80 ms for the toolbar of the connecting toast and the Restricted Mode item, until the returned function is called. */
function sampledChrome(name: string): () => Promise<SampledChrome> {
  const toolbars = new Set<string>();
  const watch = {done: false, restricted: false};
  const sampling = (async () => {
    while (!watch.done) {
      for (const toast of await toastDetails(name).catch(() => [])) {
        if (toast.message.startsWith('Connecting to Dev Container')) {
          toolbars.add(JSON.stringify(toast.toolbar));
        }
      }
      watch.restricted =
        watch.restricted ||
        (await hasStatusItem(name, 'status.workspaceTrust').catch(() => false));
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  return async () => {
    watch.done = true;
    await sampling;
    return {toolbars: [...toolbars].sort(), restricted: watch.restricted};
  };
}

/** What the command showed from its volume pick until the container was reached, and the folder it was given. */
interface ClonedThrough {
  /** The placeholder of the volume pick. */
  placeholder: string;
  /** The folder box's prefilled value, which Enter accepted. */
  folder: string;
  /** Whether the Restricted Mode item showed in the window with the folder box open. */
  restrictedBefore: boolean;
  sampled: Sampled;
  chrome: SampledChrome;
}

/**
 * Runs the command in `window` to the folder box with a new volume `volume` for REPOSITORY, presses Enter there, and
 * samples the window that takes its folder's name as its title, until it is connected to the container.
 */
async function cloneThroughFolderBox(
  window: string,
  volume: string,
): Promise<ClonedThrough> {
  await start(window);
  await pickSource(window, REPOSITORY);
  const pick = await volumePick(window);
  await acceptQuickPick(window);
  await boxOf(window, VOLUME_NAME_PROMPT);
  await typeInBox(window, volume);
  await acceptQuickPick(window);
  const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
  const restrictedBefore = await hasStatusItem(window, 'status.workspaceTrust');
  await answerInputBox(window, folderBox.value);
  // The window takes its folder's name as its title as Enter is pressed (AC-11), so the samplers, which ask the page
  // of that name, start only now: before it they would poll the pages for a window that is not there.
  const stopSampling = sampledWindow('vscode-remote-try-node');
  const stopChrome = sampledChrome('vscode-remote-try-node');
  await connectedToContainer('vscode-remote-try-node', 900_000);
  return {
    placeholder: pick.placeholder,
    folder: folderBox.value,
    restrictedBefore,
    sampled: await stopSampling(),
    chrome: await stopChrome(),
  };
}

/** Has `win` start the named-volume command, settling the trust confirmation the first time. */
let trustSettled = false;
/** Runs the command in `window`; the first window settles the trust confirmation, which the run remembers. */
async function start(window: string): Promise<void> {
  await startInWindow(window, 'remote-containers.openRepositoryInVolume');
  if (trustSettled) {
    return;
  }
  try {
    const dialog = await waitForDialog(window);
    strictEqual(dialog.message, TRUST);
    await answerDialog(window, 'Got It');
  } catch (caught) {
    if (!(caught instanceof Error && caught.message.includes('timed out'))) {
      throw caught;
    }
  }
  trustSettled = true;
}

/** Types `url` into the repository-source pick, whose exact match accepts the typed source. */
async function pickSource(window: string, url: string): Promise<void> {
  await waitFor(
    `the source pick of window ${window}`,
    async () =>
      (await quickPickOf(window))?.placeholder ===
      'Provide repository URL or pick a repository source.',
    60_000,
  );
  await typeInQuickPick(window, url);
  await acceptQuickPick(window);
}

/** Waits for the volume pick of `win`, by its own S318 placeholder, so that a closing source pick is never read; gives it. */
async function volumePick(window: string): Promise<{
  placeholder: string;
  rows: Awaited<ReturnType<typeof detailedQuickPickRows>>;
}> {
  await waitFor(
    `the volume pick of window ${window}`,
    async () =>
      (await quickPickOf(window))?.placeholder ===
      'Select the volume for the cloned repository',
    60_000,
  );
  const shown = await waitForQuickPick(window, 10_000);
  return {
    placeholder: shown.placeholder,
    rows: await detailedQuickPickRows(window),
  };
}

/** The message of the input box open in `win`, without the standard hint core appends. */
async function liveMessageOf(window: string): Promise<string> {
  const shown = await inputBoxOf(window);
  return shown === undefined ? '' : shown.message.replace(HINT, '').trim();
}

/** The value the input box open in `win` holds, or undefined when no box is open. */
async function boxValueOf(window: string): Promise<string | undefined> {
  const shown = await inputBoxOf(window);
  return shown === undefined ? undefined : shown.value;
}

/** Waits for the input box of `window` to open and gives its value and message, without the hint; with `prompt`, waits for the box that shows it, so a closing box is never read. */
async function boxOf(
  window: string,
  prompt?: string,
): Promise<{value: string; message: string}> {
  if (prompt !== undefined) {
    await waitFor(
      `the ${prompt} box of window ${window}`,
      async () => (await liveMessageOf(window)) === prompt,
      60_000,
    );
  }
  await waitFor(
    `the input box of window ${window} to open`,
    async () => {
      const value = await boxValueOf(window);
      return value !== undefined && value !== '';
    },
    60_000,
  );
  const shown = await inputBoxOf(window);
  if (shown === undefined) {
    throw new Error(`the input box of window ${window} closed`);
  }
  return {value: shown.value, message: shown.message.replace(HINT, '').trim()};
}

/** Types `text` into the input box open in `window`, replacing its value, and leaves the box open. */
async function typeInBox(window: string, text: string): Promise<void> {
  await typeInQuickPick(window, text);
}

/**
 * Types `text` into the volume-name box of `window`, waits for its live `message`, presses Enter and reads the box
 * again: the text, the message and the value, with the box still open, since Enter has no effect on a refused name.
 */
async function refusedName(
  window: string,
  text: string,
  message: string,
): Promise<[string, string, string | undefined]> {
  await typeInBox(window, text);
  await waitFor(
    `the live message of ${JSON.stringify(text)}`,
    async () => (await liveMessageOf(window)) === message,
    10_000,
  );
  await acceptQuickPick(window);
  await new Promise(resolve => setTimeout(resolve, 1_500));
  if ((await inputBoxOf(window)) === undefined) {
    throw new Error(
      `Enter closed the volume-name box on ${JSON.stringify(text)}; the windows are ${JSON.stringify(windowNames())}`,
    );
  }
  return [text, await liveMessageOf(window), await boxValueOf(window)];
}

/** The window that holds an untitled workspace, and what core asks about saving it once the command's folder name is accepted. */
interface SaveQuestion {
  window: string;
  folder: string;
  titleBefore: string;
  dialog: Awaited<ReturnType<typeof waitForDialog>>;
}

/**
 * Opens a window with an untitled workspace (a folder added to the memory window) and takes the command to the folder
 * box with a new volume `volume`, accepts the folder name, and gives core's question about saving the workspace.
 */
async function reachSaveQuestion(volume: string): Promise<SaveQuestion> {
  const window = await openMemoryWindow();
  const folder = mkdtempSync(join(tmpdir(), `${volume}-`));
  await inWindow(window, 'acceptance.agent.addFolder', folder);
  await waitFor(
    `window ${window} to hold an untitled workspace`,
    async () =>
      (
        await windowState(window).catch(() => undefined)
      )?.workspaceFile?.startsWith('untitled:') === true,
    60_000,
  );
  await waitFor(
    `window ${window} to be titled Untitled (Workspace)`,
    async () =>
      (await windowTitle(window).catch(() => '')).includes(
        'Untitled (Workspace)',
      ),
    60_000,
  );
  const titleBefore = withoutAdministratorMark(await windowTitle(window));
  await start(window);
  await pickSource(window, REPOSITORY);
  await volumePick(window);
  await acceptQuickPick(window);
  await boxOf(window, VOLUME_NAME_PROMPT);
  await typeInBox(window, volume);
  await acceptQuickPick(window);
  const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
  await answerInputBox(window, folderBox.value);
  return {
    window,
    folder,
    titleBefore,
    dialog: await waitForDialog(window, 60_000),
  };
}

/** What the window of an untitled workspace shows after the save question ended without a reload. */
interface UntouchedWindow {
  remoteName: string | null;
  title: string;
  toasts: string[];
  dialog: string;
  volume: string;
  containers: string[];
}

/** The window of an untitled workspace as the row reads it after the question ended with no reload: as it was. */
function untouched(titleBefore: string): UntouchedWindow {
  return {
    remoteName: null,
    title: titleBefore,
    toasts: [],
    dialog: 'none',
    volume: 'absent',
    containers: [],
  };
}

/** How long the window stays quiet before it is read: a reload that came late, as the one after a cancelled question would, shows in it. */
const QUIET_MILLISECONDS = 8_000;

/** Reads the window `window` against `untouched`: local, with no toast or dialog and no volume or container of `volume`. */
async function untouchedAfter(
  window: string,
  volume: string,
): Promise<UntouchedWindow> {
  await waitFor(
    'the window to stay local',
    async () => (await windowState(window)).remoteName === null,
    10_000,
  );
  await new Promise(resolve => setTimeout(resolve, QUIET_MILLISECONDS));
  return {
    remoteName: (await windowState(window)).remoteName,
    title: withoutAdministratorMark(await windowTitle(window)),
    toasts: await notifications(window),
    dialog: await waitForDialog(window, 2_000).then(
      () => 'shown',
      () => 'none',
    ),
    volume: await docker(
      'volume',
      'inspect',
      '--format',
      '{{.Name}}',
      volume,
    ).catch(() => 'absent'),
    containers: await containersWith(`vsch.local.repository.volume=${volume}`),
  };
}

/** What the replaced window shows once connected from an untitled workspace: the volume made, one container, the window count one more than at the start of the row's window, the labels the first clone gives. */
interface ConnectedWindow {
  windows: boolean;
  remoteName: string | null;
  volumeLabels: Labels;
  containers: number;
}

/** The window of an untitled workspace as the row reads it once connected. */
const CONNECTED: ConnectedWindow = {
  windows: true,
  remoteName: 'dev-container',
  volumeLabels: {
    'vsch.local.repository': REPOSITORY,
    'vsch.local.repository.unique': 'false',
  },
  containers: 1,
};

/** Reads the connected window against `CONNECTED`; `windows` is whether the page count is the one it should be. */
async function connectedAfter(
  volume: string,
  windows: number,
): Promise<ConnectedWindow> {
  return {
    windows: (await pageCount()) === windows,
    remoteName: (await windowState('vscode-remote-try-node')).remoteName,
    volumeLabels: await volumeLabels(volume),
    containers: (await containersWith(`vsch.local.repository.volume=${volume}`))
      .length,
  };
}

/** Closes the window of an untitled workspace after a row, answering core's question about saving it, and removes what the row made. */
async function leaveUntitled(
  window: string,
  volume: string,
  folder: string,
): Promise<void> {
  await closeWindow(window).catch(async () => {
    // Closing the window that holds an unsaved untitled workspace makes core prompt to save it first.
    const dialog = await waitForDialog(window, 30_000).catch(() => undefined);
    if (dialog !== undefined) {
      const button = dialog.buttons.includes("Don't Save")
        ? "Don't Save"
        : (dialog.buttons[0] ?? '');
      await answerDialog(window, button).catch(() => undefined);
    }
    await closeWindow(window).catch(() => undefined);
  });
  await removeContainers(volume);
  await removeVolume(volume);
  rmSync(folder, {recursive: true, force: true});
}

describe('Clone Repository in Named Container Volume (card containers-152)', function () {
  this.timeout(1_200_000);
  beforeEach(closeStrayWindows);

  it('F-0702 AC-2, AC-3, AC-4, AC-22 (c152-picker): after the source is picked, a pick opens in the same, still-unreloaded window with the placeholder S318, the create row first and focused, the eligible volumes below it in character-code order with their creation dates, and unique or unlabeled volumes absent; Escape leaves nothing behind', async () => {
    await createVolume('1-x', {
      'vsch.local.repository': 'https://github.com/o/first',
      'vsch.local.repository.unique': 'false',
    });
    await createVolume('B-x', {
      'vsch.local.repository': 'https://github.com/o/first',
      'vsch.local.repository.unique': 'false',
    });
    await createVolume('a-x', {
      'vsch.local.repository': 'https://github.com/o/first',
      'vsch.local.repository.unique': 'false',
    });
    await createVolume('c152-unique', {
      'vsch.local.repository': 'https://github.com/o/first',
      'vsch.local.repository.unique': 'true',
    });
    await createVolume('c152-plain');
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, REPOSITORY);
      const pick = await volumePick(window);
      const eligible = (await namedVolumes()).sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
      seen.push({
        placeholder: pick.placeholder,
        rows: pick.rows.map(entry => [
          entry.label.trim(),
          entry.description,
          entry.focused,
          entry.icons,
        ]),
        remoteName: (await windowState(window)).remoteName,
        windows: await pageCount(),
      });
      await pressEscape(window);
      await waitFor(
        'the pick to close',
        async () => (await inputBoxOf(window)) === undefined,
        10_000,
      );
      seen.push({
        eligible: (await namedVolumes()).map(volume => volume.name),
        containers: await containersWith('vsch.local.repository'),
        remoteName: (await windowState(window)).remoteName,
      });
      deepStrictEqual(seen, [
        {
          placeholder: 'Select the volume for the cloned repository',
          rows: [
            [
              'Create a new volume...',
              'Use this volume to store several cloned repositories.',
              true,
              ['codicon-plus', 'codicon-colored'],
            ],
            ...eligible.map(volume => [
              volume.name,
              `created at ${createdAtOf(new Date(volume.created))}`,
              false,
              ['codicon-folder', 'codicon-colored'],
            ]),
          ],
          remoteName: null,
          windows: 2,
        },
        {
          eligible: ['1-x', 'B-x', 'a-x'],
          containers: [],
          remoteName: null,
        },
      ]);
    } finally {
      await closeWindow(window);
      for (const name of ['1-x', 'B-x', 'a-x', 'c152-unique', 'c152-plain']) {
        await removeVolume(name);
      }
    }
  });

  it('F-0702 AC-3, AC-5, AC-6, AC-7, AC-8 (c152-name-box): with no eligible volume the pick holds only the create row; the name box opens prefilled with the default and the S167 message, shows S397 under two characters and the combined S248 on any character violation of two or more with Enter without effect, and a name that exists ends the attempt with the single-OK S395 modal, creating nothing', async () => {
    await createVolume('c152-collide');
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, REPOSITORY);
      const pick = await volumePick(window);
      seen.push(
        pick.rows.map(entry => [
          entry.label.trim(),
          entry.description,
          entry.focused,
        ]),
      );
      await acceptQuickPick(window);
      seen.push(await boxOf(window, VOLUME_NAME_PROMPT));
      for (const text of ['', 'a', '-']) {
        seen.push(await refusedName(window, text, SHORT_NAME_MESSAGE));
      }
      for (const text of ['-x', 'a b', 'a!']) {
        seen.push(await refusedName(window, text, COMBINED_NAME_MESSAGE));
      }
      await typeInBox(window, 'c152-collide');
      await waitFor(
        'no error message on the passing name',
        async () => {
          const message = await liveMessageOf(window);
          return (
            message !== SHORT_NAME_MESSAGE && message !== COMBINED_NAME_MESSAGE
          );
        },
        10_000,
      );
      await acceptQuickPick(window);
      const dialog = await waitForDialog(window);
      seen.push({
        detail: dialog.details,
        buttons: [...dialog.buttons].sort(),
        primary: await primaryButtonOf(window),
      });
      await answerDialog(window, 'OK');
      await waitFor(
        'the window to stay local',
        async () => (await windowState(window)).remoteName === null,
        10_000,
      );
      seen.push({
        volumes: (await namedVolumes()).map(volume => volume.name),
        containers: await containersWith('vsch.local.repository'),
        collide: await docker(
          'volume',
          'inspect',
          '--format',
          '{{.Name}}',
          'c152-collide',
        ).catch(() => 'gone'),
      });
      deepStrictEqual(seen, [
        [
          [
            'Create a new volume...',
            'Use this volume to store several cloned repositories.',
            true,
          ],
        ],
        {
          value: 'vsc-remote-containers',
          message: 'Enter the volume name.',
        },
        ...['', 'a', '-'].map(text => [text, SHORT_NAME_MESSAGE, text]),
        ...['-x', 'a b', 'a!'].map(text => [text, COMBINED_NAME_MESSAGE, text]),
        {
          detail: 'Volume already exists',
          buttons: ['Cancel', 'OK'].toSorted(),
          primary: 'OK',
        },
        {
          volumes: [],
          containers: [],
          collide: 'c152-collide',
        },
      ]);
    } finally {
      await closeWindow(window);
      await removeVolume('c152-collide');
    }
  });

  it("F-0702 AC-8 (c152-collide-other): a name that is a volume of the picker's own kind but marked unique ends the attempt with the S395 modal too, and Escape on it aborts with nothing created and the other volume as it was", async () => {
    await createVolume('c152-other', {
      'vsch.local.repository': 'https://github.com/o/first',
      'vsch.local.repository.unique': 'true',
    });
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-other');
      await waitFor(
        'no error message on the passing name',
        async () => {
          const message = await liveMessageOf(window);
          return (
            message !== SHORT_NAME_MESSAGE && message !== COMBINED_NAME_MESSAGE
          );
        },
        10_000,
      );
      await acceptQuickPick(window);
      const dialog = await waitForDialog(window);
      seen.push(dialog.details);
      await pressEscape(window);
      await waitFor(
        'the window to stay local',
        async () => (await windowState(window)).remoteName === null,
        10_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3_000));
      seen.push({
        dialogGone: await waitForDialog(window, 2_000).then(
          () => false,
          () => true,
        ),
        volumes: (await namedVolumes()).map(volume => volume.name),
        containers: await containersWith('vsch.local.repository'),
        other: await volumeLabels('c152-other'),
      });
      deepStrictEqual(seen, [
        'Volume already exists',
        {
          dialogGone: true,
          volumes: [],
          containers: [],
          other: {
            'vsch.local.repository': 'https://github.com/o/first',
            'vsch.local.repository.unique': 'true',
          },
        },
      ]);
    } finally {
      await closeWindow(window);
      await removeVolume('c152-other');
    }
  });

  it('F-0702 AC-12, AC-13, AC-33 (c152-cancel-empty): Escape at the volume pick, the name box or the folder box aborts the attempt silently with the volume uncreated, and Enter on an empty folder name closes it the same way', async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    /** What an aborted attempt leaves of `volume`: no quick input, no dialog, no notification, a local window, no Docker object. */
    async function aborted(volume: string): Promise<unknown> {
      await waitFor(
        'the quick input to close',
        async () => (await inputBoxOf(window)) === undefined,
        10_000,
      );
      await waitFor(
        'the window to stay local',
        async () => (await windowState(window)).remoteName === null,
        10_000,
      );
      return {
        volume: await docker(
          'volume',
          'inspect',
          '--format',
          '{{.Name}}',
          volume,
        ).catch(() => 'absent'),
        containers: await containersWith('vsch.local.repository'),
        dialog: await waitForDialog(window, 2_000).then(
          () => 'shown',
          () => 'none',
        ),
        notifications: await notifications(window),
        remoteName: (await windowState(window)).remoteName,
      };
    }
    try {
      // Escape at the volume pick.
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await pressEscape(window);
      seen.push(await aborted('c152-esc-pick'));
      // Escape at the name box.
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-esc-name');
      await pressEscape(window);
      seen.push(await aborted('c152-esc-name'));
      // Escape at the folder box, after the name was accepted: no volume exists by then (AC-33).
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-esc');
      await acceptQuickPick(window);
      seen.push(await boxOf(window, FOLDER_NAME_PROMPT));
      for (const text of ['', '-x', 'a b', '../../etc']) {
        await typeInBox(window, text);
        await new Promise(resolve => setTimeout(resolve, 1_000));
        seen.push([text, await liveMessageOf(window)]);
      }
      seen.push({
        volume: await docker(
          'volume',
          'inspect',
          '--format',
          '{{.Name}}',
          'c152-esc',
        ).catch(() => 'absent'),
        containers: await containersWith('vsch.local.repository'),
      });
      await pressEscape(window);
      seen.push(await aborted('c152-esc'));
      // Enter on the empty folder name: the same silent ending.
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-empty');
      await acceptQuickPick(window);
      await boxOf(window, FOLDER_NAME_PROMPT);
      await answerInputBox(window, '');
      seen.push(await aborted('c152-empty'));
      deepStrictEqual(seen, [
        SILENT_END,
        SILENT_END,
        {
          value: 'vscode-remote-try-node',
          message: 'Enter the target folder name.',
        },
        ...['', '-x', 'a b', '../../etc'].map(text => [
          text,
          FOLDER_NAME_PROMPT,
        ]),
        {volume: 'absent', containers: []},
        SILENT_END,
        SILENT_END,
      ]);
    } finally {
      await closeWindow(window);
      for (const name of ['c152-esc', 'c152-esc-name', 'c152-empty']) {
        await removeVolume(name);
      }
    }
  });

  /** The URL a repository without a devcontainer.json clones into, for the template pick. */
  const BARE = 'https://github.com/octocat/Hello-World';

  /** A repository URL that fails the shared repository-access pre-check. */
  const UNREACHABLE = 'https://github.com/microsoft/no-such-repository-c152';

  /** A repository URL that names a branch, whose existence the card checked. */
  const BRANCH_URL =
    'https://github.com/microsoft/vscode-remote-try-python/tree/clantz/test';

  /** The title of `window` as the harness reads it, `[<folder> [Dev Container: <name>]]`, without a product name after a dash. */
  async function titleHeadOf(window: string): Promise<string> {
    return (await windowTitle(window)).split(' - ')[0] ?? '';
  }

  /** What `git status --porcelain` says of the working copy at `folder` in the dev container `container`. */
  async function workingCopyOf(
    container: string,
    folder: string,
  ): Promise<string> {
    return docker(
      'exec',
      '--user',
      'root',
      container,
      'git',
      '-c',
      'safe.directory=*',
      '-C',
      folder,
      'status',
      '--porcelain',
    );
  }

  /** Runs `command` in a throwaway container that mounts `volume` at `/workspaces`. */
  async function inVolume(volume: string, command: string): Promise<string> {
    return docker(
      'run',
      '--rm',
      `--volume=${volume}:/workspaces`,
      'alpine',
      'sh',
      '-c',
      command,
    );
  }

  it('F-0702 AC-11, AC-14, AC-20, AC-34, AC-37 (c152-clone-noop): the accepted folder reloads the same, folderless window into the clone, whose dev container name the title and the remote-host item carry, with the volume fixed at its labels and one container; re-running the command in that connected window with the same URL and volume, and accepting the prefilled folder, changes nothing: no reload, no dialog, no notification, the same container id and start time', async () => {
    const window = await openMemoryWindow();
    const windowsAtStart = await pageCount();
    const seen: unknown[] = [];
    try {
      const cloned = await cloneThroughFolderBox(window, 'c152-clone');
      seen.push(cloned.placeholder, cloned.folder, {
        titleChanged: cloned.sampled.titles.includes(
          '[vscode-remote-try-node]',
        ),
        indicator: cloned.sampled.hosts.includes('Opening Remote...'),
        restrictedBefore: cloned.restrictedBefore,
        restrictedDuring: cloned.chrome.restricted,
        bars: cloned.sampled.bars,
        toolbars: cloned.chrome.toolbars,
      });
      await waitFor(
        'the branch item',
        async () =>
          (await statusBarText('vscode-remote-try-node', 'status.scm.0')) !==
          '',
        120_000,
      );
      const windowsBefore = await pageCount();
      const containers = await containersWith(
        'vsch.local.repository.volume=c152-clone',
      );
      const titleBefore = await titleHeadOf('vscode-remote-try-node');
      const branchBefore = await statusBarText(
        'vscode-remote-try-node',
        'status.scm.0',
      );
      seen.push({
        windows: windowsBefore,
        remoteName: (await windowState('vscode-remote-try-node')).remoteName,
        title: titleBefore,
        branch: branchBefore.includes('main'),
        host: await statusBarText('vscode-remote-try-node', 'status.host'),
        volumes: (await namedVolumes()).map(volume => volume.name),
        labels: await volumeLabels('c152-clone'),
        containers: containers.length,
      });
      const devContainerId = String(containers[0]);
      const copyBefore = await workingCopyOf(
        devContainerId,
        '/workspaces/vscode-remote-try-node',
      );
      const startedAt = await docker(
        'inspect',
        '--format',
        '{{.State.StartedAt}}',
        devContainerId,
      );
      // The re-run: the same URL, the same volume, the prefilled folder.
      await start('vscode-remote-try-node');
      await pickSource('vscode-remote-try-node', REPOSITORY);
      const again = await volumePick('vscode-remote-try-node');
      seen.push(again.rows.map(entry => [entry.label.trim(), entry.focused]));
      await chooseQuickPickItem('vscode-remote-try-node', 'c152-clone');
      const againBox = await boxOf(
        'vscode-remote-try-node',
        FOLDER_NAME_PROMPT,
      );
      seen.push(againBox.value);
      await answerInputBox('vscode-remote-try-node', againBox.value);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      seen.push({
        windows: await pageCount(),
        remoteName: (await windowState('vscode-remote-try-node')).remoteName,
        title: await titleHeadOf('vscode-remote-try-node'),
        branch: await statusBarText('vscode-remote-try-node', 'status.scm.0'),
        host: await statusBarText('vscode-remote-try-node', 'status.host'),
        workingCopy: await workingCopyOf(
          devContainerId,
          '/workspaces/vscode-remote-try-node',
        ),
        toasts: await notifications('vscode-remote-try-node'),
        dialog: await waitForDialog('vscode-remote-try-node', 2_000).then(
          () => 'shown',
          () => 'none',
        ),
        containers: await containersWith(
          'vsch.local.repository.volume=c152-clone',
        ),
        startedAt: await docker(
          'inspect',
          '--format',
          '{{.State.StartedAt}}',
          devContainerId,
        ),
        volumes: (await namedVolumes()).map(volume => volume.name),
      });
      deepStrictEqual(seen, [
        'Select the volume for the cloned repository',
        'vscode-remote-try-node',
        {
          titleChanged: true,
          indicator: true,
          restrictedBefore: false,
          restrictedDuring: false,
          bars: [
            'Connecting to Dev Container (show log) | infinite',
            'Connecting to Dev Container (show log): Cloning Repository | discrete',
          ],
          toolbars: [
            JSON.stringify(['More Actions...', 'Expand Notification']),
          ],
        },
        {
          windows: windowsAtStart,
          remoteName: 'dev-container',
          title: '[vscode-remote-try-node [Dev Container: Node.js]]',
          branch: true,
          host: 'Dev Container: Node.js',
          volumes: ['c152-clone'],
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          containers: 1,
        },
        [
          ['Create a new volume...', true],
          ['c152-clone', false],
        ],
        'vscode-remote-try-node',
        {
          windows: windowsBefore,
          remoteName: 'dev-container',
          title: titleBefore,
          branch: branchBefore,
          host: 'Dev Container: Node.js',
          workingCopy: copyBefore,
          toasts: [],
          dialog: 'none',
          containers: [devContainerId],
          startedAt,
          volumes: ['c152-clone'],
        },
      ]);
    } finally {
      await closeWindow('vscode-remote-try-node').catch(() => undefined);
      await removeContainers('c152-clone');
      await removeVolume('c152-clone');
    }
  });

  it('F-0702 AC-11 (c5488-restricted): in an untrusted folder window that shows the Restricted Mode item, pressing Enter in the folder box takes the item away as the window begins reloading into the clone, with the same title, indicator and notification as c152-clone-noop', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'c5488-restricted-'));
    try {
      await setWorkspaceTrust(true);
      await setUserSetting('security.workspace.trust.startupPrompt', 'never');
      const window = await openFolderWindow(folder);
      const trusted = await isTrusted(window);
      const itemShown = await hasStatusItem(window, 'status.workspaceTrust');
      const cloned = await cloneThroughFolderBox(window, 'c5488-restricted');
      const cloneSuffix = cloned.sampled.bars.some(state =>
        state.includes(': Cloning Repository'),
      );
      const titleChanged = cloned.sampled.titles.includes(
        '[vscode-remote-try-node]',
      );
      const indicator = cloned.sampled.hosts.includes('Opening Remote...');
      deepStrictEqual(
        {
          trusted,
          itemShown,
          restrictedBefore: cloned.restrictedBefore,
          restrictedDuring: cloned.chrome.restricted,
          titleChanged,
          indicator,
          cloneSuffix,
        },
        {
          trusted: false,
          itemShown: true,
          restrictedBefore: true,
          restrictedDuring: false,
          titleChanged: true,
          indicator: true,
          cloneSuffix: true,
        },
      );
    } finally {
      await closeWindow('vscode-remote-try-node').catch(() => undefined);
      await closeStrayWindows();
      await removeContainers('c5488-restricted');
      await removeVolume('c5488-restricted');
      rmSync(folder, {recursive: true, force: true});
      await setUserSetting('security.workspace.trust.startupPrompt', undefined);
      await setWorkspaceTrust(undefined);
    }
  });

  it("F-0702 AC-9, AC-14, AC-15, AC-16 (c152-second-repo): picking an existing volume opens the folder box straight away, prefilled with the typed URL's default; a distinct folder adds a sibling clone beside the first without touching the volume's own labels, and resubmitting the first folder for the other repository connects to the content already at it, leaving it unchanged, with exactly one container labeled by the new triple", async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      // The first clone fixes the volume's labels.
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-shared');
      await acceptQuickPick(window);
      const firstBox = await boxOf(window, FOLDER_NAME_PROMPT);
      seen.push(firstBox.value);
      await answerInputBox(window, firstBox.value);
      await connectedToContainer('vscode-remote-try-node', 900_000);
      seen.push(await volumeLabels('c152-shared'));
      const createdAtFirst = await createdAtOfVolume('c152-shared');
      await closeWindow('vscode-remote-try-node');
      // A second repository into the same volume, under its own folder.
      const secondWindow = await openMemoryWindow();
      await start(secondWindow);
      await pickSource(secondWindow, SECOND);
      const pick = await volumePick(secondWindow);
      seen.push(pick.rows.map(entry => [entry.label.trim(), entry.focused]));
      await chooseQuickPickItem(secondWindow, 'c152-shared');
      const secondBox = await boxOf(secondWindow, FOLDER_NAME_PROMPT);
      seen.push(secondBox);
      await answerInputBox(secondWindow, secondBox.value);
      await connectedToContainer('vscode-remote-try-python', 900_000);
      const siblings = await containersWith(
        'vsch.local.repository.volume=c152-shared',
      );
      seen.push({
        folders: await inVolume('c152-shared', 'ls /workspaces'),
        intact: await inVolume(
          'c152-shared',
          'test -d /workspaces/vscode-remote-try-node/.git && test -f /workspaces/vscode-remote-try-node/.devcontainer/devcontainer.json && test -d /workspaces/vscode-remote-try-python/.git && test -f /workspaces/vscode-remote-try-python/.devcontainer/devcontainer.json && echo ok',
        ),
        labels: await volumeLabels('c152-shared'),
        createdUnchanged:
          (await createdAtOfVolume('c152-shared')) === createdAtFirst,
        triples: (
          await Promise.all(
            siblings.map(async containerId => {
              const labels = await containerLabels(containerId);
              return [
                labels['vsch.local.repository'],
                labels['vsch.local.repository.folder'],
                labels['vsch.local.repository.volume'],
              ];
            }),
          )
        ).sort((left, right) => ((left[0] ?? '') < (right[0] ?? '') ? -1 : 1)),
      });
      await closeWindow('vscode-remote-try-python');
      // The first folder again, for the other repository: the content stays, the new container's labels change.
      const thirdWindow = await openMemoryWindow();
      await start(thirdWindow);
      await pickSource(thirdWindow, SECOND);
      await volumePick(thirdWindow);
      await chooseQuickPickItem(thirdWindow, 'c152-shared');
      await boxOf(thirdWindow, FOLDER_NAME_PROMPT);
      await typeInBox(thirdWindow, 'vscode-remote-try-node');
      await new Promise(resolve => setTimeout(resolve, 1_000));
      const collidingMessage = await liveMessageOf(thirdWindow);
      const beforeResubmit = await inVolume(
        'c152-shared',
        'ls -A /workspaces/vscode-remote-try-node',
      );
      await answerInputBox(thirdWindow, 'vscode-remote-try-node');
      await connectedToContainer('vscode-remote-try-node', 900_000);
      await new Promise(resolve => setTimeout(resolve, 5_000));
      const resubmitted = await containersWith(
        'vsch.local.repository.volume=c152-shared',
      );
      const newTripleContainers = (
        await Promise.all(
          resubmitted.map(async containerId => {
            const labels = await containerLabels(containerId);
            return (
              labels['vsch.local.repository'] === SECOND &&
              labels['vsch.local.repository.folder'] ===
                'vscode-remote-try-node' &&
              labels['vsch.local.repository.volume'] === 'c152-shared'
            );
          }),
        )
      ).filter(Boolean).length;
      seen.push({
        collidingMessage,
        toasts: await notifications('vscode-remote-try-node'),
        dialog: await waitForDialog('vscode-remote-try-node', 2_000).then(
          () => 'shown',
          () => 'none',
        ),
        host: await statusBarText('vscode-remote-try-node', 'status.host'),
        unchanged:
          (await inVolume(
            'c152-shared',
            'ls -A /workspaces/vscode-remote-try-node',
          )) === beforeResubmit,
        labels: await volumeLabels('c152-shared'),
        createdUnchanged:
          (await createdAtOfVolume('c152-shared')) === createdAtFirst,
        containers: resubmitted.length,
        newTripleContainers,
      });
      deepStrictEqual(seen, [
        'vscode-remote-try-node',
        {
          'vsch.local.repository': REPOSITORY,
          'vsch.local.repository.unique': 'false',
        },
        [
          ['Create a new volume...', true],
          ['c152-shared', false],
        ],
        {
          value: 'vscode-remote-try-python',
          message: 'Enter the target folder name.',
        },
        {
          folders: 'vscode-remote-try-node\nvscode-remote-try-python',
          intact: 'ok',
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          createdUnchanged: true,
          triples: [
            [REPOSITORY, 'vscode-remote-try-node', 'c152-shared'],
            [SECOND, 'vscode-remote-try-python', 'c152-shared'],
          ],
        },
        {
          collidingMessage: FOLDER_NAME_PROMPT,
          toasts: [],
          dialog: 'none',
          host: 'Dev Container: Node.js',
          unchanged: true,
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          createdUnchanged: true,
          containers: 3,
          newTripleContainers: 1,
        },
      ]);
    } finally {
      for (const name of [
        'vscode-remote-try-node',
        'vscode-remote-try-python',
      ]) {
        await closeWindow(name).catch(() => undefined);
      }
      await removeContainers('c152-shared');
      await removeVolume('c152-shared');
    }
  });

  it('F-0702 AC-30 (c152-empty-folder): a folder name that already exists in the picked volume as an empty folder clones the repository into it with no dialog, and the window connects to the dev container the cloned configuration defines', async () => {
    await createVolume('c152-e5', {
      'vsch.local.repository': REPOSITORY,
      'vsch.local.repository.unique': 'false',
    });
    await inVolume('c152-e5', 'mkdir /workspaces/e5-folder');
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, REPOSITORY);
      const pick = await volumePick(window);
      seen.push(pick.rows.map(entry => [entry.label.trim(), entry.focused]));
      await chooseQuickPickItem(window, 'c152-e5');
      const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
      seen.push(folderBox.value);
      await typeInBox(window, 'e5-folder');
      await answerInputBox(window, 'e5-folder');
      await connectedToContainer('e5-folder', 900_000);
      const containers = await containersWith(
        'vsch.local.repository.volume=c152-e5',
      );
      seen.push({
        remoteName: (await windowState('e5-folder')).remoteName,
        dialog: await waitForDialog('e5-folder', 2_000).then(
          () => 'shown',
          () => 'none',
        ),
        host: await statusBarText('e5-folder', 'status.host'),
        cloned: await inVolume(
          'c152-e5',
          'test -d /workspaces/e5-folder/.git && test -f /workspaces/e5-folder/.devcontainer/devcontainer.json && echo ok',
        ),
        labels: await volumeLabels('c152-e5'),
        containers: containers.length,
      });
      deepStrictEqual(seen, [
        [
          ['Create a new volume...', true],
          ['c152-e5', false],
        ],
        'vscode-remote-try-node',
        {
          remoteName: 'dev-container',
          dialog: 'none',
          host: 'Dev Container: Node.js',
          cloned: 'ok',
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          containers: 1,
        },
      ]);
    } finally {
      await closeWindow('e5-folder').catch(() => undefined);
      await removeContainers('c152-e5');
      await removeVolume('c152-e5');
    }
  });

  it('F-0702 AC-17 (c152-traversal): no value the folder-name box holds is validated inline, and a traversal folder that resolves to a pre-existing, non-empty path ends the attempt, after the reload, with the shared Git clone failed. dialog, the volume left behind with its fixed labels and no container of it (todo: the dialog\u2019s Recovery Container button ships with plan #1807 group 7)', async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-trav');
      await acceptQuickPick(window);
      const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
      seen.push(folderBox.value);
      await typeInBox(window, '../../etc');
      await waitFor(
        'no validation message beyond the box prompt on a traversal folder',
        async () => (await liveMessageOf(window)) === FOLDER_NAME_PROMPT,
        10_000,
      );
      const baseline = windowNames();
      await answerInputBox(window, '../../etc');
      const failed = await reloadedName(window, baseline);
      seen.push(failed);
      const dialog = await waitForDialog(failed, 300_000);
      seen.push({
        message: dialog.message,
        detail: dialog.details.startsWith('Git clone failed.'),
        buttons: [...dialog.buttons].sort(),
      });
      await pressEscape(failed);
      await new Promise(resolve => setTimeout(resolve, 3_000));
      await closeWindow(failed).catch(() => undefined);
      seen.push({
        labels: await volumeLabels('c152-trav').catch(() => 'absent'),
        containers: await containersWith(
          'vsch.local.repository.volume=c152-trav',
        ),
      });
      deepStrictEqual(seen, [
        'vscode-remote-try-node',
        'etc',
        {
          message: '',
          detail: true,
          buttons: FAILURE_BUTTONS,
        },
        {
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          containers: [],
        },
      ]);
    } finally {
      await removeContainers('c152-trav');
      await removeVolume('c152-trav');
    }
  });

  it('F-0702 AC-19 (c152-no-config): a clone whose folder holds no devcontainer.json anywhere opens the shared Add Dev Container Configuration Files pick after the clone, in the window already reloaded onto its dev container authority, with the volume and its labels kept and no container of it', async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, BARE);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-nocfg');
      await acceptQuickPick(window);
      const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
      seen.push(folderBox.value);
      const baseline = windowNames();
      await answerInputBox(window, 'Hello-World');
      const reloaded = await reloadedName(window, baseline);
      await waitFor(
        'the Add Dev Container Configuration Files pick',
        async () =>
          (await quickPickFacts(reloaded))?.title ===
          'Add Dev Container Configuration Files',
        600_000,
      );
      seen.push(reloaded);
      seen.push({
        remoteName: (await windowState(reloaded)).remoteName,
        labels: await volumeLabels('c152-nocfg'),
        volumes: (await namedVolumes()).map(volume => volume.name),
        containers: await containersWith(
          'vsch.local.repository.volume=c152-nocfg',
        ),
      });
      deepStrictEqual(seen, [
        'Hello-World',
        'Hello-World',
        {
          remoteName: 'dev-container',
          labels: {
            'vsch.local.repository': BARE,
            'vsch.local.repository.unique': 'false',
          },
          volumes: ['c152-nocfg'],
          containers: [],
        },
      ]);
    } finally {
      await closeWindow('Hello-World').catch(() => undefined);
      await removeContainers('c152-nocfg');
      await removeVolume('c152-nocfg');
    }
  });

  it("F-0702 AC-21 (c152-too-long): a 300-character name passes both boxes' own validation and is rejected by the filesystem underneath: the volume-name case ends in the generic setup dialog with no volume created, and the folder-name case in the shared Git clone failed. dialog with the volume left behind and no container of it (todo: waits for #3053: a per-window file key of at most 200 bytes)", async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      // The too-long volume name: the generic setup dialog, nothing created.
      await start(window);
      await pickSource(window, REPOSITORY);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'a'.repeat(300));
      await waitFor(
        'no validation message beyond the box prompt on a long volume name',
        async () => (await liveMessageOf(window)) === VOLUME_NAME_PROMPT,
        10_000,
      );
      await acceptQuickPick(window);
      const firstBox = await boxOf(window, FOLDER_NAME_PROMPT);
      const volumeBaseline = windowNames();
      await answerInputBox(window, firstBox.value);
      let volumeFailed: string;
      try {
        volumeFailed = await reloadedName(window, volumeBaseline);
      } catch (caught) {
        // Diagnosis for #1974: what the original window holds when no window reloaded.
        console.log(
          'c152-too-long volume case: no window reloaded',
          JSON.stringify({
            windows: windowNames(),
            originalRemote:
              (await windowState(window).catch(() => undefined))?.remoteName ??
              'unknown',
            originalDialog: await waitForDialog(window, 5_000).catch(
              () => 'none',
            ),
          }),
        );
        throw caught;
      }
      const setupDialog = await waitForDialog(volumeFailed, 300_000);
      seen.push({
        window: volumeFailed,
        message: setupDialog.message,
        detail: setupDialog.details,
        buttons: [...setupDialog.buttons].sort(),
      });
      await pressEscape(volumeFailed);
      await new Promise(resolve => setTimeout(resolve, 3_000));
      await closeWindow(volumeFailed).catch(() => undefined);
      seen.push(await namedVolumes());
      // The too-long folder name: the clone-failure dialog, the volume left behind.
      const secondWindow = await openMemoryWindow();
      await start(secondWindow);
      await pickSource(secondWindow, REPOSITORY);
      await volumePick(secondWindow);
      await acceptQuickPick(secondWindow);
      await boxOf(secondWindow, VOLUME_NAME_PROMPT);
      await typeInBox(secondWindow, 'c152-long');
      await acceptQuickPick(secondWindow);
      await boxOf(secondWindow, FOLDER_NAME_PROMPT);
      await typeInBox(secondWindow, 'x'.repeat(300));
      await waitFor(
        'no validation message beyond the box prompt on a long folder name',
        async () => (await liveMessageOf(secondWindow)) === FOLDER_NAME_PROMPT,
        10_000,
      );
      const folderBaseline = windowNames();
      await acceptQuickPick(secondWindow);
      let folderFailed: string;
      try {
        folderFailed = await reloadedName(secondWindow, folderBaseline);
      } catch (caught) {
        // Diagnosis for #1974: what the original window holds when no window reloaded.
        console.log(
          'c152-too-long folder case: no window reloaded',
          JSON.stringify({
            windows: windowNames(),
            originalRemote:
              (await windowState(secondWindow).catch(() => undefined))
                ?.remoteName ?? 'unknown',
            originalDialog: await waitForDialog(secondWindow, 5_000).catch(
              () => 'none',
            ),
          }),
        );
        throw caught;
      }
      const cloneDialog = await waitForDialog(folderFailed, 300_000);
      seen.push({
        window: folderFailed,
        detail: cloneDialog.details.startsWith('Git clone failed.'),
        buttons: [...cloneDialog.buttons].sort(),
      });
      await pressEscape(folderFailed);
      await new Promise(resolve => setTimeout(resolve, 3_000));
      await closeWindow(folderFailed).catch(() => undefined);
      seen.push({
        volumes: (await namedVolumes()).map(volume => volume.name),
        labels: await volumeLabels('c152-long').catch(() => 'absent'),
        containers: await containersWith(
          'vsch.local.repository.volume=c152-long',
        ),
      });
      deepStrictEqual(seen, [
        {
          window: 'vscode-remote-try-node',
          message: '',
          detail: 'An error occurred setting up the container.',
          buttons: FAILURE_BUTTONS,
        },
        [],
        {
          window: 'x'.repeat(300),
          detail: true,
          buttons: FAILURE_BUTTONS,
        },
        {
          volumes: ['c152-long'],
          labels: {
            'vsch.local.repository': REPOSITORY,
            'vsch.local.repository.unique': 'false',
          },
          containers: [],
        },
      ]);
    } finally {
      await removeContainers('c152-long');
      await removeVolume('c152-long');
    }
  });

  it("F-0702 AC-23 (c152-precheck): a URL that fails the shared repository-access pre-check ends the command in that pre-check's dialog before the volume pick opens, leaving the window local and no Docker object behind", async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, UNREACHABLE);
      const dialog = await waitForDialog(window, 60_000);
      seen.push({
        message: dialog.message,
        detail: dialog.details,
        buttons: dialog.buttons,
        pick: (await quickPickOf(window))?.placeholder,
      });
      await pressEscape(window);
      await waitFor(
        'the window to stay local',
        async () => (await windowState(window)).remoteName === null,
        10_000,
      );
      seen.push({
        remoteName: (await windowState(window)).remoteName,
        volumes: await namedVolumes(),
        containers: await containersWith('vsch.local.repository'),
      });
      deepStrictEqual(seen, [
        {
          message: '',
          detail: `Cannot access the repository '${UNREACHABLE}'.`,
          buttons: ['OK'],
          pick: undefined,
        },
        {remoteName: null, volumes: [], containers: []},
      ]);
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it("F-0702 AC-35 (c152-branch): a URL that names a branch prefills the folder box with the repository name alone, clones that branch, labels the volume with the branch, leaves the container's labels branchless, and checks the folder out at the branch", async () => {
    const window = await openMemoryWindow();
    const seen: unknown[] = [];
    try {
      await start(window);
      await pickSource(window, BRANCH_URL);
      await volumePick(window);
      await acceptQuickPick(window);
      await boxOf(window, VOLUME_NAME_PROMPT);
      await typeInBox(window, 'c152-branch');
      await acceptQuickPick(window);
      const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
      seen.push(folderBox);
      await answerInputBox(window, folderBox.value);
      await connectedToContainer('vscode-remote-try-python', 900_000);
      await waitFor(
        'the branch item',
        async () =>
          (await statusBarText('vscode-remote-try-python', 'status.scm.0')) !==
          '',
        120_000,
      );
      const containers = await containersWith(
        'vsch.local.repository.volume=c152-branch',
      );
      const branchTip = (
        await execFileAsync('git', [
          'ls-remote',
          'https://github.com/microsoft/vscode-remote-try-python',
          'refs/heads/clantz/test',
        ])
      ).stdout.split('\t')[0];
      const devLabels = await containerLabels(String(containers[0]));
      const ownLabels: Labels = {};
      for (const [labelKey, labelValue] of Object.entries(devLabels)) {
        if (labelKey.startsWith('vsch.local.')) {
          ownLabels[labelKey] = labelValue;
        }
      }
      seen.push({
        labels: await volumeLabels('c152-branch'),
        ownLabels,
        branch: await docker(
          'exec',
          '--user',
          'root',
          String(containers[0]),
          'git',
          '-c',
          'safe.directory=*',
          '-C',
          '/workspaces/vscode-remote-try-python',
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ),
        branchItem: (
          await statusBarText('vscode-remote-try-python', 'status.scm.0')
        ).includes('clantz/test'),
        atTip:
          (await docker(
            'exec',
            '--user',
            'root',
            String(containers[0]),
            'git',
            '-c',
            'safe.directory=*',
            '-C',
            '/workspaces/vscode-remote-try-python',
            'rev-parse',
            'HEAD',
          )) === branchTip,
      });
      deepStrictEqual(seen, [
        {
          value: 'vscode-remote-try-python',
          message: 'Enter the target folder name.',
        },
        {
          labels: {
            'vsch.local.repository': BRANCH_URL,
            'vsch.local.repository.branch': 'clantz/test',
            'vsch.local.repository.unique': 'false',
          },
          ownLabels: {
            'vsch.local.repository': BRANCH_URL,
            'vsch.local.repository.folder': 'vscode-remote-try-python',
            'vsch.local.repository.volume': 'c152-branch',
          },
          branch: 'clantz/test',
          branchItem: true,
          atTip: true,
        },
      ]);
    } finally {
      await closeWindow('vscode-remote-try-python').catch(() => undefined);
      await removeContainers('c152-branch');
      await removeVolume('c152-branch');
    }
  });

  it('F-0702 AC-36 (c152-untitled): the command run from an untitled, virtual-workspace window asks VS Code core to save that workspace before it reloads, and Cancel leaves the window "Untitled (Workspace)" as it was, local, with no notification and no volume or container created', async () => {
    const volume = 'c152-untitled';
    const {window, folder, titleBefore, dialog} =
      await reachSaveQuestion(volume);
    const seen: unknown[] = [];
    try {
      seen.push({
        message: dialog.message,
        details: dialog.details,
        buttons: dialog.buttons,
        untitledTitle: titleBefore.includes('Untitled (Workspace)'),
      });
      await answerDialog(window, 'Cancel');
      seen.push(await untouchedAfter(window, volume));
      deepStrictEqual(seen, [
        {
          message:
            'Do you want to save your workspace configuration as a file?',
          details: 'Save your workspace if you plan to open it again.',
          buttons: coreButtons(["Don't Save", 'Cancel', 'Save']),
          untitledTitle: true,
        },
        untouched(titleBefore),
      ]);
    } finally {
      await leaveUntitled(window, volume, folder);
    }
  });

  it('F-0702 AC-36 (c152-untitled-escape): Save opens core’s Save Workspace picker, and Escape on it behaves like Cancel: the window stays as it was, with no notification and no volume or container created', async () => {
    const volume = 'c152-untitled-escape';
    const {window, folder, titleBefore} = await reachSaveQuestion(volume);
    try {
      await answerDialog(window, 'Save');
      await waitFor(
        'core’s Save Workspace picker',
        () => folderDialogOpen(window),
        60_000,
      );
      await cancelFolderDialog(window);
      deepStrictEqual(
        await untouchedAfter(window, volume),
        untouched(titleBefore),
      );
    } finally {
      await leaveUntitled(window, volume, folder);
    }
  });

  it('F-0702 AC-36 (c152-untitled-dont-save): Don’t Save replaces the same window, which ends connected to the dev container in the clone with the volume created', async () => {
    const volume = 'c152-untitled-dont';
    const windowsAtStart = await pageCount();
    const {window, folder} = await reachSaveQuestion(volume);
    try {
      await answerDialog(window, "Don't Save");
      await connectedToContainer('vscode-remote-try-node', 900_000);
      deepStrictEqual(
        await connectedAfter(volume, windowsAtStart + 1),
        CONNECTED,
      );
    } finally {
      await closeWindow('vscode-remote-try-node').catch(() => undefined);
      await leaveUntitled(window, volume, folder);
    }
  });

  it('F-0702 AC-36 (c152-untitled-save): Save and a path in core’s Save Workspace picker write the .code-workspace file there, and the window then ends connected to the dev container in the clone with the volume created', async () => {
    const volume = 'c152-untitled-save';
    const windowsAtStart = await pageCount();
    const {window, folder} = await reachSaveQuestion(volume);
    const file = join(folder, 'c152-untitled-save.code-workspace');
    try {
      await answerDialog(window, 'Save');
      await waitFor(
        'core’s Save Workspace picker',
        () => folderDialogOpen(window),
        60_000,
      );
      await answerFileDialog(window, file);
      await connectedToContainer('vscode-remote-try-node', 900_000);
      const written = JSON.parse(readFileSync(file, 'utf8')) as {
        folders: unknown[];
      };
      deepStrictEqual(
        [
          await connectedAfter(volume, windowsAtStart + 1),
          written.folders.length,
        ],
        [CONNECTED, 2],
      );
    } finally {
      await closeWindow('vscode-remote-try-node').catch(() => undefined);
      await leaveUntitled(window, volume, folder);
    }
  });
});
