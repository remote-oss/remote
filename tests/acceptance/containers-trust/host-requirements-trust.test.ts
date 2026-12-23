/**
 * @fileoverview Host requirements in untrusted windows (card #5549, F-0206 AC-42, AC-43, AC-53): the trust dialog comes
 * first (`ruling-2146-trust-first`), except where a requirement of the configuration's own file, or of an existing
 * container's label, is asked in the calling window before it switches. Each row records the order in which the dialogs
 * and the switch of the window came.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeContained,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isOpen,
  openWindowNames,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  openWorkspaceWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerFileDialog,
  answerFolderDialog,
  dialogOf,
  folderDialogOpen,
  pressEscape,
  windowTitle,
} from '../windows/renderer.ts';
import {registryRequests} from '../windows/registry-log.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {openDialogs} from './open-dialogs.ts';

const execFileAsync = promisify(execFile);

/** The host-requirements dialog's message (7.E1). */
const REQUIREMENTS =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** What the message of core's trust dialog starts with, for a folder and for a workspace. */
const TRUST_START = 'Do you trust the authors of the files in this';

/** The kinds of event a row's record holds, in the order they came. */
type Kind = 'trust' | 'requirements' | 'switched';

/** What a dialog's message makes it, if it is one a row follows. */
function kindOf(message: string): Kind | undefined {
  if (message === REQUIREMENTS) {
    return 'requirements';
  }
  return message.startsWith(TRUST_START) ? 'trust' : undefined;
}

/** The order of events a window's command went through, polled while it runs. */
interface Recording {
  /** The events, each once, in the order they were first seen. */
  order: Kind[];
  /** The calling window's title when the requirements dialog was first seen, or nothing before. */
  titleAtRequirements: string | undefined;
  /** The message of each trust dialog seen. */
  trustMessages: string[];
  /** The names of the caller and of every window that opened while the record ran: the windows that were open before are not the row's to close. */
  windows: Set<string>;
  /** Ends the polling. */
  stop: () => Promise<void>;
}

/**
 * Records, every 300 ms, which dialog the open windows show (`trust`, `requirements`) and when the calling window `from`
 * is replaced (`switched`: a window that was not open before, or a dialog in a window other than `from`, or `from`
 * gone).
 */
