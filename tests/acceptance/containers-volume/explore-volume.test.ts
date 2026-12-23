/**
 * @fileoverview Explore a Volume in a Dev Container (card containers-155, part B): a volume is opened in the shared
 * Alpine definition, or the configured bootstrap image's, found again by its labels, untrusted, and left stopped when its
 * window goes. Rows are prefixed `c155-` and `c4200-`.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {createServer, type Server, type Socket} from 'node:net';
import {chmodSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {promisify} from 'node:util';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  editorProduct,
  hexOf,
  inWindow,
  isOpen,
  isTrusted,
  nextEmptyWindow,
  openEmptyWindows,
  openWindowNames,
  readUserSettings,
  reloadWindow,
  reloadingAction,
  reloadingCommand,
  restoreUserSettings,
  runScopedName,
  startInWindow,
  userSettings,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {docker, stateOf} from '../windows/dev-containers-view.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  clickButton,
  detailedQuickPickRows,
  editorTabNames,
  folderDialogFacts,
  folderDialogOpen,
  dialogOf,
  hasStatusItem,
  forgetToasts,
  notificationProgress,
  pageText,
  statusBarText,
  statusItem,
  windowTitle,
  inputBoxOf,
  notificationCentre,
  notifications,
  pressEnter,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  rememberPage,
  waitForDialog,
  toastsSeen,
  watchToasts,
  waitForDialogReading,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  fillVolume,
  surfaceTexts,
  VOLUME_CONTENTS,
} from '../windows/volume-contents.ts';
import type {DialogReading} from '../windows/dialog-reading.ts';

/** The window of an explored volume is named after the folder `/volume`. */
const WINDOW = 'volume';

/** The explore window's title before the resolve registers its label: the volume's name alone. */
const BARE_TITLE = '[volume]';

/** The explore window's title once the resolve has registered the label of its kind. */
const EXPLORE_TITLE = '[volume [Inspect Volume]]';

/** The members of a payload's `settings` that a run's engine variables pin, with the variable each comes from. */
const PINNED_VARIABLES = [
  ['context', 'DOCKER_CONTEXT'],
  ['host', 'DOCKER_HOST'],
  ['certPath', 'DOCKER_CERT_PATH'],
  ['tlsVerify', 'DOCKER_TLS_VERIFY'],
] as const;

/** The `settings` member the engine variables of this run give a payload, as the command pins them: none when the run sets none. */
function pinnedSettings(): {settings?: Record<string, string>} {
  const pinned = PINNED_VARIABLES.flatMap(
    ([member, name]): Array<[string, string]> => {
      const value = process.env[name];
      return value === undefined || value === '' ? [] : [[member, value]];
    },
  );
  return pinned.length === 0 ? {} : {settings: Object.fromEntries(pinned)};
}

/**
 * The address of the window that explores the volume `volumeName`, as the command opens it: the payload carries the
 * engine the run pins, as the command's own does, so that exploring the volume again from its window is the same address
 * and not another one, which the editor would open instead of leaving the window as it is.
 */
function exploreUri(volumeName: string): string {
  return `vscode-remote://dev-container+${hexOf({
    repositoryPath: '',
    volumeName,
    folder: 'volume',
    inspectVolume: true,
    ...pinnedSettings(),
  })}/volume`;
}

/** The ids of the containers that carry the label `vsch.local.volume=<volumeName>`, stopped or not. */
async function explorersOf(volumeName: string): Promise<string[]> {
  const output = await docker(
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    '--filter',
    `label=vsch.local.volume=${volumeName}`,
  );
  return output === '' ? [] : output.split('\n');
}

/** "Within about 30 seconds" of a close, as a row measures it: the 30 s of the criterion and a margin for the polling. */
const ABOUT_30_SECONDS = 35_000;

/** What the remote indicator of window `name` reads, once it has left `Opening Remote...`. */
async function indicatorOf(name: string): Promise<string> {
  await waitFor(
    'the remote indicator to settle',
    async () =>
      !(await statusBarText(name, 'status.host')).includes('Opening Remote'),
    30_000,
  );
  return statusBarText(name, 'status.host');
}

/** The time at which the container `container` last started, as the engine reports it. */
async function startedAtOf(container: string): Promise<string> {
  return docker('inspect', container, '--format', '{{.State.StartedAt}}');
}

/** Opens the explore window of `volumeName`. */
async function exploreOpened(volumeName: string): Promise<void> {
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    exploreUri(volumeName),
  );
}

/** Opens the explore window of `volumeName` and waits until it is connected. */
async function explored(volumeName: string): Promise<void> {
  await exploreOpened(volumeName);
  await connectedToContainer(WINDOW, 900_000);
}

/** Explores `next` from the window that explores another volume in `previous`: the first container stops, and the window connects to the second. */
async function exploreNext(previous: string, next: string): Promise<void> {
  await startInWindow(WINDOW, EXPLORE);
  await waitForQuickPick(WINDOW, 60_000);
  await chooseQuickPickRow(WINDOW, ` ${next}`);
  await waitFor(
    'the first container to stop',
    async () => (await stateOf(previous)) === 'exited',
    120_000,
  );
  await connectedToContainer(WINDOW, 900_000);
}

/** A glibc image the registry serves, in which the server runs, and which no definition of ours names. */
const WORKING_IMAGE = 'debian:bookworm-slim';

/** An image that no registry serves: nothing listens on port 9 of the loopback address. */
const ABSENT_IMAGE = '127.0.0.1:9/c4200-absent:1';

/** A socket path other than the default, which neither definition mounts. */
const OTHER_SOCKET = '/tmp/c4200-socket/docker.sock';

/** The detail of F-0410's generic dialog (S034). */
const SETUP_FAILED = 'An error occurred setting up the container.';

/** Sets the helpers' settings for one row, and returns the user settings to restore after it. */
async function helperSettings(
  values: Record<string, unknown>,
): Promise<string | undefined> {
  const before = readUserSettings();
  await userSettings(values);
  return before;
}

