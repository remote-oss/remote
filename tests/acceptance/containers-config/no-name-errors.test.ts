import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {stateOf} from '../windows/dev-containers-view.ts';
import {
  answerDialog,
  dialogOf,
  editorGroups,
  type ShownDialog,
  pressEscape,
  quickPickRows,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {imageWithLabel, noWindowLeft} from './support.ts';

/** The dialog of a setup that fails, as F-0410 words it. */
const FAILED_SETUP = {
  details: 'An error occurred setting up the container.',
  buttons: recoveryButtons(),
};

/** What the dev container CLI says of a bare `${containerEnv}` (STR:S014); `{0}` is the file's name. */
function noName(variable: string): string {
  return `'\${${variable}}' in devcontainer.json can not be resolved because no environment variable name is given.`;
}

/** The five-item pick F-0410 shows for More Actions... and Escape, Reload Window focused. */
const RECOVERY_PICK = [
  {label: 'Reload Window', focused: true},
  {label: 'Rebuild Container', focused: false},
  {label: 'Edit devcontainer.json Locally', focused: false},
  {label: 'Open Recent...', focused: false},
  {label: 'Open Documentation', focused: false},
].map(entry => ({...entry, description: '', buttons: []}));

describe('F-0304 no-name references met once the container exists (card #5647)', function () {
  this.timeout(900_000);
  const opened: string[] = [];
  const folders: string[] = [];

  beforeEach(noWindowLeft);

  afterEach(async () => {
    for (const window of opened.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });

  /** A folder whose `remoteEnv` holds a bare `${containerEnv}`, with `more` beside it. */
  function bareFolder(
    name: string,
    more: Readonly<Record<string, unknown>> = {},
  ): string {
    const folder = devContainerFolder(name, {
      name,
      remoteEnv: {C5647_BARE: '${containerEnv}'},
      ...more,
    });
    folders.push(folder);
    return folder;
  }

  /** Opens `folder`'s window and runs Reopen in Container, which waits on its dialog. */
  async function reopenToDialog(folder: string): Promise<{
    window: string;
    running: Promise<unknown>;
    dialog: ShownDialog;
    mark: number;
  }> {
    const window = await openFolderWindow(folder);
    opened.push(window);
    const mark = containersLog().length;
    const running = inWindow(window, 'remote-containers.reopenInContainer');
    return {
      window,
      running,
      dialog: await waitForDialog(window, 180_000),
      mark,
    };
  }

  /** The dialog's detail and buttons. */
  function sayingOf(dialog: ShownDialog): {details: string; buttons: string[]} {
    return {details: dialog.details, buttons: [...dialog.buttons]};
  }

  /** The state of every container the run made for `folder`. */
  async function statesOf(folder: string): Promise<string[]> {
    return Promise.all((await devContainersOf(folder)).map(stateOf));
  }

  /** The window's title and the remote indicator's text. */
  async function nameOf(window: string): Promise<[string, string]> {
    return [
      await windowTitle(window),
      (await statusItem(window, 'status.host')).text,
    ];
  }

  /** Edit devcontainer.json Locally on the dialog, once the window is local with its two editor groups. */
  async function editedLocally(
    shown: Awaited<ReturnType<typeof reopenToDialog>>,
  ): Promise<void> {
    await answerDialog(shown.window, 'Edit devcontainer.json Locally');
    await shown.running.catch(() => undefined);
    await waitFor(
      `window ${shown.window} to show the attempt's log beside the configuration`,
      async () => (await editorGroups(shown.window)).length === 2,
      30_000,
    );
  }

  it('F-0304 AC-17, AC-36 (c5647-setup-bare): a bare ${containerEnv} in remoteEnv creates and starts the container and shows the setup dialog with the CLI’s line in the log, the title and indicator unchanged while it is open, and More Actions... gives the pick and then the disconnected title and indicator', async () => {
    const folder = bareFolder('c5647-bare');
    const shown = await reopenToDialog(folder);
    const open = await nameOf(shown.window);
    const logged = containersLogSince(shown.mark).some(line =>
      line.includes(noName('containerEnv')),
    );
    const states = await statesOf(folder);
    await answerDialog(shown.window, 'More Actions...');
    const pick = await waitForQuickPick(shown.window, 30_000);
    const rows = await quickPickRows(shown.window);
    const afterPick = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(shown.dialog),
        logged,
        states,
        open,
        placeholder: pick.placeholder,
        rows,
        afterPick,
      },
      {
        dialog: FAILED_SETUP,
        logged: true,
        states: ['running'],
        open: ['[c5647-bare]', 'Opening Remote...'],
        placeholder: 'Pick an action to help resolve the problem.',
        rows: RECOVERY_PICK,
        afterPick: [
          '[c5647-bare [Dev Container]]',
          'Disconnected from Dev Container',
        ],
      },
    );
  });

  it('F-0304 AC-23 (c5647-setup-escape): Escape on the setup dialog opens the same pick, with the same title and indicator as after More Actions...', async () => {
    const shown = await reopenToDialog(bareFolder('c5647-escape'));
    await pressEscape(shown.window);
    const pick = await waitForQuickPick(shown.window, 30_000);
    const rows = await quickPickRows(shown.window);
    const after = await nameOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      [sayingOf(shown.dialog), pick.placeholder, rows, after],
      [
        FAILED_SETUP,
        'Pick an action to help resolve the problem.',
        RECOVERY_PICK,
        ['[c5647-escape [Dev Container]]', 'Disconnected from Dev Container'],
      ],
    );
  });

  it('F-0304 AC-38 (c5647-setup-edit): Edit devcontainer.json Locally on the setup dialog leaves the window local with the configuration in one group and the log in a second, and the container running', async () => {
    const folder = bareFolder('c5647-edit');
    const shown = await reopenToDialog(folder);
    await editedLocally(shown);
    deepStrictEqual(
      {
        remoteName: (await windowState(shown.window)).remoteName,
        groups: (await editorGroups(shown.window)).map(group =>
          group.map(entry => [
            entry.label.startsWith('dev-containers-attempt-')
              ? 'the log'
              : entry.label,
            entry.preview,
          ]),
        ),
        states: await statesOf(folder),
      },
      {
        remoteName: null,
        groups: [[['devcontainer', true]], [['the log', true]]],
        states: ['running'],
      },
    );
  });

  it('F-0304 AC-39 (c5647-setup-again): Reopen in Container again from the local window the container was left from shows the configuration-read dialog, the window stays local and no second container is made', async () => {
    const folder = bareFolder('c5647-again');
    const shown = await reopenToDialog(folder);
    await editedLocally(shown);
    const second = inWindow(
      shown.window,
      'remote-containers.reopenInContainer',
    );
    const dialog = await waitForDialog(shown.window, 180_000);
    await pressEscape(shown.window);
    await second.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(dialog),
        remoteName: (await windowState(shown.window)).remoteName,
        containers: (await devContainersOf(folder)).length,
      },
      {
        dialog: {
          details:
            "Failed to read Dev Container configuration '.devcontainer/devcontainer.json' file.",
          buttons: dialog.buttons,
        },
        remoteName: null,
        containers: 1,
      },
    );
  });

  it('F-0304 AC-31 (c5647-label-bare): a bare ${localEnv} only in an image’s metadata label shows the setup dialog and not the configuration-read one, with the CLI’s line in the log naming devcontainer.json and no container made', async () => {
    const image = await imageWithLabel('c5647-label', [
      {remoteEnv: {C5647_BARE: '${localEnv}'}},
    ]);
    const folder = devContainerFolder('c5647-label-bare', {
      name: 'c5647-label-bare',
      image,
    });
    folders.push(folder);
    const shown = await reopenToDialog(folder);
    const logged = containersLogSince(shown.mark).some(line =>
      line.includes(noName('localEnv')),
    );
    const containers = await devContainersOf(folder);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(shown.dialog),
        logged,
        containers,
        open: await dialogOf(shown.window),
      },
      {dialog: FAILED_SETUP, logged: true, containers: [], open: undefined},
    );
  });
});
