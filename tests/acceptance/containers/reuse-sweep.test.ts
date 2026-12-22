import {deepStrictEqual} from 'node:assert';
import {mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  inWindow,
  reopenStarted,
  runLabelArguments,
  runScopedName,
  readUserSettings,
  reloadWindow,
  restoreUserSettings,
  userSettings,
  terminalBuffer,
  terminalNames,
  waitFor,
  variable,
  windowState,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerFolderDialog,
  chooseQuickPickItem,
  dialogOf,
  notificationCentre,
  notifications,
  panelShown,
  panelTerminalsOf,
  pressEscape,
  quickPickOf,
  rowDetails,
  primaryButtonOf,
  rowHoverText,
  rowMenuAction,
  rowMenuActionAfter,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {
  docker,
  idOf,
  iconReaches,
  rowsWhen,
  stateOf,
  VIEW,
  viewed,
} from '../windows/dev-containers-view.ts';
import {
  composeFolder,
  openedCompose,
  removeComposeContainers,
} from '../windows/compose-support.ts';
import {DEAD, engineSettingsAre} from '../windows/engine-fixture.ts';
import {connectedWindow, COUNTDOWN, eventually} from './resolve-support.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

/** The string of the editor's table that the failed-setup dialog shows, and F-0410's three buttons, sorted. */
const S034 = 'An error occurred setting up the container.';
const RECOVERY_BUTTONS = [...recoveryButtons()].sort();

/** How long a connect that ends in a dialog takes. */
const DIALOG_MILLISECONDS = 180_000;

/** The `StartedAt` of a container. */
function startedAtOf(container: string): Promise<string> {
  return docker('inspect', '-f', '{{.State.StartedAt}}', container);
}

/** The labels of the exact tier: the folder and its configuration file. */
function exactLabels(folder: string): string[] {
  return [
    `devcontainer.local_folder=${folder}`,
    `devcontainer.config_file=${path.join(folder, '.devcontainer', 'devcontainer.json')}`,
  ];
}

/** The label of the folder alone, which the lowest tier carries. */
function folderLabels(folder: string): string[] {
  return [`devcontainer.local_folder=${folder}`];
}

/** The labels of a container made by a release before the `devcontainer.*` labels. */
function legacyLabels(folder: string): string[] {
  return [`vsch.local.folder=${folder}`, 'vsch.quality=stable'];
}

/** The arguments, after `run` or `create`, of a container of the run named `container` that carries `labels` and mounts `folder`. */
function containerArguments(
  folder: string,
  container: string,
  labels: readonly string[],
): string[] {
  return [
    '--name',
    container,
    ...runLabelArguments(),
    ...labels.flatMap(label => ['--label', label]),
    '--volume',
    `${folder}:/workspaces/${path.basename(folder)}`,
    variable('HARNESS_DEVCONTAINER_IMAGE'),
    'sleep',
    '3600',
  ];
}

/**
 * Makes, with Docker itself, a container of the run that carries `labels`, the folder and configuration labels of
 * `folder` by default, and gives its name. It is left running, or stopped when `running` is false.
 */
async function labelled(
  folder: string,
  base: string,
  running: boolean,
  labels: readonly string[] = exactLabels(folder),
): Promise<string> {
  const container = runScopedName(base);
  await docker('run', '-d', ...containerArguments(folder, container, labels));
  if (!running) {
    await docker('stop', '--time', '1', container);
  }
  return container;
}

/** Makes, with Docker itself, a container of the run with the folder and configuration labels of `folder` that was created and never started, and gives its name. */
async function createdOnly(folder: string, base: string): Promise<string> {
  const container = runScopedName(base);
  await docker(
    'create',
    ...containerArguments(folder, container, exactLabels(folder)),
  );
  return container;
}

/** The indicator of window `name`, once it reads the disconnected state. */
function disconnectedIndicator(name: string): Promise<string> {
  return eventually(
    'the Disconnected indicator',
    async () => {
      const {text} = await statusItem(name, 'status.host');
      return text.startsWith('Disconnected from Dev Container')
        ? text
        : undefined;
    },
    60_000,
  );
}

/** Answers the dialog of window `name` with More Actions..., closes the quick pick it opens with Escape, and waits for the window to settle. */
async function settledByEscape(name: string): Promise<string> {
  await answerDialog(name, 'More Actions...');
  await waitForQuickPick(name, 30_000);
  await pressEscape(name);
  return disconnectedIndicator(name);
}

/** Unpauses `container`, whatever its state. */
async function unpaused(container: string): Promise<void> {
  await docker('unpause', container).catch(() => undefined);
}

/** The three texts F-0409 BR-7 forbids: the state of a container is never told to the user in these words. */
const STALE_TEXTS = [
  'Container is no longer running.',
  'Container is paused.',
  'Container no longer exists.',
];

/** The warning Attach shows before it lists anything: read in every state, it shows that the reads of a trigger's dialog reach the check. */
const ATTACH_WARNING = 'Attaching to a container may execute arbitrary code.';

/** The states of the folder's container that the triggers are run in. */
type ContainerState = 'exited' | 'paused' | 'removed';

/** The sources that read a window's terminals. */
const TERMINAL_SOURCES = ['terminal names', 'terminal buffer'];

/**
 * The triggers whose window, opened or reloaded onto a paused container, has no extension host to ask for its
 * terminals while it fails (#3979): their terminal sources are not read, and are told as unread.
 */
const PAUSED_WITHOUT_HOST = [
  'reload',
  'row Open in Container in Current Window',
];

/** The texts the scan found, and the sources it could not read (a source that cannot be read finds nothing, so it is named). */
interface ShownTexts {
  texts: string[];
  unread: string[];
}

/**
 * Every text in window `name`, and in the local window's Dev Containers view, that the extension could have put there.
 * A source in `skipped` is told as unread without being read: the read of a source that cannot answer waits for the
 * window's agent, which takes minutes.
 */
async function shownTexts(
  name: string,
  attempts = 1,
  skipped: readonly string[] = [],
): Promise<ShownTexts> {
  const texts: string[] = [];
  const unread: string[] = [];
  async function read(source: string, reading: () => Promise<string[]>) {
    if (skipped.includes(source)) {
      unread.push(source);
      return;
    }
    // A window that is still opening or reloading answers a read a moment later.
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        texts.push(...(await reading()));
        return;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    }
    unread.push(source);
  }
  await read('dialog', async () => {
    const dialog = await dialogOf(name);
    return [dialog?.message ?? '', dialog?.details ?? ''];
  });
  await read('notifications', () => notifications(name));
  await read('notification centre', () => notificationCentre(name));
  await read('view rows', async () => {
    const rows = await rowDetails('local', VIEW);
    if (rows === undefined) {
      throw new Error('the view is not drawn');
    }
    return rows.flatMap(entry => [
      entry.label,
      entry.description,
      entry.ariaLabel,
    ]);
  });
  await read('terminal names', () => terminalNames(name));
  await read('terminal buffer', async () => [await terminalBuffer(name)]);
  return {texts, unread};
}