describe('Explore a Volume in a Dev Container (card containers-155)', function () {
  this.timeout(1_800_000);
  const volumes: string[] = [];

  afterEach(async () => {
    await closeWindow(WINDOW).catch(() => undefined);
    for (const name of volumes.splice(0)) {
      for (const container of await explorersOf(name)) {
        await docker('rm', '-f', container).catch(() => undefined);
      }
      await docker('volume', 'rm', '-f', name).catch(() => undefined);
    }
  });

  it('F-0705 AC-8, AC-11, AC-12, AC-17 (c155-explore): a plain volume opens as root with the volume at /volume and no Docker socket, in Restricted Mode, in a container with the base image’s labels and a last metadata entry that adds no Feature, the same volume again runs the same container, and another volume gets its own', async () => {
    const first = runScopedName('c155-first');
    const second = runScopedName('c155-second');
    volumes.push(first, second);
    await docker('volume', 'create', first);
    await docker('volume', 'create', second);
    await explored(first);
    const [container] = await explorersOf(first);
    const inspected = JSON.parse(
      await docker('inspect', container ?? '', '--format', '{{json .}}'),
    ) as {
      Config: {Labels: Record<string, string>};
      Mounts: Array<{Type: string; Name?: string; Destination: string}>;
    };
    const trusted = await isTrusted(WINDOW);
    const metadata = JSON.parse(
      inspected.Config.Labels['devcontainer.metadata'] ?? '[]',
    ) as Array<{id?: string; features?: unknown; remoteUser?: string}>;
    await closeWindow(WINDOW);
    await explored(first);
    const again = await explorersOf(first);
    await closeWindow(WINDOW);
    await explored(second);
    deepStrictEqual(
      {
        mounts: inspected.Mounts.filter(
          mount => mount.Destination === '/volume',
        ).map(mount => [mount.Type, mount.Name]),
        cache: inspected.Mounts.filter(
          mount => mount.Destination === '/vscode',
        ).map(mount => [mount.Type, mount.Name]),
        socket: inspected.Mounts.some(mount =>
          mount.Destination.includes('docker.sock'),
        ),
        remoteUser: metadata.at(-1)?.remoteUser,
        lastEntryAddsNoFeature:
          metadata.at(-1)?.id === undefined &&
          metadata.at(-1)?.features === undefined,
        labels: [
          'dev.containers.id',
          'dev.containers.release',
          'dev.containers.variant',
        ].map(name => inspected.Config.Labels[name]),
        trusted,
        again: again.length === 1 && again[0] === container,
        other: (await explorersOf(second)).length,
      },
      {
        mounts: [['volume', first]],
        cache: [['volume', 'vscode']],
        socket: false,
        remoteUser: 'root',
        lastEntryAddsNoFeature: true,
        labels: ['base-alpine', 'v0.4.17', '3.20'],
        trusted: false,
        again: true,
        other: 1,
      },
    );
  });

  it('F-0504 AC-12 (c-5769-explore-empty): exploring an empty volume opens the folder volume, the status bar reads Inspect Volume, and File > Open Recent has the entry volume [Dev Container]', async () => {
    const empty = runScopedName('c5769-empty');
    volumes.push(empty);
    await docker('volume', 'create', empty);
    await explored(empty);
    const status = (await statusItem(WINDOW, 'status.host')).text;
    const title = await windowTitle(WINDOW);
    await startInWindow(WINDOW, 'workbench.action.openRecent');
    await waitForQuickPick(WINDOW, 30_000);
    await new Promise(resolve => setTimeout(resolve, 2000));
    const recents = (await detailedQuickPickRows(WINDOW)).map(
      entry => entry.label,
    );
    await pressEscape(WINDOW);
    await closeWindow(WINDOW);
    deepStrictEqual(
      {
        status: status.replace(/^[^A-Za-z]+/u, ''),
        folder: title.includes(EXPLORE_TITLE),
        recent: recents[0],
      },
      {
        status: 'Inspect Volume',
        folder: true,
        recent: 'volume [Dev Container]',
      },
    );
  });

  it('F-0705 AC-31 (c155-trust-again): a volume whose window was trusted opens trusted again in a new container after its stopped container is removed, and another volume still opens in Restricted Mode', async () => {
    const trusted = runScopedName('c155-trusted');
    const other = runScopedName('c155-untrusted');
    volumes.push(trusted, other);
    await docker('volume', 'create', trusted);
    await docker('volume', 'create', other);
    await explored(trusted);
    const [first = ''] = await explorersOf(trusted);
    const before = await isTrusted(WINDOW);
    await inWindow(WINDOW, 'workbench.trust.manage');
    await waitFor(
      'the Trust button of the trust editor',
      async () =>
        clickButton(WINDOW, 'Trust').then(
          () => true,
          () => false,
        ),
      30_000,
    );
    await waitFor(
      'the folder to be trusted',
      async () => (await isTrusted(WINDOW)) === true,
      30_000,
    );
    await closeWindow(WINDOW);
    await waitFor(
      'the container to stop',
      async () => (await stateOf(first)) !== 'running',
      60_000,
    );
    await docker('rm', '-f', first);
    await explored(trusted);
    await new Promise(resolve => setTimeout(resolve, 8000));
    const [second = ''] = await explorersOf(trusted);
    const text = await pageText(WINDOW);
    const again = {
      newContainer: second !== '' && second !== first,
      trusted: await isTrusted(WINDOW),
      badge: await hasStatusItem(WINDOW, 'status.workspaceTrust'),
      banner: ['Manage', 'Learn More'].map(label => text.includes(label)),
    };
    await closeWindow(WINDOW);
    await explored(other);
    deepStrictEqual(
      [
        before,
        again,
        await isTrusted(WINDOW),
        await hasStatusItem(WINDOW, 'status.workspaceTrust'),
      ],
      [
        false,
        {
          newContainer: true,
          trusted: true,
          badge: false,
          banner: [false, false],
        },
        false,
        true,
      ],
    );
  });

  it('F-0705 AC-14 (c155-mounted-elsewhere): a volume that another, unrelated running container mounts is explored with no warning or conflict, and that container keeps running', async () => {
    const name = runScopedName('c155-shared');
    const other = runScopedName('c155-other');
    volumes.push(name);
    await docker('volume', 'create', name);
    await docker(
      'run',
      '-d',
      '--name',
      other,
      '-v',
      `${name}:/elsewhere`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '3600',
    );
    try {
      await explored(name);
      await new Promise(resolve => setTimeout(resolve, 8000));
      deepStrictEqual(
        [
          await notifications(WINDOW),
          await dialogOf(WINDOW),
          await windowTitle(WINDOW),
          await stateOf(other),
          (await explorersOf(name)).length,
        ],
        [[], undefined, '[volume [Inspect Volume]]', 'running', 1],
      );
    } finally {
      await closeWindow(WINDOW).catch(() => undefined);
      await docker('rm', '-f', other).catch(() => undefined);
    }
  });

  it('F-0705 AC-15 (c155-bootstrap-part): with the bootstrap image pull and the Docker socket path set to other values, the explore container mounts no socket and runs from the same inspect image as an Explore with default settings', async () => {
    const name = runScopedName('c155-bootstrap');
    volumes.push(name);
    await docker('volume', 'create', name);
    await setUserSetting('dev.containers.bootstrapImagePull', true);
    await setUserSetting(
      'dev.containers.dockerSocketPath',
      '/tmp/c155-other.sock',
    );
    try {
      await explored(name);
      const [container = ''] = await explorersOf(name);
      const configuredImage = await docker(
        'inspect',
        container,
        '--format',
        '{{.Config.Image}}',
      );
      const inspected = JSON.parse(
        await docker('inspect', container, '--format', '{{json .}}'),
      ) as {
        Mounts: Array<{Source: string; Destination: string}>;
      };
      await setUserSetting('dev.containers.bootstrapImagePull', undefined);
      await setUserSetting('dev.containers.dockerSocketPath', undefined);
      const defaults = runScopedName('c155-bootstrap-default');
      volumes.push(defaults);
      await docker('volume', 'create', defaults);
      await exploreNext(container, defaults);
      const [defaultContainer = ''] = await explorersOf(defaults);
      const defaultImage = await docker(
        'inspect',
        defaultContainer,
        '--format',
        '{{.Config.Image}}',
      );
      deepStrictEqual(
        [
          inspected.Mounts.filter(
            mount =>
              mount.Destination.includes('docker.sock') ||
              mount.Source.includes('c155-other'),
          ),
          configuredImage === defaultImage,
        ],
        [[], true],
      );
    } finally {
      await closeWindow(WINDOW).catch(() => undefined);
      await setUserSetting('dev.containers.bootstrapImagePull', undefined);
      await setUserSetting('dev.containers.dockerSocketPath', undefined);
    }
  });

  it('F-0705 AC-18 (c155-same-image): two volumes each explored once from the same window run from the same image, and no image is removed', async () => {
    const first = runScopedName('c155-image-a');
    const second = runScopedName('c155-image-b');
    volumes.push(first, second);
    await docker('volume', 'create', first);
    await docker('volume', 'create', second);
    const before = (await docker('images', '-aq', '--no-trunc')).split('\n');
    await explored(first);
    const [leftContainer = ''] = await explorersOf(first);
    await exploreNext(leftContainer, second);
    const [rightContainer = ''] = await explorersOf(second);
    const images = [
      await docker('inspect', leftContainer, '--format', '{{.Config.Image}}'),
      await docker('inspect', rightContainer, '--format', '{{.Config.Image}}'),
    ];
    const after = new Set(
      (await docker('images', '-aq', '--no-trunc')).split('\n'),
    );
    deepStrictEqual(
      [images[0] === images[1], before.filter(image => !after.has(image))],
      [true, []],
    );
  });

  it('F-0705 AC-21 (c155-stale-pick): a volume removed while the picker was open and then picked connects the window with no error, and a volume of that name exists again, empty, with no labels, mounted at /volume of the running explore container', async () => {
    const name = runScopedName('c155-stale');
    volumes.push(name);
    await docker('volume', 'create', name);
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c155-stale-trigger',
    );
    mkdirSync(folder, {recursive: true});
    const trigger = await openFolderWindow(folder);
    await openPicker(trigger);
    await docker('volume', 'rm', name);
    await chooseQuickPickRow(trigger, ` ${name}`);
    await waitFor(
      'the explore window',
      () => Promise.resolve(isOpen(WINDOW)),
      120_000,
    );
    await connectedToContainer(WINDOW, 900_000);
    await new Promise(resolve => setTimeout(resolve, 8000));
    const [container = ''] = await explorersOf(name);
    const created = JSON.parse(
      await docker('volume', 'inspect', name, '--format', '{{json .Labels}}'),
    ) as Record<string, string> | null;
    deepStrictEqual(
      [
        await windowTitle(WINDOW),
        await statusBarText(WINDOW, 'status.host'),
        await notifications(WINDOW),
        await dialogOf(WINDOW),
        (await volumeNames()).includes(name),
        created === null ? 0 : Object.keys(created).length,
        await docker(
          'run',
          '--rm',
          '-v',
          `${name}:/probe`,
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          'sh',
          '-c',
          'ls -A /probe | wc -l',
        ),
        await stateOf(container),
        await docker(
          'inspect',
          container,
          '--format',
          '{{range .Mounts}}{{if eq .Destination "/volume"}}{{.Name}}{{end}}{{end}}',
        ),
      ],
      [
        '[volume [Inspect Volume]]',
        'Inspect Volume',
        [],
        undefined,
        true,
        0,
        '0',
        'running',
        name,
      ],
    );
  });

  it('F-0705 AC-19 (c155-multi-root): from an untitled multi-root workspace the picked volume first asks core’s question about saving the workspace: Cancel leaves the window as it was with no container, Don’t Save connects, and Save asks for the file and then connects', async () => {
    const name = runScopedName('c155-multi');
    volumes.push(name);
    await docker('volume', 'create', name);
    const first = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-multi-a');
    const second = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-multi-b');
    mkdirSync(first, {recursive: true});
    mkdirSync(second, {recursive: true});
    /** A new untitled multi-root window. */
    async function untitledWindow(): Promise<string> {
      const trigger = await openFolderWindow(first);
      await inWindow(trigger, 'acceptance.agent.addFolder', second);
      await waitFor(
        'the window to become an untitled workspace',
        async () =>
          (
            await windowState(trigger).catch(() => undefined)
          )?.workspaceFile?.startsWith('untitled:') === true,
        60_000,
      );
      return trigger;
    }
    /** Picks the volume in `trigger` and gives what core asks. */
    async function pickedIn(trigger: string) {
      await openPicker(trigger);
      await chooseQuickPickRow(trigger, ` ${name}`);
      return waitForDialog(trigger, 60_000);
    }
    const trigger = await untitledWindow();
    const asked = await pickedIn(trigger);
    await answerDialog(trigger, 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 8000));
    const afterCancel = {
      windows: openWindowNames().sort(),
      containers: (await explorersOf(name)).length,
      dialog: await dialogOf(trigger),
      folders: (await windowState(trigger)).folders.length,
    };
    await pickedIn(trigger);
    await answerDialog(trigger, "Don't Save");
    await waitFor(
      'the explore window',
      () => Promise.resolve(isOpen(WINDOW)),
      120_000,
    );
    await connectedToContainer(WINDOW, 900_000);
    const afterDecline = await explorersOf(name);
    await closeWindow(WINDOW);
    const saving = await untitledWindow();
    await pickedIn(saving);
    await answerDialog(saving, 'Save');
    await waitFor(
      'the Save Workspace dialog',
      () => folderDialogOpen(saving),
      30_000,
    );
    await waitFor(
      'the dialog to propose the workspace file',
      async () =>
        (await folderDialogFacts(saving)).value.endsWith('.code-workspace'),
      15_000,
    );
    const saveDialog = await folderDialogFacts(saving);
    await pressEnter(saving);
    await waitFor(
      'the explore window',
      () => Promise.resolve(isOpen(WINDOW)),
      120_000,
    );
    await connectedToContainer(WINDOW, 900_000);
    deepStrictEqual(
      [
        [asked.message, asked.details, asked.buttons],
        [
          afterCancel.windows.includes(trigger),
          afterCancel.containers,
          afterCancel.dialog,
          afterCancel.folders,
        ],
        afterDecline.length,
        saveDialog.placeholder,
        saveDialog.value.endsWith('.code-workspace'),
        existsSync(saveDialog.value),
        (await explorersOf(name)).length,
      ],
      [
        [
          'Do you want to save your workspace configuration as a file?',
          'Save your workspace if you plan to open it again.',
          ["Don't Save", 'Cancel', 'Save'],
        ],
        [true, 0, undefined, 2],
        1,
        'Folder path',
        true,
        true,
        1,
      ],
    );
  });

  it('F-0705 AC-13, AC-32 (c155-stop): when the window goes the container stops within about 30 s and is not removed', async () => {
    const name = runScopedName('c155-stop');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    const closedAt = Date.now();
    await closeWindow(WINDOW);
    await waitFor(
      'the explore container to exit',
      async () => (await stateOf(container ?? '')) === 'exited',
      60_000,
    );
    deepStrictEqual(
      [
        await stateOf(container ?? ''),
        Date.now() - closedAt <= ABOUT_30_SECONDS,
        await explorersOf(name),
      ],
      ['exited', true, [container]],
    );
  });

  it('F-0705 AC-38 (c155-outside-stop): a container stopped from outside leaves the window on core’s reconnect dialog; Cancel keeps the window as it is, and exploring the same volume again changes nothing visible for a minute and leaves the container exited, not removed and the only one of the volume', async () => {
    const name = runScopedName('c155-outside-stop');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    const title = await windowTitle(WINDOW);
    await docker('stop', '--time', '1', container ?? '');
    const dialog = await waitForDialog(WINDOW, 120_000);
    await waitFor(
      'the Disconnected indicator',
      async () =>
        (await statusBarText(WINDOW, 'status.host')).startsWith('Disconnected'),
      60_000,
    );
    const facts = {
      details: dialog.details,
      buttons: [...dialog.buttons].sort(),
      indicator: await statusBarText(WINDOW, 'status.host'),
    };
    await answerDialog(WINDOW, 'Cancel');
    const afterCancel = {
      title: await windowTitle(WINDOW),
      state: await stateOf(container ?? ''),
      containers: await explorersOf(name),
    };
    await startInWindow(WINDOW, EXPLORE);
    const picker = await waitForQuickPick(WINDOW, 30_000).then(
      () => true,
      () => false,
    );
    if (picker) {
      await chooseQuickPickRow(WINDOW, ` ${name}`);
    }
    await new Promise(resolve => setTimeout(resolve, 60_000));
    deepStrictEqual(
      {
        facts,
        afterCancel,
        notifications: await notifications(WINDOW),
        dialog: await dialogOf(WINDOW),
        title: await windowTitle(WINDOW),
        indicator: await statusBarText(WINDOW, 'status.host'),
        state: await stateOf(container ?? ''),
        containers: await explorersOf(name),
      },
      {
        facts: {
          details: 'Cannot reconnect. Please reload the window.',
          buttons: ['Cancel', 'Reload Window'].toSorted(),
          indicator: 'Disconnected from Inspect Volume',
        },
        afterCancel: {title, state: 'exited', containers: [container]},
        notifications: [],
        dialog: undefined,
        title,
        indicator: 'Disconnected from Inspect Volume',
        state: 'exited',
        containers: [container],
      },
    );
  });

  it('F-0705 AC-15 (c4200-working-image): with a working bootstrap image, its pull on and another socket path, the explore container runs from the configured image and mounts no Docker socket', async () => {
    const name = runScopedName('c4200-working');
    volumes.push(name);
    await docker('volume', 'create', name);
    const before = await helperSettings({
      'dev.containers.bootstrapImage': WORKING_IMAGE,
      'dev.containers.bootstrapImagePull': true,
      'dev.containers.dockerSocketPath': OTHER_SOCKET,
    });
    await explored(name).finally(() => {
      restoreUserSettings(before);
    });
    const [container] = await explorersOf(name);
    const inspected = JSON.parse(
      await docker('inspect', container ?? '', '--format', '{{json .}}'),
    ) as {
      Config: {Image: string};
      Mounts: Array<{Source?: string; Destination: string}>;
    };
    deepStrictEqual(
      {
        image: inspected.Config.Image,
        socket: inspected.Mounts.filter(mount =>
          [mount.Source, mount.Destination].some(
            place => place === '/var/run/docker.sock' || place === OTHER_SOCKET,
          ),
        ),
      },
      {image: WORKING_IMAGE, socket: []},
    );
  });

  it('F-0705 AC-15 (c4200-absent-image): with a bootstrap image that cannot be found or pulled, exploring shows S034 and creates no explore container', async () => {
    const name = runScopedName('c4200-absent');
    volumes.push(name);
    const known = openEmptyWindows();
    const before = await helperSettings({
      'dev.containers.bootstrapImage': ABSENT_IMAGE,
    });
    await exploreOpened(name);
    const dialog = await waitForDialog(WINDOW, 300_000).finally(() => {
      restoreUserSettings(before);
    });
    const shown = {
      detail: dialog.details,
      explorers: await explorersOf(name),
      fromImage: await docker(
        'ps',
        '-a',
        '-q',
        '--filter',
        `ancestor=${ABSENT_IMAGE}`,
      ),
    };
    await answerDialog(WINDOW, 'Close Remote');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    await closeWindow(left);
    deepStrictEqual(shown, {
      detail: SETUP_FAILED,
      explorers: [],
      fromImage: '',
    });
  });

  it('F-0705 AC-8b (c155-vscode): exploring the vscode volume itself mounts it at /volume and at /vscode', async () => {
    await docker('volume', 'create', 'vscode');
    try {
      await explored('vscode');
      const [container] = await explorersOf('vscode');
      const mounts = JSON.parse(
        await docker(
          'inspect',
          container ?? '',
          '--format',
          '{{json .Mounts}}',
        ),
      ) as Array<{Type: string; Name?: string; Destination: string}>;
      deepStrictEqual(
        mounts
          .filter(mount => ['/volume', '/vscode'].includes(mount.Destination))
          .map(mount => [mount.Destination, mount.Type, mount.Name])
          .sort(),
        [
          ['/volume', 'volume', 'vscode'],
          ['/vscode', 'volume', 'vscode'],
        ],
      );
    } finally {
      await closeWindow(WINDOW).catch(() => undefined);
      for (const container of await explorersOf('vscode')) {
        await docker('rm', '-f', container).catch(() => undefined);
      }
    }
  });

  it('F-0705 AC-13 (c155-close): Close Remote Connection turns the window into a plain local one with no folder, no Restricted Mode and no other window, and within about 30 s the container is exited and not removed', async () => {
    const name = runScopedName('c155-close');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    const windows = openWindowNames().filter(
      each => each !== 'local' && each !== WINDOW,
    );
    const empty = await nextEmptyWindow(() =>
      inWindow(WINDOW, 'workbench.action.remote.close'),
    );
    await waitFor(
      'the explore container to exit',
      async () => (await stateOf(container ?? '')) === 'exited',
      60_000,
    );
    const state = await windowState(empty);
    deepStrictEqual(
      [
        state.remoteName,
        state.folders,
        await isTrusted(empty),
        openWindowNames().filter(each => each !== 'local' && each !== empty),
        await stateOf(container ?? ''),
      ],
      [null, [], true, windows.filter(each => each !== WINDOW), 'exited'],
    );
    await closeWindow(empty);
  });

  it('F-0705 AC-32 (c155-reload): Reload Window keeps the same container running, started at the same time, and reconnects the window as the volume, and closing the window then leaves the container exited and not removed within about 30 s', async () => {
    const name = runScopedName('c155-reload');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    const startedAt = await startedAtOf(container ?? '');
    await reloadWindow(WINDOW);
    await connectedToContainer(WINDOW, 300_000);
    const afterReload = {
      state: await stateOf(container ?? ''),
      title: await windowTitle(WINDOW),
      containers: await explorersOf(name),
      startedAt: await startedAtOf(container ?? ''),
      indicator: await indicatorOf(WINDOW),
      dialog: await dialogOf(WINDOW),
      notifications: await notifications(WINDOW),
    };
    const closedAt = Date.now();
    await closeWindow(WINDOW);
    await waitFor(
      'the explore container to exit',
      async () => (await stateOf(container ?? '')) === 'exited',
      60_000,
    );
    deepStrictEqual(
      [
        afterReload,
        await stateOf(container ?? ''),
        Date.now() - closedAt <= ABOUT_30_SECONDS,
        await explorersOf(name),
      ],
      [
        {
          state: 'running',
          title: '[volume [Inspect Volume]]',
          containers: [container],
          startedAt,
          indicator: 'Inspect Volume',
          dialog: undefined,
          notifications: [],
        },
        'exited',
        true,
        [container],
      ],
    );
  });

  it('F-0705 AC-25 (c155-switch): from a window connected to a dev container the command and a picked volume connect the same window to the new volume, the container it left ends up stopped, and Close Remote Connection then gives a plain local window', async () => {
    const first = runScopedName('c155-switch-a');
    const second = runScopedName('c155-switch-b');
    volumes.push(first, second);
    await docker('volume', 'create', first);
    await docker('volume', 'create', second);
    await explored(first);
    const [left] = await explorersOf(first);
    await startInWindow(WINDOW, EXPLORE);
    await waitForQuickPick(WINDOW, 60_000);
    await chooseQuickPickRow(WINDOW, ` ${second}`);
    await waitFor(
      'the left container to stop',
      async () => (await stateOf(left ?? '')) === 'exited',
      120_000,
    );
    await connectedToContainer(WINDOW, 600_000);
    const [entered] = await explorersOf(second);
    const after = {
      windows: openWindowNames().filter(each => each !== 'local'),
      title: await windowTitle(WINDOW),
      entered: await stateOf(entered ?? ''),
    };
    const empty = await nextEmptyWindow(() =>
      inWindow(WINDOW, 'workbench.action.remote.close'),
    );
    deepStrictEqual(
      [
        after,
        (await windowState(empty)).remoteName,
        (await windowState(empty)).folders,
      ],
      [
        {
          windows: [WINDOW],
          title: '[volume [Inspect Volume]]',
          entered: 'running',
        },
        null,
        [],
      ],
    );
    await closeWindow(empty);
  });

  it('F-0705 AC-27 (c155-again): exploring a volume that is connected in a window from a second window creates no second container, and neither window changes', async () => {
    const name = runScopedName('c155-again');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-second');
    mkdirSync(folder, {recursive: true});
    const second = await openFolderWindow(folder);
    const before = (await windowState(second)).folders;
    await startInWindow(second, EXPLORE);
    await waitForQuickPick(second, 60_000);
    await chooseQuickPickRow(second, ` ${name}`);
    await new Promise(resolve => setTimeout(resolve, 20_000));
    deepStrictEqual(
      [
        await explorersOf(name),
        (await windowState(WINDOW)).remoteName,
        await stateOf(container ?? ''),
        (await windowState(second)).remoteName,
        (await windowState(second)).folders,
      ],
      [[container], 'dev-container', 'running', null, before],
    );
    await closeWindow(second);
  });

  it('F-0705 AC-28 (c155-rebuild-part): Rebuild Container reconnects the window as the volume to a new container, with the previous one gone', async () => {
    const name = runScopedName('c155-rebuild');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [previous] = await explorersOf(name);
    await reloadingCommand(WINDOW, 'remote-containers.rebuildContainer');
    await connectedToContainer(WINDOW, 900_000);
    const [fresh] = await explorersOf(name);
    deepStrictEqual(
      [
        fresh !== undefined && fresh !== previous,
        await stateOf(previous ?? ''),
        await explorersOf(name),
        await windowTitle(WINDOW),
      ],
      [true, 'gone', [fresh], '[volume [Inspect Volume]]'],
    );
  });

  /** Picks the row labelled `label` of the remote indicator's menu in the explore window. */
  async function pickedFromIndicator(label: string): Promise<void> {
    void inWindow(WINDOW, 'workbench.action.remote.showMenu').catch(
      () => undefined,
    );
    await waitForQuickPick(WINDOW, 30_000);
    await chooseQuickPickRow(WINDOW, label);
  }

  it('F-0705 AC-28 (c5514-explore-reopen): from the remote indicator of a connected Explore window, Reopen Folder Locally shows that it is not possible in the current context and the window stays connected, and Rebuild Container reconnects the same window as the volume to a new container with the old one gone', async () => {
    const name = runScopedName('c5514-explore');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [before = ''] = await explorersOf(name);
    await pickedFromIndicator('Reopen Folder Locally');
    const text = "'Reopen Locally' not possible in current context.";
    await waitFor(
      'the notice of Reopen Locally',
      async () =>
        (await notificationCentre(WINDOW)).some(each => each.includes(text)),
      30_000,
    );
    const notices = (await notificationCentre(WINDOW)).filter(each =>
      each.includes('not possible in current context'),
    );
    const remoteName = (await windowState(WINDOW)).remoteName;
    const listed = openWindowNames().includes(WINDOW);
    await reloadingAction(WINDOW, 'Rebuild Container', () =>
      pickedFromIndicator('Rebuild Container'),
    );
    await connectedToContainer(WINDOW, 600_000);
    const after = await explorersOf(name);
    deepStrictEqual(
      [
        notices,
        remoteName,
        listed,
        after.length,
        after[0] !== before,
        await docker('ps', '-aq', '--no-trunc', '--filter', `id=${before}`),
        await windowTitle(WINDOW),
      ],
      [[text], 'dev-container', true, 1, true, '', EXPLORE_TITLE],
    );
  });
});