function recordOrder(from: string): Recording {
  const initial = new Set(openWindowNames());
  const recording: Recording = {
    order: [],
    titleAtRequirements: undefined,
    trustMessages: [],
    windows: new Set([from]),
    stop: async () => {
      state.running = false;
      await polling;
    },
  };
  const state = {running: true};
  let switched = false;
  function note(kind: Kind): void {
    if (kind === 'switched') {
      if (switched) {
        return;
      }
      switched = true;
    }
    if (recording.order.at(-1) !== kind && !recording.order.includes(kind)) {
      recording.order.push(kind);
    }
  }
  const polling = (async () => {
    while (state.running) {
      const names = openWindowNames();
      for (const name of names) {
        if (!initial.has(name)) {
          recording.windows.add(name);
        }
      }
      if (names.some(name => !initial.has(name)) || !names.includes(from)) {
        note('switched');
      }
      for (const dialog of await openDialogs()) {
        const kind = kindOf(dialog.message);
        if (kind === undefined) {
          continue;
        }
        if (dialog.name !== from) {
          note('switched');
        }
        if (kind === 'requirements' && !recording.order.includes(kind)) {
          recording.titleAtRequirements = await windowTitle(dialog.name).catch(
            () => '',
          );
        }
        if (
          kind === 'trust' &&
          !recording.trustMessages.includes(dialog.message)
        ) {
          recording.trustMessages.push(dialog.message);
        }
        note(kind);
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  })();
  return recording;
}

/** Waits until the record holds `kind`. */
function seen(recording: Recording, kind: Kind): Promise<void> {
  return waitFor(
    `the ${kind} event`,
    () => Promise.resolve(recording.order.includes(kind)),
    180_000,
  );
}

/** Waits `milliseconds` with nothing to wait for: a record of what must not come needs the time to have passed. */
function settle(milliseconds = 5_000): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Answers the dialogs window `name` shows, one after the other, with Cancel where it has that button and the first one
 * otherwise (core's message that a folder stays restricted has OK alone): a window that stays modal keeps the harness from
 * opening the next row's window.
 */
async function answerLeftDialogs(name: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const shown = await dialogOf(name).catch(() => undefined);
    if (shown === undefined) {
      return;
    }
    const button = shown.buttons.includes('Cancel')
      ? 'Cancel'
      : (shown.buttons[0] ?? 'OK');
    await answerDialog(name, button).catch(() => undefined);
    await settle(2_000);
  }
}

/** Closes the windows the row left, after the dialogs they still show. */
async function closeAll(names: Iterable<string>): Promise<void> {
  for (const name of names) {
    if (isOpen(name)) {
      await answerLeftDialogs(name);
      await closeContained(name, pressEscape).catch(() => undefined);
    }
  }
}

/** A plain folder, which the calling window opens on. */
function plainFolder(name: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** Runs Open Workspace in Container in window `name`, picks `file`, and gives the command in `running`, which is left running. */
async function openWorkspaceFrom(
  name: string,
  file: string,
): Promise<{running: Promise<unknown>}> {
  const running = inWindow(name, 'remote-containers.openWorkspace');
  running.catch(() => undefined);
  await waitFor('the file dialog', () => folderDialogOpen(name), 60_000);
  await answerFileDialog(name, file);
  return {running};
}

/** Runs Open Folder in Container in window `name`, picks `folder`, and gives the command in `running`, which is left running. */
async function openFolderFrom(
  name: string,
  folder: string,
): Promise<{running: Promise<unknown>}> {
  const running = inWindow(name, 'remote-containers.openFolder');
  running.catch(() => undefined);
  await answerFolderDialog(name, folder);
  return {running};
}

/** A folder with a workspace file `b.code-workspace` that lists it, and the configuration `configuration`. */
function workspaceFolder(
  name: string,
  configuration: Readonly<Record<string, unknown>>,
): {folder: string; file: string} {
  const folder = devContainerFolder(name, {name, ...configuration});
  const file = path.join(folder, 'b.code-workspace');
  writeFileSync(file, JSON.stringify({folders: [{path: '.'}]}));
  return {folder, file};
}

/** Builds an image whose label alone asks for 4096 CPUs, pushes it to the run's registry, removes it here, and gives its reference. */
async function labelledReference(repository: string): Promise<string> {
  const reference = `${variable('HARNESS_REGISTRY').replace('127.0.0.1', 'localhost')}/${repository}:${String(Date.now())}`;
  const context = await mkdtemp(path.join(tmpdir(), 'c5549-'));
  try {
    await writeFile(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"hostRequirements":{"cpus":4096}}]'\n`,
    );
    await execFileAsync('docker', ['build', '--tag', reference, context]);
    await execFileAsync('docker', ['push', reference]);
    await execFileAsync('docker', ['image', 'rm', reference]);
  } finally {
    await rm(context, {recursive: true, force: true});
  }
  return reference;
}

/**
 * Makes a container, not started, as the folder's own would be labelled, whose `devcontainer.metadata` label records
 * `cpus` of 4096: the container an earlier open of the folder left. The folder's file names the run's image and no
 * requirement.
 */
async function labelledContainerFor(folder: string): Promise<void> {
  await execFileAsync('docker', [
    'create',
    '--label',
    `devcontainer.local_folder=${editorFolderOf(folder)}`,
    '--label',
    `devcontainer.config_file=${editorFolderOf(path.join(folder, '.devcontainer', 'devcontainer.json'))}`,
    '--label',
    `remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    '--label',
    'devcontainer.metadata=[{"hostRequirements":{"cpus":4096}}]',
    variable('HARNESS_DEVCONTAINER_IMAGE'),
  ]);
}

/** The pulls of `reference` the engine reported from `since` (seconds) to now. */
async function pullsOf(reference: string, since: number): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'events',
    '--since',
    String(since),
    '--until',
    String(Math.floor(Date.now() / 1000) + 1),
    '--filter',
    'type=image',
    '--filter',
    'event=pull',
    '--format',
    '{{.Actor.ID}}',
  ]);
  return stdout.split('\n').filter(line => line === reference);
}

describe('Host requirements in untrusted windows (card #5549, F-0206 AC-42, AC-43, AC-53)', function () {
  this.timeout(900_000);

  it('F-0206 AC-42 (c5549-workspace-open): Open Workspace in Container from an untrusted window onto a workspace whose folder asks for more than the daemon has shows the requirements dialog in the calling window, which still shows its own folder; Cancel leaves it unchanged with no container; Continue opens the workspace and only then asks for its trust', async () => {
    const {folder, file} = workspaceFolder('c5549-wo-b', {
      hostRequirements: {cpus: 4096, memory: '512gb'},
    });
    const windows = new Set<string>();
    try {
      const from = await openFolderWindow(plainFolder('c5549-wo-a'));
      windows.add(from);
      const before = new Set(openWindowNames());
      const titleBefore = await windowTitle(from);
      const foldersBefore = (await windowState(from)).folders;

      const cancelled = recordOrder(from);
      const {running: asking} = await openWorkspaceFrom(from, file);
      await seen(cancelled, 'requirements');
      await answerDialog(from, 'Cancel');
      await asking;
      await settle();
      await cancelled.stop();
      const afterCancel = {
        order: cancelled.order,
        title: cancelled.titleAtRequirements === titleBefore,
        open: isOpen(from),
        folders: (await windowState(from)).folders,
        containers: await devContainersOf(folder),
        windows: openWindowNames().filter(name => !before.has(name)),
      };

      const continued = recordOrder(from);
      await openWorkspaceFrom(from, file);
      await seen(continued, 'requirements');
      await answerDialog(from, 'Continue');
      await seen(continued, 'trust');
      await continued.stop();
      for (const name of continued.windows) {
        windows.add(name);
      }
      deepStrictEqual(
        [afterCancel, continued.order, continued.trustMessages],
        [
          {
            order: ['requirements'],
            title: true,
            open: true,
            folders: foldersBefore,
            containers: [],
            windows: [],
          },
          ['requirements', 'switched', 'trust'],
          [`${TRUST_START} workspace?`],
        ],
      );
    } finally {
      await closeAll(windows);
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-43 (c5549-workspace-reopen): Reopen in Container in an untrusted workspace window whose folder asks for more than the daemon has shows the trust dialog first and, after Trust Workspace & Continue, the requirements dialog; Cancel leaves the window local with no container', async () => {
    const {folder, file} = workspaceFolder('c5549-wr-b', {
      hostRequirements: {cpus: 4096, memory: '512gb'},
    });
    const windows = new Set<string>();
    try {
      const window = await openWorkspaceWindow(file);
      windows.add(window);
      const recording = recordOrder(window);
      const running = inWindow(window, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await seen(recording, 'trust');
      await answerDialog(window, 'Trust Workspace & Continue');
      await seen(recording, 'requirements');
      await answerDialog(window, 'Cancel');
      await running.catch(() => undefined);
      await settle();
      await recording.stop();
      deepStrictEqual(
        [
          recording.order,
          recording.trustMessages,
          (await windowState(window)).remoteName,
          await devContainersOf(folder),
        ],
        [['trust', 'requirements'], [`${TRUST_START} workspace?`], null, []],
      );
    } finally {
      await closeAll(windows);
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-53 (c5549-label-not-local): onto a folder, or a workspace file in it, whose not-local image alone records more CPUs than the daemon has, no registry lookup and no pull comes before the trust dialog and no requirements dialog shows; with the requirement in the folder’s own file, or in the label of an existing container for the folder, the dialog shows in the calling window before it switches', async () => {
    const repository = 'c5549-label-not-local';
    const reference = await labelledReference(repository);
    const labelOnly = devContainerFolder('c5549-ln-c', {
      name: 'c5549-ln-c',
      image: reference,
    });
    const {folder: workspaceOnly, file} = workspaceFolder('c5549-ln-d', {
      image: reference,
    });
    const ownFile = devContainerFolder('c5549-ln-e', {
      name: 'c5549-ln-e',
      image: reference,
      hostRequirements: {cpus: 4096},
    });
    const ownContainer = devContainerFolder('c5549-ln-f', {name: 'c5549-ln-f'});
    const windows = new Set<string>();

    /** Runs `open` from a fresh untrusted window and gives the record, the pulls and the registry's requests, up to the first dialog the record holds. */
    async function opened(
      label: string,
      open: (from: string) => Promise<unknown>,
    ): Promise<{
      order: Kind[];
      pulls: number;
      requests: number;
      from: string;
    }> {
      const from = await openFolderWindow(plainFolder(label));
      windows.add(from);
      const since = Math.floor(Date.now() / 1000);
      const before = await registryRequests(repository);
      const recording = recordOrder(from);
      await open(from);
      await waitFor(
        'the first dialog',
        () =>
          Promise.resolve(
            recording.order.includes('trust') ||
              recording.order.includes('requirements'),
          ),
        180_000,
      );
      const outcome = {
        order: [...recording.order],
        pulls: (await pullsOf(reference, since)).length,
        requests: (await registryRequests(repository)) - before,
        from,
      };
      await settle(3_000);
      await recording.stop();
      for (const name of recording.windows) {
        windows.add(name);
      }
      return outcome;
    }

    try {
      const folderCase = await opened('c5549-ln-a1', from =>
        openFolderFrom(from, labelOnly),
      );
      await closeAll(windows);
      const workspaceCase = await opened('c5549-ln-a2', from =>
        openWorkspaceFrom(from, file),
      );
      await closeAll(windows);
      const ownCase = await opened('c5549-ln-a3', from =>
        openFolderFrom(from, ownFile),
      );
      const ownAsked = (await openDialogs()).map(dialog => [
        dialog.name === ownCase.from,
        dialog.message,
      ]);
      await answerDialog(ownCase.from, 'Cancel');
      await closeAll(windows);
      await labelledContainerFor(ownContainer);
      const containerCase = await opened('c5549-ln-a4', from =>
        openFolderFrom(from, ownContainer),
      );
      const containerAsked = (await openDialogs()).map(dialog => [
        dialog.name === containerCase.from,
        dialog.message,
      ]);
      await answerDialog(containerCase.from, 'Cancel');
      deepStrictEqual(
        [
          [folderCase.order, folderCase.pulls, folderCase.requests],
          [workspaceCase.order, workspaceCase.pulls, workspaceCase.requests],
          [ownCase.order, ownAsked],
          [containerCase.order, containerAsked],
        ],
        [
          [['switched', 'trust'], 0, 0],
          [['switched', 'trust'], 0, 0],
          [['requirements'], [[true, REQUIREMENTS]]],
          [['requirements'], [[true, REQUIREMENTS]]],
        ],
      );
    } finally {
      await closeAll(windows);
      for (const folder of [labelOnly, workspaceOnly, ownFile, ownContainer]) {
        await removeContainers(folder);
      }
      await execFileAsync('docker', [
        'image',
        'rm',
        '--force',
        reference,
      ]).catch(() => undefined);
    }
  });
});