/** Puts the container of `folder` in `state`. */
async function putIn(folder: string, state: ContainerState): Promise<void> {
  const [container = ''] = await devContainersOf(folder);
  if (state === 'exited') {
    await docker('stop', '--time', '1', container);
  } else if (state === 'paused') {
    await docker('pause', container);
  } else {
    await docker('rm', '--force', container);
  }
}

/** Waits until window `name` shows a dialog or has a working connection to a container. */
async function settledAfter(name: string): Promise<void> {
  await eventually(
    'a dialog or the connection',
    async () => {
      if ((await dialogOf(name)) !== undefined) {
        return true;
      }
      try {
        await inWindow(name, 'acceptance.agent.statFolder');
        return (await windowState(name)).remoteName === 'dev-container'
          ? true
          : undefined;
      } catch {
        return undefined;
      }
    },
    240_000,
  );
  await new Promise(resolve => setTimeout(resolve, 3000));
}

/** Closes the dialog of window `name`, if one is open. */
async function dismissed(name: string): Promise<void> {
  if ((await dialogOf(name).catch(() => undefined)) !== undefined) {
    await pressEscape(name);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

/** What a run of the triggers against one container tells. */
interface TriggerOutcome {
  triggers: string[];
  found: string[];
  unread: string[];
  /** Each trigger of the row: whether it ran, or the row it needs had already left the view. */
  rowTriggers: Array<[string, 'ran' | 'row gone']>;
  /** Whether the hover of the container's row held the state's own word at the first read of it. */
  hoverNamedState: boolean | undefined;
  /** Whether the row's accessible label, which is its label and its description and not its tooltip (#3769), left the state's word out at the first read of it. */
  labelWithoutState: boolean | undefined;
  /** Which branch the stale Stop took: whether the confirmation of F-0902 was asked; none where no stale Stop runs. */
  staleStopConfirmation: 'asked' | 'not asked' | undefined;
  attachDialogRead: boolean;
}

/** The word of the row's hover that names each state: the state as the tooltip words it. */
const HOVER_WORD: Record<ContainerState, string | undefined> = {
  exited: 'Exited',
  paused: 'Paused',
  removed: undefined,
};

/**
 * Runs each trigger the release builds against the container of a folder in `state`, and tells the triggers it ran,
 * the texts that said what the container's state is, the sources it could not read and the hover of the container's
 * row. A row trigger whose menu item or command is missing fails the run, unless the container is removed and the row
 * has left the view (R-59), which is recorded. With `compose`, the folder is a Compose project whose primary service
 * is the container.
 */
async function triggersIn(
  state: ContainerState,
  compose = false,
): Promise<TriggerOutcome> {
  const base = `c70-trig-${compose ? 'compose-' : ''}${state}`;
  const startedAt = Date.now();
  const outcome: TriggerOutcome = {
    triggers: [],
    found: [],
    unread: [],
    rowTriggers: [],
    hoverNamedState: undefined,
    labelWithoutState: undefined,
    staleStopConfirmation: undefined,
    attachDialogRead: false,
  };
  /** Where the container's row is among the rows with its label: a Compose project draws its folder row under it. */
  const rowPlace = compose ? {index: 0, count: 2} : undefined;
  /** Whether the container's row is in the Dev Containers view of window `window` now. */
  async function rowIsDrawn(window = 'local'): Promise<boolean> {
    return ((await rowDetails(window, VIEW)) ?? []).some(
      entry => entry.label === base,
    );
  }
  /** Picks the context menu item `item` of the container's row in window `window`. */
  function pick(
    item: string,
    window = 'local',
    place = rowPlace,
  ): Promise<void> {
    return rowMenuAction(window, VIEW, base, item, place);
  }
  /** Runs `action` on the container's row, or records that the row has left the view when the container is removed. */
  async function onRow(
    trigger: string,
    action: () => Promise<void>,
    window = 'local',
  ): Promise<void> {
    if (state === 'removed' && !(await rowIsDrawn(window))) {
      outcome.rowTriggers.push([trigger, 'row gone']);
      return;
    }
    await action();
    outcome.rowTriggers.push([trigger, 'ran']);
  }
  async function scanned(
    trigger: string,
    name: string,
    shownBefore: readonly string[] = [],
  ): Promise<void> {
    outcome.triggers.push(trigger);
    // A run cut at the row's time limit names the trigger it was in by the last of these lines.
    console.log(
      `${base}: ${trigger} read after ${String(Math.round((Date.now() - startedAt) / 1000))} s`,
    );
    if (trigger === 'attach') {
      outcome.attachDialogRead = shownBefore.some(text =>
        text.includes(ATTACH_WARNING),
      );
    }
    // A window opened onto the container answers its terminal reads a moment later.
    const shown = await shownTexts(
      name,
      trigger === 'row Open in Container in Current Window' ? 3 : 1,
      state === 'paused' && PAUSED_WITHOUT_HOST.includes(trigger)
        ? TERMINAL_SOURCES
        : [],
    );
    outcome.unread.push(...shown.unread.map(source => `${trigger}: ${source}`));
    // The hover is drawn after the mouse rests on the row: until one names the state, an empty read is read again.
    let hover = '';
    for (let attempt = 0; attempt < 3 && hover === ''; attempt += 1) {
      hover = (await rowIsDrawn())
        ? await rowHoverText('local', VIEW, base, rowPlace)
        : '';
      if (outcome.hoverNamedState !== undefined) {
        break;
      }
    }
    const label = (await rowDetails('local', VIEW))?.find(
      entry => entry.label === base,
    )?.ariaLabel;
    if (
      outcome.labelWithoutState === undefined &&
      label !== undefined &&
      HOVER_WORD[state] !== undefined
    ) {
      outcome.labelWithoutState = !label.includes(HOVER_WORD[state]);
    }
    if (
      outcome.hoverNamedState === undefined &&
      hover !== '' &&
      HOVER_WORD[state] !== undefined
    ) {
      outcome.hoverNamedState = hover.includes(HOVER_WORD[state]);
    }
    for (const text of [...shownBefore, ...shown.texts, hover]) {
      if (STALE_TEXTS.some(stale => text.includes(stale))) {
        outcome.found.push(`${trigger}: ${text}`);
      }
    }
  }
  const scene = compose
    ? await composeScene(base)
    : await connectedWindow(base);
  const {name, folder} = scene;
  console.log(
    `${base}: window open after ${String(Math.round((Date.now() - startedAt) / 1000))} s`,
  );
  try {
    await inWindow('local', 'workbench.view.remote');
    await rowsWhen('local', rows => rows.some(entry => entry.label === base));
    if (state === 'exited') {
      // The stale Stop of 7.E3: the row's menu is opened while the container runs, the container is killed outside, then
      // Stop is clicked at once, before the view has learnt of it: the confirmation is asked, and it is answered.
      await onRow('row stale Stop', async () => {
        const [container = ''] = await devContainersOf(folder);
        await rowMenuActionAfter('local', VIEW, base, 'Stop Container', () =>
          docker('kill', container).then(() => undefined),
        );
        const asked = await waitForDialog('local', 30_000).then(
          dialog => dialog,
          () => undefined,
        );
        outcome.staleStopConfirmation =
          asked === undefined ? 'not asked' : 'asked';
        if (asked !== undefined) {
          const stop = asked.buttons.find(label => label !== 'Cancel') ?? '';
          await answerDialog('local', stop);
        }
      });
      await new Promise(resolve => setTimeout(resolve, 2000));
      await scanned('row stale Stop', 'local');
      await dismissed('local');
    } else {
      await putIn(folder, state);
    }
    // The row's other actions.
    for (const label of ['Show Details', 'Inspect', 'Show Container Log']) {
      await onRow(`row ${label}`, () => pick(label));
      await new Promise(resolve => setTimeout(resolve, 2000));
      await scanned(`row ${label}`, 'local');
      await dismissed('local');
    }
    // The commands that list or clean the containers, run from the local window.
    for (const [trigger, command] of [
      ['attach', 'remote-containers.attachToRunningContainer'],
      ['clean up', 'remote-containers.cleanUpDevContainers'],
    ] as const) {
      await ranAndClosed('local', command, shown =>
        scanned(trigger, 'local', shown),
      );
      await dismissed('local');
    }
    await inWindow('local', 'remote-containers.explorerTargetsRefresh');
    await new Promise(resolve => setTimeout(resolve, 3000));
    await scanned('fresh discovery', name);
    // The connected window, whose container is no longer as it was: a new terminal and Rebuild Container in it.
    await ranAndClosed(name, 'workbench.action.terminal.new', shown =>
      scanned('new terminal', name, shown),
    );
    await dismissed(name);
    await inWindow(name, 'remote-containers.showContainerLog');
    await new Promise(resolve => setTimeout(resolve, 2000));
    await scanned('show container log', name);
    await reloadWindow(name);
    await settledAfter(name);
    await scanned('reload', name);
    await dismissed(name);
    // Rebuild Container in the window that lost its container reloads the window, so its command does not end.
    const rebuilding = inWindow(name, 'remote-containers.rebuildContainer');
    rebuilding.catch(() => undefined);
    await settledAfter(name);
    await scanned('rebuild in the window', name);
    await dismissed(name);
    await closeWindow(name);
    for (const [trigger, command] of [
      ['reopen', 'remote-containers.reopenInContainer'],
      ['rebuild', 'remote-containers.rebuildAndReopenInContainer'],
    ] as const) {
      const local = await openFolderWindow(folder);
      await putIn(folder, state).catch(() => undefined);
      const running = inWindow(local, command);
      running.catch(() => undefined);
      await settledAfter(local);
      await scanned(trigger, local);
      await dismissed(local);
      await closeWindow(local);
    }
    // Open in Container from the container's row, in a window opened on the folder: the last, since it may start it.
    const opener = await openFolderWindow(folder);
    await putIn(folder, state).catch((caught: unknown) => {
      console.log(
        `${base}: the container could not be put in its state: ${String(caught)}`,
      );
    });
    // A run whose view never draws the container names, by this line, what the folder had when the wait began.
    const held = await devContainersOf(folder);
    console.log(
      `${base}: containers of the folder before the view wait: ${JSON.stringify(
        await Promise.all(
          held.map(async each => [
            each,
            await docker(
              'inspect',
              '--format',
              '{{.Name}} {{.State.Status}}',
              each,
            ).catch(() => 'unreadable'),
          ]),
        ),
      )}`,
    );
    await inWindow(opener, 'workbench.view.remote');
    // The view draws the container as it ran first: its row is used once it shows the state it is in now. A removed
    // container's row may never come back, so that run waits only for the view to have drawn.
    await rowsWhen(opener, rows =>
      state === 'removed'
        ? rows.length > 0
        : rows.some(
            entry => entry.label === base && entry.icon !== 'vm-running',
          ),
    ).catch((caught: unknown) => {
      if (state !== 'removed') {
        throw caught;
      }
      return [];
    });
    await onRow(
      'row Open in Container in Current Window',
      // A Compose project draws the folder to open as a row of its own under the container's.
      () =>
        pick(
          'Open in Container in Current Window',
          opener,
          compose ? {index: 1, count: 2} : undefined,
        ),
      opener,
    );
    await settledAfter(opener).catch(() => undefined);
    await scanned('row Open in Container in Current Window', opener);
    await dismissed(opener);
    await closeWindow(opener).catch(() => undefined);
  } finally {
    await unpausedAll(folder);
    await removeContainers(folder);
    if (compose) {
      await removeComposeContainers();
    }
  }
  return outcome;
}

/** A Compose project on `base`'s folder, opened in a container window. */
async function composeScene(
  base: string,
): Promise<{name: string; folder: string}> {
  const folder = composeFolder({name: base, place: 'devcontainer'});
  const {name} = await openedCompose(folder);
  return {name, folder};
}

/**
 * Runs `command` in window `name`, waits until it shows a dialog or a pick or ends, lets `scan` read what is shown, and
 * closes what the command opened with Escape until the command has ended: a pick closed before it opened leaves the
 * command pending, and the window takes no other command until it ends.
 */
async function ranAndClosed(
  name: string,
  command: string,
  scan: (shown: string[]) => Promise<void>,
): Promise<void> {
  const progress: {ended: boolean; failure: Error | undefined} = {
    ended: false,
    failure: undefined,
  };
  inWindow(name, command).then(
    () => {
      progress.ended = true;
    },
    (error: unknown) => {
      progress.failure =
        error instanceof Error ? error : new Error(String(error));
      progress.ended = true;
    },
  );
  await eventually(
    'the command to show a dialog or a pick, or to end',
    async () =>
      progress.ended ||
      (await dialogOf(name).catch(() => undefined)) !== undefined ||
      (await quickPickOf(name).catch(() => undefined)) !== undefined
        ? true
        : undefined,
    30_000,
  ).catch(() => undefined);
  await new Promise(resolve => setTimeout(resolve, 1000));
  // A modal dialog holds up the reads of the rest of the window, so what the command shows is read first and the rest
  // once the command has ended.
  const dialog = await dialogOf(name).catch(() => undefined);
  const pick = await quickPickOf(name).catch(() => undefined);
  const shown = [
    dialog?.message ?? '',
    dialog?.details ?? '',
    pick?.placeholder ?? '',
    ...(pick?.items ?? []),
  ];
  for (let attempt = 0; attempt < 8 && !progress.ended; attempt += 1) {
    await pressEscape(name).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  if (!progress.ended || progress.failure !== undefined) {
    throw new Error(
      `${command} did not end when closed: ${progress.failure?.message ?? 'it stayed open'}`,
    );
  }
  await scan(shown);
}

/** Unpauses every container of `folder`. */
async function unpausedAll(folder: string): Promise<void> {
  for (const container of await devContainersOf(folder)) {
    await unpaused(container);
  }
}

describe('F-0409 discovery and reuse, the remaining rows (card coverage-70)', function () {
  this.timeout(900_000);

  it('F-0409 AC-24 (c70-duplicates): of two containers with the same labels the newer one is started and used, when both are exited, when the older one runs and when the older one is paused; the other is left as it was, and the container the extension chose is the one the CLI used', async () => {
    // The newer one wins whatever the older one's run state (BR-3), so a paused older one is no paused error.
    const outcomes: unknown[] = [];
    for (const olderState of ['exited', 'running', 'paused'] as const) {
      const base = `c70-dup-${olderState}`;
      const folder = devContainerFolder(base, {
        name: 'Duplicates',
        shutdownAction: 'none',
      });
      try {
        const older = await labelled(
          folder,
          `${base}-older`,
          olderState !== 'exited',
        );
        if (olderState === 'paused') {
          await docker('pause', older);
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
        const newer = await labelled(folder, `${base}-newer`, false);
        const olderStarted = await startedAtOf(older);
        const mark = containersLog().length;
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        outcomes.push({
          newer: await stateOf(newer),
          older: await stateOf(older),
          olderUntouched: (await startedAtOf(older)) === olderStarted,
          title: await windowTitle(name),
          otherChosen: containersLogSince(mark).filter(line =>
            / where \S+ was chosen$/u.test(line),
          ),
        });
        await closeWindow(name);
      } finally {
        await unpaused(runScopedName(`${base}-older`));
        await removeContainers(folder);
      }
    }
    deepStrictEqual(
      outcomes,
      (['exited', 'running', 'paused'] as const).map(olderState => ({
        newer: 'running',
        older: olderState,
        olderUntouched: true,
        title: `[c70-dup-${olderState} [Dev Container: Duplicates]]`,
        otherChosen: [],
      })),
    );
  });

  it('F-0409 AC-39 (c70-no-docker): with Docker unreachable and the folder’s container exited, connecting shows F-0202’s dialog with Show Log primary, creates no container and leaves the existing one exited', async () => {
    const folder = devContainerFolder('c70-no-docker', {name: 'No Docker'});
    try {
      const container = await labelled(folder, 'c70-no-docker', false);
      const saved = readUserSettings();
      await engineSettingsAre(saved, {'docker.host': DEAD});
      try {
        const name = await openFolderWindow(folder);
        // The command waits on its dialog, so the dialog is answered before the command is awaited.
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
        const primary = await primaryButtonOf(name);
        await answerDialog(name, 'Cancel');
        await running;
        deepStrictEqual(
          {
            message: dialog.message,
            details: dialog.details,
            buttons: [...dialog.buttons].sort(),
            primary,
            containers: await devContainersOf(folder),
            state: await stateOf(container),
          },
          {
            message: 'Docker returned an error.',
            details: 'Make sure the Docker daemon is running.',
            buttons: ['Cancel', 'Show Log'],
            primary: 'Show Log',
            containers: [(await idOf(container)).slice(0, 12)],
            state: 'exited',
          },
        );
        await closeWindow(name);
      } finally {
        restoreUserSettings(saved);
        await userSettings({});
      }
    } finally {
      await removeContainers(folder);
    }
  });
  it('F-0409 AC-36 (c70-paused-settles): a paused container after a Reopen in a profile that connected the folder shows F-0410’s dialog under the named title and Opening Remote..., and More Actions... then Escape leaves Disconnected from Dev Container: <name>, the title unchanged and the container paused', async () => {
    const folder = devContainerFolder('c70-paused', {
      name: 'Paused',
      shutdownAction: 'none',
    });
    let container: string | undefined;
    try {
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      [container] = await devContainersOf(folder);
      await closeWindow(first);
      await docker('pause', container ?? '');
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
      const shown = {
        dialog: [dialog.message, dialog.details, [...dialog.buttons].sort()],
        title: await windowTitle(name),
        indicator: (await statusItem(name, 'status.host')).text,
      };
      const settled = await settledByEscape(name);
      deepStrictEqual(
        {
          shown,
          settled,
          title: await windowTitle(name),
          state: await stateOf(container ?? ''),
        },
        {
          shown: {
            dialog: ['', S034, RECOVERY_BUTTONS],
            title: '[c70-paused [Dev Container: Paused]]',
            indicator: 'Opening Remote...',
          },
          settled: 'Disconnected from Dev Container: Paused',
          title: '[c70-paused [Dev Container: Paused]]',
          state: 'paused',
        },
      );
      await closeWindow(name);
    } finally {
      await unpaused(container ?? '');
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-11 (c70-countdown-reload): Reload Window on the countdown dialog of a paused container shows F-0410’s dialog under the same title, and More Actions... then Escape leaves Disconnected from Dev Container: <name> with the container still paused, and still paused 15 s later', async () => {
    const {name, containerId, folder} = await connectedWindow('c70-countdown');
    try {
      await docker('pause', containerId);
      const countdown = await eventually(
        'the countdown dialog',
        async () => {
          const shown = await dialogOf(name);
          return shown !== undefined && COUNTDOWN.test(shown.details)
            ? shown
            : undefined;
        },
        120_000,
      );
      await answerDialog(name, 'Reload Window');
      const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
      const shown = {
        countdown: COUNTDOWN.test(countdown.details),
        dialog: [dialog.message, dialog.details, [...dialog.buttons].sort()],
        title: await windowTitle(name),
      };
      const settled = await settledByEscape(name);
      const state = await stateOf(containerId);
      await new Promise(resolve => setTimeout(resolve, 15_000));
      deepStrictEqual(
        {shown, settled, state, later: await stateOf(containerId)},
        {
          shown: {
            countdown: true,
            dialog: ['', S034, RECOVERY_BUTTONS],
            title: '[c70-countdown [Dev Container: c70-countdown]]',
          },
          settled: 'Disconnected from Dev Container: c70-countdown',
          state: 'paused',
          later: 'paused',
        },
      );
      await closeWindow(name);
    } finally {
      await unpaused(containerId);
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-22 (c70-paused-reload-retry): Retry on the dialog that a reload of a paused container shows connects the window to the same container, running and not paused', async () => {
    const {name, containerId, folder} =
      await connectedWindow('c70-reload-retry');
    try {
      await docker('pause', containerId);
      await eventually(
        'the countdown dialog',
        async () => {
          const shown = await dialogOf(name);
          return shown !== undefined && COUNTDOWN.test(shown.details)
            ? shown
            : undefined;
        },
        120_000,
      );
      await answerDialog(name, 'Reload Window');
      const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
      const before = [
        dialog.message,
        dialog.details,
        [...dialog.buttons].sort(),
      ];
      const pausedBefore = await stateOf(containerId);
      await answerDialog(name, 'Retry');
      await connectedToContainer(name, DIALOG_MILLISECONDS);
      const outcome = {
        before,
        pausedBefore,
        containers: await devContainersOf(folder),
        state: await stateOf(containerId),
        paused: await docker('inspect', '-f', '{{.State.Paused}}', containerId),
        dialog: await dialogOf(name),
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        before: ['', S034, RECOVERY_BUTTONS],
        pausedBefore: 'paused',
        containers: [containerId],
        state: 'running',
        paused: 'false',
        dialog: undefined,
      });
    } finally {
      await unpaused(containerId);
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-13 (c70-paused-unknown): a paused container of a folder this profile never connected gives the same dialog, and More Actions... then Escape leaves the window with the unnamed title and indicator, the Dev Containers log terminal the only terminal and shown in the open Terminal panel, no notification, and the container paused, then and 15 s later', async () => {
    const folder = devContainerFolder('c70-unknown', {
      name: 'Unknown',
      shutdownAction: 'none',
    });
    try {
      const container = await labelled(folder, 'c70-unknown', true);
      await docker('pause', container);
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
      const settled = await settledByEscape(name);
      const state = await stateOf(container);
      await new Promise(resolve => setTimeout(resolve, 15_000));
      deepStrictEqual(
        {
          dialog: [dialog.message, dialog.details, [...dialog.buttons].sort()],
          settled,
          title: await windowTitle(name),
          terminals: await terminalNames(name),
          panelShown: await panelShown(name),
          panelTerminals: await panelTerminalsOf(name),
          notifications: await notifications(name),
          state,
          later: await stateOf(container),
        },
        {
          dialog: ['', S034, RECOVERY_BUTTONS],
          settled: 'Disconnected from Dev Container',
          title: '[c70-unknown [Dev Container]]',
          terminals: ['Dev Containers'],
          panelShown: true,
          panelTerminals: ['Dev Containers'],
          notifications: [],
          state: 'paused',
          later: 'paused',
        },
      );
      await closeWindow(name);
    } finally {
      await unpaused(runScopedName('c70-unknown'));
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-34 (c4397-reload-local-title): by BR-9, a folder this profile never connected keeps the local title while the dialog is open, the unnamed one after Escape, and the local one again while the dialog of a reload after an edit is open, the container still paused', async () => {
    const configuration = {name: 'Reload', shutdownAction: 'none'};
    const folder = devContainerFolder('c4397-reload', configuration);
    try {
      const container = await labelled(folder, 'c4397-reload', true);
      await docker('pause', container);
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      await waitForDialog(name, DIALOG_MILLISECONDS);
      const whileOpen = await windowTitle(name);
      await settledByEscape(name);
      const afterEscape = await windowTitle(name);
      devContainerFolder('c4397-reload', {
        ...configuration,
        containerEnv: {EDITED: 'true'},
      });
      await reloadWindow(name);
      await waitForDialog(name, DIALOG_MILLISECONDS);
      deepStrictEqual(
        {
          whileOpen,
          afterEscape,
          afterReload: await windowTitle(name),
          containers: await devContainersOf(folder),
          state: await stateOf(container),
        },
        {
          whileOpen: '[c4397-reload]',
          afterEscape: '[c4397-reload [Dev Container]]',
          afterReload: '[c4397-reload]',
          containers: [(await idOf(container)).slice(0, 12)],
          state: 'paused',
        },
      );
      await closeWindow(name);
    } finally {
      await unpaused(runScopedName('c4397-reload'));
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-38 (c70-open-twice): an empty window that runs Open Folder in Container on the folder of a connected window stays empty, and the container is not stopped, restarted or replaced', async () => {
    const {name, containerId, folder} = await connectedWindow('c70-twice');
    try {
      await connectedToContainer(name);
      const before = {
        id: await idOf(containerId),
        started: await startedAtOf(containerId),
      };
      const running = inWindow('local', 'remote-containers.openFolder');
      running.catch(() => undefined);
      await answerFolderDialog('local', folder);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(
        {
          emptyFolders: (await windowState('local')).folders,
          remoteName: (await windowState(name)).remoteName,
          containers: await devContainersOf(folder),
          id: await idOf(containerId),
          started: await startedAtOf(containerId),
          state: await stateOf(containerId),
        },
        {
          emptyFolders: [],
          remoteName: 'dev-container',
          containers: [before.id.slice(0, 12)],
          id: before.id,
          started: before.started,
          state: 'running',
        },
      );
      await closeWindow(name);
    } finally {
      // The folder dialog the empty window's command opened stays open when the row stops before it answers it, and its
      // command waits on it for as long as the window lives.
      await pressEscape('local').catch(() => undefined);
      await removeContainers(folder);
    }
  });
  it('F-0409 AC-17 (c70-subfolder-part): a sub-folder opened from a window connected to its parent folder uses the parent’s container and opens at the sub-folder’s path inside it', async () => {
    const {name, containerId, folder} = await connectedWindow('c70-parent');
    mkdirSync(path.join(folder, 'inner'), {recursive: true});
    try {
      const [parentUri = ''] = (await windowState(name)).folders;
      const before = activations('inner');
      await inWindow(name, 'acceptance.agent.openWindow', `${parentUri}/inner`);
      await waitFor(
        'the window of the sub-folder to activate',
        () => activations('inner') > before,
        120_000,
      );
      await connectedToContainer('inner');
      const opened = await windowState('inner');
      deepStrictEqual(
        {
          remoteName: opened.remoteName,
          folders: opened.folders.map(
            entry => new URL(decodeURIComponent(entry)).pathname,
          ),
          containers: await devContainersOf(folder),
          ofSubFolder: await devContainersOf(path.join(folder, 'inner')),
          state: await stateOf(containerId),
        },
        {
          remoteName: 'dev-container',
          folders: ['/workspaces/c70-parent/inner'],
          containers: [(await idOf(containerId)).slice(0, 12)],
          ofSubFolder: [],
          state: 'running',
        },
      );
      await closeWindow('inner');
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });
  it('F-0409 AC-37 (c70-tiers): of exited containers of different tiers the legacy labels win over the exact pair and the exact pair over the folder label alone, whether the winner is older or newer; the losers stay exited and nothing is created', async () => {
    const cases = [
      {
        name: 'legacy-older',
        older: legacyLabels,
        newer: exactLabels,
        wins: 'older',
        counted: 1,
      },
      {
        name: 'legacy-newer',
        older: exactLabels,
        newer: legacyLabels,
        wins: 'newer',
        counted: 1,
      },
      {
        name: 'exact-older',
        older: exactLabels,
        newer: folderLabels,
        wins: 'older',
        counted: 2,
      },
      {
        name: 'exact-newer',
        older: folderLabels,
        newer: exactLabels,
        wins: 'newer',
        counted: 2,
      },
    ] as const;
    const outcomes: Record<string, unknown> = {};
    for (const each of cases) {
      const base = `c70-tier-${each.name}`;
      const folder = devContainerFolder(base, {
        name: 'Tiers',
        shutdownAction: 'none',
      });
      try {
        const older = await labelled(
          folder,
          `${base}-older`,
          false,
          each.older(folder),
        );
        await new Promise(resolve => setTimeout(resolve, 1500));
        const newer = await labelled(
          folder,
          `${base}-newer`,
          false,
          each.newer(folder),
        );
        const [winner, loser] =
          each.wins === 'older' ? [older, newer] : [newer, older];
        const loserStarted = await startedAtOf(loser);
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        outcomes[each.name] = {
          winner: await stateOf(winner),
          loser: await stateOf(loser),
          loserUntouched: (await startedAtOf(loser)) === loserStarted,
          countedForFolder: (await devContainersOf(folder)).length,
        };
        await closeWindow(name);
      } finally {
        await removeContainers(folder);
      }
    }
    function expected(counted: number): Record<string, unknown> {
      return {
        winner: 'running',
        loser: 'exited',
        loserUntouched: true,
        countedForFolder: counted,
      };
    }
    deepStrictEqual(outcomes, {
      'legacy-older': expected(1),
      'legacy-newer': expected(1),
      'exact-older': expected(2),
      'exact-newer': expected(2),
    });
  });

  /** Opens `folder` and reopens it in a container of the configuration the picker lists as `configuration`, and gives the window. */
  async function connectedThrough(
    folder: string,
    configuration: string,
  ): Promise<string> {
    const name = await openFolderWindow(folder);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    await waitForQuickPick(name, 60_000);
    await chooseQuickPickItem(name, configuration);
    await running.catch(() => undefined);
    await connectedToContainer(name, 300_000);
    return name;
  }

  it('F-0409 AC-15 (c70-other-configuration): a folder opened with a second configuration gets a container of its own and the first one is not started, stopped or removed, whether it was exited or running; opened with the first again, its original container is used', async () => {
    const passes: Record<string, unknown> = {};
    for (const firstRunning of [false, true]) {
      const label = firstRunning ? 'running' : 'exited';
      const folder = devContainerFolder(`c70-other-config-${label}`, {
        name: 'Config A',
        shutdownAction: 'none',
      });
      const other = path.join(
        folder,
        '.devcontainer',
        'other',
        'devcontainer.json',
      );
      mkdirSync(path.dirname(other), {recursive: true});
      writeFileSync(
        other,
        JSON.stringify({
          name: 'Config B',
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: runLabelArguments(),
          shutdownAction: 'none',
        }),
      );
      try {
        const first = await connectedThrough(folder, 'Config A');
        const [containerA = ''] = await devContainersOf(folder);
        await closeWindow(first);
        if (!firstRunning) {
          await docker('stop', '--time', '1', containerA);
        }
        const startedBefore = await startedAtOf(containerA);
        const second = await connectedThrough(folder, 'Config B');
        const afterB = {
          indicator: (await statusItem(second, 'status.host')).text,
          first: await stateOf(containerA),
          firstStartedAt: (await startedAtOf(containerA)) === startedBefore,
          containers: (await devContainersOf(folder)).length,
        };
        const [containerB = ''] = (await devContainersOf(folder)).filter(
          each => !containerA.startsWith(each) && !each.startsWith(containerA),
        );
        await closeWindow(second);
        if (containerB !== '') {
          await docker('stop', '--time', '1', containerB);
        }
        const third = await connectedThrough(folder, 'Config A');
        passes[label] = {
          afterB,
          afterAgain: {
            indicator: (await statusItem(third, 'status.host')).text,
            first: await stateOf(containerA),
            firstStartedAtKept:
              (await startedAtOf(containerA)) === startedBefore,
            second: containerB === '' ? 'none' : await stateOf(containerB),
            containers: (await devContainersOf(folder)).length,
          },
          differentContainers: containerB !== '',
        };
        await closeWindow(third);
      } finally {
        await removeContainers(folder);
      }
    }
    deepStrictEqual(passes, {
      exited: {
        afterB: {
          indicator: 'Dev Container: Config B',
          first: 'exited',
          firstStartedAt: true,
          containers: 2,
        },
        afterAgain: {
          indicator: 'Dev Container: Config A',
          first: 'running',
          firstStartedAtKept: false,
          second: 'exited',
          containers: 2,
        },
        differentContainers: true,
      },
      running: {
        afterB: {
          indicator: 'Dev Container: Config B',
          first: 'running',
          firstStartedAt: true,
          containers: 2,
        },
        afterAgain: {
          indicator: 'Dev Container: Config A',
          first: 'running',
          firstStartedAtKept: true,
          second: 'exited',
          containers: 2,
        },
        differentContainers: true,
      },
    });
  });

  it('F-0409 AC-28 (c70-symlink): a folder opened through a symbolic link gets a new container labelled with the link path, and the container labelled with the real path stays exited', async () => {
    const folder = devContainerFolder('c70-real', {
      name: 'Link',
      shutdownAction: 'none',
    });
    const link = path.join(variable('HARNESS_RUN_FOLDER'), 'c70-link');
    symlinkSync(folder, link);
    try {
      const real = await labelled(folder, 'c70-real', false);
      const realStarted = await startedAtOf(real);
      const name = await openFolderWindow(link);
      await reopenInContainer(name);
      const [made = ''] = await devContainersOf(link);
      const outcome = {
        madeLabel:
          made === ''
            ? ''
            : await docker(
                'inspect',
                '-f',
                '{{index .Config.Labels "devcontainer.local_folder"}}',
                made,
              ),
        made: (await devContainersOf(link)).length,
        real: await stateOf(real),
        realUntouched: (await startedAtOf(real)) === realStarted,
        realStillTheOnlyOfItsPath: (await devContainersOf(folder)).length,
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        madeLabel: link,
        made: 1,
        real: 'exited',
        realUntouched: true,
        realStillTheOnlyOfItsPath: 1,
      });
    } finally {
      await removeContainers(link);
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-2 (c70-created): a container that was created and never started is the one started, with its id, and no other is made', async () => {
    const folder = devContainerFolder('c70-created', {
      name: 'Created One',
      shutdownAction: 'none',
    });
    try {
      const created = await createdOnly(folder, 'c70-created');
      const before = await stateOf(created);
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const outcome = {
        before,
        after: await stateOf(created),
        containers: (await devContainersOf(folder)).length,
        title: await windowTitle(name),
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        before: 'created',
        after: 'running',
        containers: 1,
        title: '[c70-created [Dev Container: Created One]]',
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-3 (c70-create-quiet): a folder with no container gets a new one from the image that is already there, with no dialog, no notification of its own and no build line', async () => {
    const folder = devContainerFolder('c70-create-quiet', {
      name: 'Create Quiet',
      shutdownAction: 'none',
    });
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      await new Promise(resolve => setTimeout(resolve, 3000));
      const [made = ''] = await devContainersOf(folder);
      const outcome = {
        containers: (await devContainersOf(folder)).length,
        image: await docker('inspect', '-f', '{{.Config.Image}}', made),
        dialog: await dialogOf(name),
        centre: (await notificationCentre(name)).filter(
          text => !/^(Connecting|Reading|Configuring) /.test(text),
        ),
        builds: containersLogSince(mark).filter(line => /^#\d+ /.test(line)),
      };
      await closeWindow(name);
      deepStrictEqual(outcome, {
        containers: 1,
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        dialog: undefined,
        centre: [],
        builds: [],
      });
    } finally {
      await removeContainers(folder);
    }
  });

  /** The triggers every state of the container is run through, in the order they are run. */
  const TRIGGERS = [
    'row Show Details',
    'row Inspect',
    'row Show Container Log',
    'attach',
    'clean up',
    'fresh discovery',
    'new terminal',
    'show container log',
    'reload',
    'rebuild in the window',
    'reopen',
    'rebuild',
    'row Open in Container in Current Window',
  ];

  /** The triggers that act on the container's row, in the order they are run. */
  const ROW_TRIGGERS = [
    'row Show Details',
    'row Inspect',
    'row Show Container Log',
    'row Open in Container in Current Window',
  ];

  async function everyTriggerShowsNoStateText(
    state: ContainerState,
    compose = false,
  ): Promise<void> {
    const outcome = await triggersIn(state, compose);
    // The exited run starts with the stale Stop of 7.E3: Stop on a row drawn while the container ran.
    const stale = state === 'exited' ? ['row stale Stop'] : [];
    deepStrictEqual(
      {
        ...outcome,
        // A window reloaded or opened onto a paused container has no extension host to ask for its terminals while it fails (#3979).
        unread: outcome.unread.filter(
          source =>
            state !== 'paused' ||
            !PAUSED_WITHOUT_HOST.flatMap(trigger =>
              TERMINAL_SOURCES.map(each => `${trigger}: ${each}`),
            ).includes(source),
        ),
        // A removed container's row may already have left the view (R-59): it ran, or it was gone, and is told.
        rowTriggers: outcome.rowTriggers.map(([trigger, result]) => [
          trigger,
          state === 'removed' ? 'ran or row gone' : result,
        ]),
      },
      {
        triggers: [...stale, ...TRIGGERS],
        found: [],
        unread: [],
        rowTriggers: [...stale, ...ROW_TRIGGERS].map(trigger => [
          trigger,
          state === 'removed' ? 'ran or row gone' : 'ran',
        ]),
        // Where the row is drawn, its hover names the state: the first hover read says Exited or Paused.
        // The hover is the positive control: it names the state, on the Compose row too; the row's accessible label is its label and description, so it leaves the state out.
        hoverNamedState: state === 'removed' ? undefined : true,
        labelWithoutState: state === 'removed' ? undefined : true,
        staleStopConfirmation: state === 'exited' ? 'asked' : undefined,
        attachDialogRead: true,
      },
    );
  }

  it('F-0409 AC-14 (c70-no-state-text-exited-part): the row’s actions (the stale Stop, Show Details, Inspect, Show Container Log, Open in Container), Attach, Clean Up, fresh discovery, a new terminal, Rebuild Container, Show Container Log, a reload, Reopen and Rebuild and Reopen, each against an exited container, show none of the three container-state texts in a dialog, a notification, a view row, its drawn hover or a terminal, and every source was read', async () => {
    await everyTriggerShowsNoStateText('exited');
  });

  it('F-0409 AC-14 (c70-no-state-text-paused-part): the row’s actions (the stale Stop, Show Details, Inspect, Show Container Log, Open in Container), Attach, Clean Up, fresh discovery, a new terminal, Rebuild Container, Show Container Log, a reload, Reopen and Rebuild and Reopen, each against a paused container, show none of the three container-state texts in a dialog, a notification, a view row, its drawn hover or a terminal, and every source was read', async () => {
    await everyTriggerShowsNoStateText('paused');
  });

  it('F-0409 AC-14 (c70-no-state-text-removed-part): the row’s actions (the stale Stop, Show Details, Inspect, Show Container Log, Open in Container), Attach, Clean Up, fresh discovery, a new terminal, Rebuild Container, Show Container Log, a reload, Reopen and Rebuild and Reopen, each against a removed container, show none of the three container-state texts in a dialog, a notification, a view row, its drawn hover or a terminal, and every source was read', async () => {
    await everyTriggerShowsNoStateText('removed');
  });

  /**
   * Clicks `item` on the row of a container whose menu was opened while it was `drawn` and which `outside` then changed
   * to the other state: the confirmation of a Stop is answered. It tells what the window then showed: the menu's offer, the confirmation,
   * a dialog or notice left, the container's state, the row's icon, and the container-state texts and unread sources.
   */
  async function staleRowItem(
    base: string,
    item: 'Start Container' | 'Stop Container',
  ) {
    const start = item === 'Start Container';
    const {name, folder} = await connectedWindow(base, {
      shutdownAction: 'none',
    });
    try {
      const [container = ''] = await devContainersOf(folder);
      await closeWindow(name);
      if (start) {
        await docker('stop', '--time', '1', container);
      }
      await viewed(base);
      await iconReaches('local', base, start ? 'vm' : 'vm-running');
      // The menu is opened while the container is as drawn; it is changed outside; then the item is clicked.
      let confirmation:
        {detail: string | undefined; buttons: string[]} | undefined;
      const offered = await rowMenuActionAfter(
        'local',
        VIEW,
        base,
        item,
        async () => {
          await (start
            ? docker('start', container)
            : docker('stop', '--time', '1', container));
        },
      );
      if (!start) {
        const asked = await waitForDialog('local', 30_000);
        confirmation = {detail: asked.details, buttons: asked.buttons};
        await answerDialog('local', item);
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
      await iconReaches('local', base, start ? 'vm-running' : 'vm');
      const shown = await shownTexts('local');
      return {
        offered: offered.includes(item),
        confirmation,
        dialog: await dialogOf('local'),
        notices: [
          ...(await notifications('local')),
          ...(await notificationCentre('local')),
        ],
        state: await stateOf(container),
        stateTexts: shown.texts.filter(text =>
          STALE_TEXTS.some(stale => text.includes(stale)),
        ),
        unread: shown.unread,
      };
    } finally {
      await removeContainers(folder);
    }
  }

  it('F-0409 AC-16 (c70-stale-start): Start Container on a row drawn while its container was exited, after the container was started outside, finishes with no dialog and no message, the row’s icon then matches Docker’s state, and no container-state text shows', async () => {
    deepStrictEqual(await staleRowItem('c70-stale-start', 'Start Container'), {
      offered: true,
      confirmation: undefined,
      dialog: undefined,
      notices: [],
      state: 'running',
      stateTexts: [],
      unread: [],
    });
  });

  it('F-0409 AC-16 (c70-stale-stop): Stop Container on a row drawn while its container ran, after the container was stopped outside, asks Stop c70-stale-stop?, finishes with no error and no message, the row’s icon then matches Docker’s state, and no container-state text shows', async () => {
    deepStrictEqual(await staleRowItem('c70-stale-stop', 'Stop Container'), {
      offered: true,
      confirmation: {
        detail: 'Stop c70-stale-stop?',
        buttons: coreButtons(['Cancel', 'Stop Container']),
      },
      dialog: undefined,
      notices: [],
      state: 'exited',
      stateTexts: [],
      unread: [],
    });
  });

  it('F-0409 AC-14 (c70-no-state-text-compose-paused-part): the same triggers against a Compose dev container whose primary service is paused show none of the three container-state texts in a dialog, a notification, a view row or a terminal, and its hover names the state while its label leaves the state out', async () => {
    await everyTriggerShowsNoStateText('paused', true);
  });
});