const execFileAsync = promisify(execFile);

/** The command of the picker, and its placeholder. */
const EXPLORE = 'remote-containers.inspectVolume';
const PLACEHOLDER = 'Select the volume to inspect with Visual Studio Code';

/** The names of every volume of the daemon, as Docker lists them. */
async function volumeNames(): Promise<string[]> {
  const output = await docker('volume', 'ls', '-q');
  return output === '' ? [] : output.split('\n');
}

/** The windows there are besides the local one, whose agent reports once a command has reached it. */
function otherWindows(): string[] {
  return windowNames().filter(name => name !== 'local');
}

/** Opens the picker in the local window and waits until it lists its rows. */
async function openPicker(window = 'local') {
  await startInWindow(window, EXPLORE);
  return waitForQuickPick(window, 60_000);
}

describe('the picker of Explore a Volume in a Dev Container (card containers-155, part C)', function () {
  this.timeout(600_000);
  const volumes: string[] = [];

  afterEach(async () => {
    await setUserSetting(
      'remote.serverDownloadBaseUrl',
      `${variable('HARNESS_DOWNLOADS_LOCAL')}/ok`,
    );
    await pressEscape('local').catch(() => undefined);
    for (const name of volumes.splice(0)) {
      await docker('volume', 'rm', '-f', name).catch(() => undefined);
    }
  });

  it('F-0705 AC-1, AC-2, AC-4 (c155-picker): the picker has the placeholder and no title, lists every volume as a folder icon and its name with the date it was created, sorted with digit runs by value and other characters by code, the first focused and no entry to create a volume, and Escape closes it with no window or container made', async () => {
    const scope = runScopedName('c155-pick');
    const names = ['vol-10', 'vol-2', 'A', 'a', 'b-x', 'b.x', 'b_x'].map(
      each => `${scope}-${each}`,
    );
    for (const name of names) {
      await docker('volume', 'create', name);
      volumes.push(name);
    }
    const windows = otherWindows();
    await openPicker();
    const facts = await quickPickFacts('local');
    const inputBox = await inputBoxOf('local');
    const rows = await detailedQuickPickRows('local');
    await pressEscape('local');
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    const ours = rows.filter(entry => entry.label.trim().startsWith(scope));
    const created = await Promise.all(
      names.map(async name => [
        name,
        await docker('volume', 'inspect', '-f', '{{.CreatedAt}}', name),
      ]),
    );
    deepStrictEqual(
      [
        [facts?.placeholder, inputBox?.title],
        rows.map(entry => entry.label.trim()).sort(),
        ours.map(entry => entry.label.trim().slice(scope.length + 1)),
        ours.map(entry => entry.icons.includes('codicon-folder')),
        ours.map(entry => entry.description),
        rows.map(entry => entry.focused),
        rows.some(entry => /create/i.test(entry.label)),
        await quickPickOf('local'),
        otherWindows(),
      ],
      [
        [PLACEHOLDER, ''],
        (await volumeNames()).sort(),
        ['A', 'a', 'b-x', 'b.x', 'b_x', 'vol-2', 'vol-10'],
        ours.map(() => true),
        ['A', 'a', 'b-x', 'b.x', 'b_x', 'vol-2', 'vol-10'].map(each => {
          const date = created.find(
            ([name]) => name === `${scope}-${each}`,
          )?.[1];
          return `created at ${new Date(date ?? '').toDateString()}`;
        }),
        rows.map((unused, index) => index === 0),
        false,
        undefined,
        windows,
      ],
    );
  });

  it('F-0705 AC-3 (c155-empty): with no volume the picker opens with the same placeholder and no entry, and no message or dialog follows', async () => {
    await docker('volume', 'prune', '-a', '-f');
    const left = await volumeNames();
    if (left.length > 0) {
      throw new Error(
        `volumes the daemon still holds, in use: ${left.join(', ')}`,
      );
    }
    await startInWindow('local', EXPLORE);
    await waitFor(
      'the empty picker',
      async () => (await quickPickOf('local'))?.placeholder === PLACEHOLDER,
      60_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [
        await quickPickOf('local'),
        await notifications('local'),
        await dialogOf('local'),
      ],
      [{placeholder: PLACEHOLDER, items: []}, [], undefined],
    );
  });

  it('F-0705 AC-33 (c155-focus-out): the picker closes when focus moves to the editor, with no container created and no window changed', async () => {
    const name = runScopedName('c155-blur');
    await docker('volume', 'create', name);
    volumes.push(name);
    const windows = otherWindows();
    const before = [await windowTitle('local'), await editorTabNames('local')];
    await openPicker();
    void inWindow('local', 'workbench.action.focusFirstEditorGroup').catch(
      () => undefined,
    );
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        otherWindows(),
        await docker(
          'ps',
          '-a',
          '-q',
          '--filter',
          `label=vsch.local.volume=${name}`,
        ),
        await notifications('local'),
        await dialogOf('local'),
        [await windowTitle('local'), await editorTabNames('local')],
      ],
      [windows, '', [], undefined, before],
    );
  });

  /** Writes the program `name` of the run, a shell script of `lines`, and gives its path. */
  function scriptOf(name: string, lines: readonly string[]): string {
    const file = path.join(variable('HARNESS_RUN_FOLDER'), name);
    writeFileSync(file, `#!/bin/sh\n${lines.join('\n')}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  it('F-0705 AC-16 (c155-daemon-down): with the Docker daemon unreachable in a local window the command shows F-0202’s dialog and nothing of its own, and Cancel leaves no picker, notification or window', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const windows = otherWindows();
    await setUserSetting(
      'dev.containers.dockerPath',
      scriptOf('c155-daemon-down', [
        "echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2",
        'exit 1',
      ]),
    );
    try {
      await startInWindow('local', EXPLORE);
      const dialog = await waitForDialog('local', 60_000);
      const facts = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons].sort(),
      };
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          facts,
          await quickPickOf('local'),
          await notifications('local'),
          await dialogOf('local'),
          otherWindows(),
        ],
        [
          {
            message: 'Docker returned an error.',
            details: 'Make sure the Docker daemon is running.',
            buttons: ['Cancel', 'Show Log'],
          },
          undefined,
          [],
          undefined,
          windows,
        ],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0705 AC-36 (c155-slow-listing): with a daemon that takes 10 s to list its volumes no picker, notification or dialog shows until the listing is in, an Escape pressed meanwhile does not prevent it, and then the filled picker appears', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const name = runScopedName('c155-slow');
    await docker('volume', 'create', name);
    volumes.push(name);
    await setUserSetting(
      'dev.containers.dockerPath',
      scriptOf('c155-slow-listing', [
        'if [ "$1" = volume ]; then sleep 10; fi',
        'exec docker "$@"',
      ]),
    );
    try {
      await startInWindow('local', EXPLORE);
      const waiting: unknown[] = [];
      for (let reading = 0; reading < 3; reading += 1) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        waiting.push([
          await quickPickOf('local'),
          await notifications('local'),
          await dialogOf('local'),
        ]);
      }
      await pressEscape('local');
      const picker = await waitForQuickPick('local', 60_000);
      deepStrictEqual(
        [
          waiting,
          picker.placeholder,
          picker.items.some(label => label.trim() === name),
        ],
        [
          [
            [undefined, [], undefined],
            [undefined, [], undefined],
            [undefined, [], undefined],
          ],
          PLACEHOLDER,
          true,
        ],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0705 AC-5, AC-6, AC-7b (c155-connect): a volume picked reconnects the same window, which at once shows the title of the volume and Connecting to Dev Container with indeterminate progress, then Installing server with determinate progress, and ends with Inspect Volume in the title and the status bar, Restricted Mode with its banner, and no notification', async () => {
    const name = runScopedName('c155-connect');
    await docker('volume', 'create', name);
    volumes.push(name);
    // A connect installs a server only on a miss in the shared vscode volume, and installs it slowly from the run's slow host.
    await execFileAsync('docker', [
      'run',
      '--rm',
      '-v',
      'vscode:/vscode',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sh',
      '-c',
      `rm -rf /vscode/*/bin/*/${editorProduct().commit}`,
    ]);
    const downloads = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-slow');
    mkdirSync(downloads, {recursive: true});
    await setUserSetting('remote.serverDownloadFolder', downloads);
    await setUserSetting(
      'remote.serverDownloadBaseUrl',
      `${variable('HARNESS_DOWNLOADS_LOCAL')}/slow`,
    );
    // The pick reuses the window that ran the command, so the row runs it in a folder window of its own.
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-trigger');
    mkdirSync(folder, {recursive: true});
    const trigger = await openFolderWindow(folder);
    await openPicker(trigger);
    await chooseQuickPickRow(trigger, ` ${name}`);
    await waitFor(
      'the explore window',
      () => Promise.resolve(isOpen(WINDOW)),
      120_000,
    );
    const titles: string[] = [];
    const toasts = new Set<string>();
    const limit = Date.now() + 600_000;
    let indicator = '';
    let installTitle: string | undefined;
    while (indicator !== 'Inspect Volume' && Date.now() < limit) {
      const title = await windowTitle(WINDOW).catch(() => undefined);
      if (title !== undefined && titles.at(-1) !== title) {
        titles.push(title);
      }
      const toast = await notificationProgress(
        WINDOW,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        toasts.add(`${toast.message} | ${toast.progress}`);
        // The deadline is the install's end: the title at the install's last sample is the one that counts.
        if (toast.message.includes('Installing')) {
          installTitle = titles.at(-1);
        }
      }
      indicator = await statusBarText(WINDOW, 'status.host').catch(() => '');
    }
    await connectedToContainer(WINDOW, 300_000);
    await new Promise(resolve => setTimeout(resolve, 8000));
    const text = await pageText(WINDOW);
    const finalTitle = await windowTitle(WINDOW);
    const suffixed = titles.indexOf(EXPLORE_TITLE);
    deepStrictEqual(
      [
        // The bare title lasts only until the resolve starts, so the first sample may already be the suffixed one (F-0705 AC-5, AC-7).
        [BARE_TITLE, EXPLORE_TITLE].includes(titles[0] ?? ''),
        suffixed >= 0 && !titles.slice(suffixed).includes(BARE_TITLE),
        installTitle,
        finalTitle,
        [...toasts],
        await statusBarText(WINDOW, 'status.host'),
        await isTrusted(WINDOW),
        await hasStatusItem(WINDOW, 'status.workspaceTrust'),
        ['Manage', 'Learn More'].map(label => text.includes(label)),
        await notifications(WINDOW),
      ],
      [
        true,
        true,
        EXPLORE_TITLE,
        EXPLORE_TITLE,
        [
          'Connecting to Dev Container (show log) | infinite',
          'Connecting to Dev Container (show log): Installing server | discrete',
          'Connecting to Dev Container (show log): Starting server | discrete',
        ],
        'Inspect Volume',
        false,
        true,
        [true, true],
        [],
      ],
    );
  });
});

/** A Feature at an address nothing answers (nothing listens on port 9 of the loopback address), so a build that adds it fails. */
const ABSENT_FEATURE = '127.0.0.1:9/c4610-absent/feature:1';

/**
 * A Feature registry that takes a connection and ends it after `milliseconds`: a build that adds a Feature from it
 * fails, as with {@link ABSENT_FEATURE}, but only after that long, so the Connecting notification is up long enough to
 * be read (the refused address fails the whole resolution in under half a second).
 */
async function stallingFeature(
  milliseconds: number,
): Promise<{feature: string; stop(): Promise<void>}> {
  const sockets = new Set<Socket>();
  const server: Server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    setTimeout(() => socket.destroy(), milliseconds);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port =
    typeof address === 'object' && address !== null ? address.port : 0;
  return {
    feature: `127.0.0.1:${String(port)}/c4610-stalled/feature:1`,
    stop: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>(resolve =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}

/** The buttons of the dialog of a failed Explore window, in the editor's order: no recovery container is offered. */
const EXPLORE_FAILED_BUTTONS = ['Close Remote', 'More Actions...', 'Retry'];

describe('the build failure of Explore a Volume in a Dev Container (card #4610, F-0705 AC-30)', function () {
  this.timeout(1_800_000);
  const volumes: string[] = [];
  let settingsBefore: string | undefined;

  // The last row of the picker's rows leaves its explore window open, and a window whose folder name is held by a running
  // window is named `volume-2`, so the first row here would wait for a dialog in a window that is not the one it opened.
  // The window that Close Remote leaves is `[]` like this one, and its page is told from this window's by this one being remembered.
  before(async () => {
    await closeWindow(WINDOW).catch(() => undefined);
    await rememberPage('local');
  });

  /** Makes the volume `label` and opens its explore window with a build that fails, and gives the volume's name. */
  async function explorationFailing(
    label: string,
    feature = ABSENT_FEATURE,
  ): Promise<string> {
    const name = runScopedName(label);
    volumes.push(name);
    await docker('volume', 'create', name);
    settingsBefore = await helperSettings({
      'dev.containers.defaultFeatures': {[feature]: {}},
    });
    await exploreOpened(name);
    return name;
  }

  /** What the volume holds and carries, as a window that failed to explore it must leave it. */
  async function volumeOf(name: string): Promise<[string, string]> {
    return [
      await docker('volume', 'inspect', '--format', '{{json .Labels}}', name),
      await docker(
        'run',
        '--rm',
        '--entrypoint',
        'ls',
        '--volume',
        `${name}:/volume`,
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        '-A',
        '/volume',
      ),
    ];
  }

  afterEach(async () => {
    restoreUserSettings(settingsBefore);
    settingsBefore = undefined;
    await closeWindow(WINDOW).catch(() => undefined);
    for (const name of volumes.splice(0)) {
      for (const container of await explorersOf(name)) {
        await docker('rm', '-f', container).catch(() => undefined);
      }
      await docker('volume', 'rm', '-f', name).catch(() => undefined);
    }
  });

  /**
   * What the Explore window shows from the moment it is asked for until its dialog: the states of the connecting
   * notification seen on the way, then the dialog read as it is, with its kind.
   */
  async function connectingUntilDialog(): Promise<{
    toasts: string[];
    reading: DialogReading;
  }> {
    const toasts = new Set<string>();
    const limit = Date.now() + 600_000;
    // A build that fails at once shows the toast for a moment and a poll of the page may come round after it is gone,
    // so the page records each toast as it is drawn; the poll stays for a page that reloads between two reads.
    while ((await dialogOf(WINDOW)) === undefined && Date.now() < limit) {
      await watchToasts(WINDOW, '').catch(() => undefined);
      const toast = await notificationProgress(
        WINDOW,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        toasts.add(`${toast.message} | ${toast.progress}`);
      }
    }
    for (const seen of await toastsSeen(WINDOW).catch(() => [])) {
      toasts.add(seen);
    }
    // the next attempt, in this page when it does not reload, reads its own toasts
    await forgetToasts(WINDOW).catch(() => undefined);
    return {
      toasts: [...toasts],
      reading: await waitForDialogReading(WINDOW, 60_000),
    };
  }

  it('F-0705 AC-30 (c4610-dialog): an Explore window whose container cannot be built shows Connecting to Dev Container, then the generic setup failure as an error dialog with Close Remote, More Actions... and Retry, Retry primary and no recovery button, and Retry connects again and shows the same dialog again', async () => {
    // The registry holds each attempt for four seconds, so the notification is up long enough to be read.
    const registry = await stallingFeature(4_000);
    try {
      const name = await explorationFailing('c4610-dialog', registry.feature);
      const first = await connectingUntilDialog();
      await answerDialog(WINDOW, 'Retry');
      await waitFor(
        'the dialog to close for the retry',
        async () => (await dialogOf(WINDOW)) === undefined,
        60_000,
      );
      const again = await connectingUntilDialog();
      const expected = {
        message: '',
        details: SETUP_FAILED,
        buttons: coreButtons(EXPLORE_FAILED_BUTTONS),
        primary: 'Retry',
        kind: 'error',
      };
      deepStrictEqual(
        {
          readings: [first.reading, again.reading],
          connecting: [first, again].map(attempt =>
            attempt.toasts.some(toast =>
              toast.startsWith('Connecting to Dev Container (show log)'),
            ),
          ),
          explorers: await explorersOf(name),
        },
        {
          readings: [expected, expected],
          connecting: [true, true],
          explorers: [],
        },
        `the toasts seen in each attempt: ${JSON.stringify([first.toasts, again.toasts])}`,
      );
    } finally {
      await registry.stop();
    }
  });

  /** The plain local window that Close Remote Connection leaves: what it is, its title, its host item and whether it carries the Restricted Mode banner. */
  async function plainWindowRead(empty: string): Promise<{
    remoteName: string | null | undefined;
    folders: unknown;
    dialog: unknown;
    notices: unknown;
    title: string;
    host: unknown;
    banner: boolean[];
  }> {
    const state = await windowState(empty);
    const text = await pageText(empty);
    return {
      remoteName: state.remoteName,
      folders: state.folders,
      dialog: await dialogOf(empty),
      notices: await notifications(empty),
      title: await windowTitle(empty),
      host: await statusItem(empty, 'status.host'),
      banner: ['Manage', 'Learn More'].map(label => text.includes(label)),
    };
  }

  /** The plain local window Close Remote Connection leaves: no remote, no folder, no dialog and no notice, the title `[]` (the harness's form of Visual Studio Code), the host item that offers to open a remote window (its label `remote`), and no Restricted Mode banner. */
  const PLAIN_WINDOW = {
    remoteName: null,
    folders: [],
    dialog: undefined,
    notices: [],
    title: '[]',
    host: {text: '', ariaLabel: 'remote', hover: 'Open a Remote Window'},
    banner: [false, false],
  };

  /** What More Actions... on the dialog of a failed Explore window shows, and the window Close Remote Connection then leaves. */
  async function moreActionsRead(label: string): Promise<{
    pick: unknown;
    title: string;
    indicator: string;
    left: unknown;
  }> {
    await explorationFailing(label);
    await waitForDialog(WINDOW, 600_000);
    await answerDialog(WINDOW, 'More Actions...');
    const pick = await waitForQuickPick(WINDOW, 30_000);
    await pressEscape(WINDOW);
    const title = await windowTitle(WINDOW);
    const indicator = await statusBarText(WINDOW, 'status.host');
    const empty = await nextEmptyWindow(() =>
      inWindow(WINDOW, 'workbench.action.remote.close'),
    );
    const left = await plainWindowRead(empty);
    await closeWindow(empty);
    return {pick, title, indicator, left};
  }

  /** What More Actions... offers, and the plain local window Close Remote Connection leaves from there. */
  const MORE_ACTIONS = {
    pick: {
      placeholder: 'Pick an action to help resolve the problem.',
      items: ['Reload Window', 'Open Recent...', 'Open Documentation'],
    },
    left: PLAIN_WINDOW,
  };

  it('F-0705 AC-30 (c4610-more-actions): More Actions... on the dialog of a failed Explore window offers Reload Window, Open Recent... and Open Documentation, the title is the volume’s with [Dev Container] and the indicator says Disconnected from Dev Container, and Close Remote Connection from there gives a plain local window', async () => {
    const read = await moreActionsRead('c4610-more-title');
    deepStrictEqual(read, {
      ...MORE_ACTIONS,
      title: '[volume [Dev Container]]',
      indicator: 'Disconnected from Dev Container',
    });
  });

  it('F-0705 AC-30 (c4610-close-remote): Close Remote on the dialog of a failed Explore window gives a plain local window with no folder, no dialog and no notice, and leaves no container and the volume as it was', async () => {
    const name = await explorationFailing('c4610-close');
    const held = await volumeOf(name);
    await waitForDialog(WINDOW, 600_000);
    const empty = await nextEmptyWindow(() =>
      answerDialog(WINDOW, 'Close Remote'),
    );
    const left = await plainWindowRead(empty);
    await closeWindow(empty);
    deepStrictEqual(
      [left, await explorersOf(name), await volumeOf(name)],
      [PLAIN_WINDOW, [], held],
    );
  });

  it('F-0504 AC-16 (c5826-explore-palette): Explore a Volume in a Dev Container... on each of the five contents shows no text with "Inspect Dev Container"', async () => {
    const shown: Array<[string, string[]]> = [];
    for (const [kind, script] of VOLUME_CONTENTS) {
      const volume = runScopedName(`c-5826-${kind}`);
      volumes.push(volume);
      await docker('volume', 'create', volume);
      await fillVolume(volume, script);
      await explored(volume);
      shown.push([
        kind,
        (await surfaceTexts(WINDOW)).filter(text =>
          text.includes('Inspect Dev Container'),
        ),
      ]);
      await closeWindow(WINDOW);
    }
    deepStrictEqual(
      shown,
      VOLUME_CONTENTS.map(([kind]) => [kind, []]),
    );
  });
});
