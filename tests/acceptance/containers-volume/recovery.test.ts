import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  type BrokenRepository,
  startBrokenRepository,
} from '../windows/broken-repository.ts';
import {
  activeEditorOf,
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  inWindow,
  startInWindow,
  openEmptyWindows,
  reloadWindow,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {expectedVolumeStart, volumeStartIn} from './open-workspace-start.ts';
import {
  answerDialog,
  answerNotification,
  centreFacts,
  connectedIndicator,
  dialogOf,
  editorGroupLabels,
  editorTabs,
  paletteRows,
  pressEscape,
  quickPickOf,
  quickPickRows,
  hoverCleared,
  type IconViewRow,
  rowInlineActions,
  rowTooltip,
  viewRowsWithIcons,
  waitForDialog,
  windowTitle,
  chooseQuickPickRow,
  editorTabNames,
  rowMenuAction,
  type ShownDialog,
  titleAction,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {
  menuOf,
  rowOf,
  underDevContainers,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {runFromPalette} from '../windows/palette.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {
  bootstrapContainers,
  clonedVolumes,
  containersWith,
  dockerLines,
  FOLDER as REPOSITORY_FOLDER,
  recoveryContainers,
  REPOSITORY,
  removeClone,
  sampledWindow,
  startClone,
} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** What a window that shows no dialog reads as, for a wait that is a value. */
const NO_DIALOG: ShownDialog = {message: '', details: '', buttons: []};

/** The folder of the clone of `broken.git`, and of `broken-two.git`: the windows' names. */
const FIRST = 'broken';
const SECOND = 'broken-two';

/** A branch URL of the public repository whose branch doesn't exist: the clone fails before it writes anything. */
const NO_BRANCH = `${REPOSITORY}/tree/no-such-branch-c4664`;

/** A bootstrap image on a registry that refuses every connection: the recovery's setup fails at once at its pull. */
const UNREACHABLE_IMAGE = 'localhost:1/remote-oss-unreachable-c4664:latest';

/** The generic failure (S034). */
const SETUP_FAILED = 'An error occurred setting up the container.';

/** The offer's button. */
const RECOVERY = 'Edit devcontainer.json in Recovery Container';

/** The start of the recovery notice's text (S372). */
const NOTICE_START = 'This is a recovery container';

/** The command that makes the notice show again for every volume. */
const RESET = 'remote-containers.showRecoveryContainerNotificationReset';

/** The recovery notices in the notification centre of window `folder`, which keeps one after core hides its toast: their buttons, each with whether it is the primary one. */
async function noticesOf(
  folder: string,
): Promise<Array<Array<{label: string; primary: boolean}>>> {
  return (await centreFacts(folder))
    .filter(notice => notice.message.startsWith(NOTICE_START))
    .map(notice => notice.buttons);
}

/** Waits until window `folder` shows the recovery notice, and gives its buttons. */
async function shownNotice(
  folder: string,
): Promise<Array<{label: string; primary: boolean}>> {
  let buttons: Array<{label: string; primary: boolean}> = [];
  await waitFor(
    `the recovery notice in window ${folder}`,
    async () => {
      buttons = (await noticesOf(folder))[0] ?? [];
      return buttons.length > 0;
    },
    60_000,
  );
  return buttons;
}

/** Whether window `folder` shows no recovery notice, read after the window has been connected for a while. */
async function showsNoNotice(folder: string): Promise<boolean> {
  await new Promise(resolve => setTimeout(resolve, 10_000));
  return (await noticesOf(folder)).length === 0;
}

/** Asks the failure dialog of the clone window `folder` for the recovery container and waits for the window. */
async function recover(folder: string): Promise<void> {
  await answerDialog(folder, RECOVERY);
  await connectedToContainer(folder, 900_000);
}

/** Chooses the recovery button in window `FIRST`, and the failure dialog of the resolve that follows it. */
async function recoveryFailure(): Promise<ShownDialog> {
  const mark = containersLog().length;
  await answerDialog(FIRST, RECOVERY);
  await waitFor(
    'the recovery to be resolved',
    () =>
      containersLogSince(mark).some(line => line.endsWith('Resolving Remote')),
    300_000,
  );
  return waitForDialog(FIRST, 300_000);
}

/** Clones `source` until its build fails, then recovers its window `folder`. */
async function reachRecovery(source: string, folder: string): Promise<void> {
  await startClone(source);
  await waitForDialog(folder, 900_000);
  await recover(folder);
}

/**
 * The rows of the Dev Containers view of window `name`, the whole list, once one is labelled `label`: the Remote
 * Explorer is opened on every look, and the view reads again when `refreshed`, since another window's container is no
 * Docker event of this one.
 */
async function rowsWithLabel(
  name: string,
  label: string,
  refreshed: boolean,
): Promise<IconViewRow[]> {
  let shown: IconViewRow[] = [];
  let lastError = '';
  let reads = 0;
  try {
    await waitFor(
      `a row ${JSON.stringify(label)} of ${VIEW} in window ${name}`,
      async () => {
        try {
          await inWindow(name, 'workbench.view.remote');
          if (refreshed) {
            await inWindow(name, 'remote-containers.explorerTargetsRefresh');
          }
          shown = (await viewRowsWithIcons(name, VIEW)) ?? [];
          reads += 1;
        } catch (caught) {
          lastError = caught instanceof Error ? caught.message : String(caught);
          return false;
        }
        return shown.some(each => each.label === label);
      },
      120_000,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the last of ${String(reads)} reads gave ${String(shown.length)} rows: ${JSON.stringify(shown.map(each => each.label))}; the last error: ${lastError}`,
      {cause: caught},
    );
  }
  return shown;
}

/** The tooltip of the row `label` read with no hover of an earlier look shown, which the read would take for the row's. */
async function rowTooltipAlone(name: string, label: string): Promise<string> {
  await hoverCleared(name, VIEW);
  return rowTooltip(name, VIEW, label);
}

/** What the Dev Containers view of window `name`, whose rows are `rows`, shows for the row `label`, as the criteria read it. */
async function recoveryRowReads(
  name: string,
  rows: readonly IconViewRow[],
  label: string,
): Promise<Record<string, unknown>> {
  return {
    under:
      !underDevContainers(rows, label) &&
      rows.findIndex(each => each.label === 'Other Containers') <
        rows.findIndex(each => each.label === label),
    icon: rowOf(rows, label).icon,
    tooltip: await rowTooltipAlone(name, label),
    inline: await rowInlineActions(name, VIEW, label),
    menu: await menuOf(label, name),
  };
}

/** The form of the recovery image's reference: `vsc-<version>-<64 hex digits>` (F-0410 BR-7). */
const LABEL_FORM = /^vsc-\d+\.\d+\.\d+-[0-9a-f]{64}$/;

/** The name of the one volume the clone of `source` made. */
async function volumeOf(source: string): Promise<string> {
  return String((await clonedVolumes(source))[0]?.split(' ')[0]);
}

/** What `command` prints in `container`, trimmed; `failed` when it exits otherwise. */
async function ranIn(container: string, ...command: string[]): Promise<string> {
  return execFileAsync('docker', ['exec', container, ...command]).then(
    ({stdout}) => stdout.trim(),
    () => 'failed',
  );
}

/** The status and exit code of container `container`, as `exited 0`; `removed` when it is gone. */
function stateOf(container: string): Promise<string> {
  return inspected(container, '{{.State.Status}} {{.State.ExitCode}}').catch(
    () => 'removed',
  );
}

/** The state of container `container` once it has stopped, read for up to 30 s. */
async function stoppedState(container: string): Promise<string> {
  const until = Date.now() + 30_000;
  let state = await stateOf(container);
  while (state.startsWith('running') && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    state = await stateOf(container);
  }
  return state;
}

/** What `docker inspect` prints for `container` through the Go template `format`. */
async function inspected(container: string, format: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    format,
    container,
  ]);
  return stdout.trim();
}

/** The volumes container `container` mounts, as `<name> <destination>`: the clone's, and the `vscode` cache at `/vscode`. */
async function mountsOf(container: string): Promise<{
  clones: string;
  cache: string;
}> {
  const mounts = (
    await inspected(
      container,
      '{{range .Mounts}}{{.Name}}={{.Destination}} {{end}}',
    )
  )
    .trim()
    .split(' ')
    .filter(each => each !== '');
  return {
    clones: mounts
      .filter(each => !each.endsWith('=/vscode'))
      .map(each => each.split('=')[0])
      .join(' '),
    cache: mounts.filter(each => each.endsWith('=/vscode')).join(' '),
  };
}

/**
 * How the clone's own configuration file ends in the path the window agent reports for it: the agent is a UI extension,
 * so on a Windows client the path has that platform's separators.
 */
const CONFIGURATION_END = `${path.sep}${path.join('.devcontainer', 'devcontainer.json')}`;

/**
 * Reaches a connected recovery window for `source`, stops its recovery container from outside, reloads the window by
 * Developer: Reload Window after Cancel on core's dialog (when core draws it), and compares what the reload left with
 * what it must leave: the same container, running, connected, and nothing new made.
 */
async function assertReloadAfterStop(source: string): Promise<void> {
  await reachRecovery(source, FIRST);
  const volume = await volumeOf(source);
  const [container = ''] = await recoveryContainers(volume);
  const image = await inspected(container, '{{.Image}}');
  const allBefore = await containersWith(`vsch.local.volume=${volume}`);
  const volumesBefore = await clonedVolumes(source);
  await execFileAsync('docker', ['stop', container]);
  await waitForDialog(FIRST, 30_000).catch(() => NO_DIALOG);
  await answerDialog(FIRST, 'Cancel').catch(() => undefined);
  const stop = sampledWindow(FIRST);
  await reloadWindow(FIRST).catch(() => undefined);
  const connected = await connectedToContainer(FIRST, 900_000).then(
    () => true,
    () => false,
  );
  const seen = await stop();
  deepStrictEqual(
    {
      connected,
      containers: await recoveryContainers(volume),
      running: await inspected(container, '{{.State.Running}}'),
      image: await inspected(container, '{{.Image}}'),
      all: await containersWith(`vsch.local.volume=${volume}`),
      volumes: await clonedVolumes(source),
      bootstraps: (await bootstrapContainers()).length,
      dialogs: seen.dialogs,
    },
    {
      connected: true,
      containers: [container],
      running: 'true',
      image,
      all: allBefore,
      volumes: volumesBefore,
      bootstraps: 0,
      dialogs: [],
    },
  );
  await closeWindow(FIRST);
}

describe('The recovery container (card containers-160, part A)', function () {
  this.timeout(2_400_000);
  let repository: BrokenRepository;
  let settingsBefore: string | undefined;

  before(async () => {
    repository = await startBrokenRepository();
    settingsBefore = readUserSettings();
    await removeClone(repository.url);
    await removeClone(repository.otherUrl);
  });

  // A row closes its windows at its end; one that fails before then would leave them for the rows after it.
  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
  });

  after(async () => {
    restoreUserSettings(settingsBefore);
    await removeClone(repository.url);
    await removeClone(repository.otherUrl);
    await repository.stop();
  });

  it('F-0410 AC-14, AC-16c: a clone whose build fails offers four buttons, and More Actions picks five items with no container, the recovery one second', async () => {
    await startClone(repository.url);
    const dialog = await waitForDialog(FIRST, 900_000);
    await answerDialog(FIRST, 'More Actions...');
    await waitFor(
      'the More Actions pick',
      async () => (await quickPickOf(FIRST)) !== undefined,
      30_000,
    );
    const labels = (await quickPickRows(FIRST)).map(entry => entry.label);
    deepStrictEqual(
      {buttons: dialog.buttons, items: labels},
      {
        buttons: cloneFailureButtons(),
        items: [
          'Reload Window',
          RECOVERY,
          'Open Repository',
          'Open Recent...',
          'Open Documentation',
        ],
      },
    );
    await closeWindow(FIRST);
  });

  it('F-0410 AC-15: Close Remote leaves a plain empty local window', async () => {
    const known = openEmptyWindows();
    await startClone(repository.url);
    await waitForDialog(FIRST, 900_000);
    await answerDialog(FIRST, 'Close Remote');
    let left = '';
    await waitFor(
      'an empty local window',
      () => {
        left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
        return left !== '';
      },
      60_000,
    );
    deepStrictEqual((await windowState(left)).remoteName, null);
    await closeWindow(left);
  });

  /** A tab's label without the editor group the editor appends to it once the window has two groups. */
  function withoutGroup(label: string): string {
    return label.replace(/, Editor Group \d+$/, '');
  }

  it('F-0812 AC-39, AC-40, AC-41 (c4295-recovery-config): in the recovery window the command, from the Palette, the remote indicator, the Details gear and the Configuration row, opens the clone’s own devcontainer.json as a preview tab, and never the synthetic file the connection was made from', async () => {
    await reachRecovery(repository.url, FIRST);
    await inWindow(FIRST, 'workbench.view.remote');
    // The title of the Details section of a recovery window: a container made for no folder is titled with its image.
    const [recovery = ''] = await recoveryContainers(
      await volumeOf(repository.url),
    );
    const detailsSection = await inspected(recovery, '{{.Config.Image}}');
    async function opened(): Promise<[string[], string | null]> {
      try {
        await waitFor(
          'the clone’s configuration to open as a preview tab',
          async () =>
            (await editorTabNames(FIRST))
              .flat()
              .map(withoutGroup)
              .some(label => label === 'devcontainer.json, preview'),
          60_000,
        );
      } catch (caught) {
        throw new Error(
          `${caught instanceof Error ? caught.message : String(caught)}; the editor groups hold ${JSON.stringify(await editorTabNames(FIRST).catch(() => []))}, the active editor is ${String(await activeEditorOf(FIRST).catch(() => null))}`,
          {cause: caught},
        );
      }
      // The window opens the failed attempt's log beside the configuration, at a time of its own, and no entry point does.
      const seen: [string[], string | null] = [
        (await editorTabNames(FIRST))
          .flat()
          .map(withoutGroup)
          .filter(
            label =>
              label !== '' && !label.startsWith('dev-containers-attempt-'),
          ),
        await activeEditorOf(FIRST),
      ];
      await inWindow(FIRST, 'workbench.action.closeAllEditors');
      return seen;
    }
    await startInWindow(FIRST, 'remote-containers.openDevContainerFile');
    const fromPalette = await opened();
    void inWindow(FIRST, 'workbench.action.remote.showMenu').catch(
      () => undefined,
    );
    await waitForQuickPick(FIRST, 30_000);
    await chooseQuickPickRow(FIRST, 'Open Container Configuration File');
    const fromIndicator = await opened();
    await titleAction(
      FIRST,
      detailsSection,
      'Open Container Configuration File',
    );
    const fromGear = await opened();
    await rowMenuAction(
      FIRST,
      detailsSection,
      'Configuration',
      'Open Container Configuration File',
    );
    const fromRow = await opened();
    await closeWindow(FIRST);
    const tabs = [fromPalette, fromIndicator, fromGear, fromRow];
    deepStrictEqual(
      [
        tabs.map(each => each[0]),
        tabs.map(each => each[1]?.endsWith(CONFIGURATION_END)),
        tabs.map(each => each[1]?.includes('recovery-volume')),
      ],
      [
        tabs.map(() => ['devcontainer.json, preview']),
        tabs.map(() => true),
        tabs.map(() => false),
      ],
      `the active editors' paths of the four entry points: ${JSON.stringify(tabs.map(each => each[1]))}`,
    );
  });

  it('F-0901 AC-46, AC-47 (c3659-recovery-rows): the recovery container is listed under Other Containers by its image, Connected with the attach actions in its own window, and Running with Stop and Remove in an unconnected window', async () => {
    // A container that exited before shows the time it has run (AC-6): the row reaches a fresh one, so its tooltip is the bare state.
    for (const earlier of await recoveryContainers(
      await volumeOf(repository.url),
    )) {
      await execFileAsync('docker', ['rm', '-f', earlier]);
    }
    await reachRecovery(repository.url, FIRST);
    const [container = ''] = await recoveryContainers(
      await volumeOf(repository.url),
    );
    const label = await inspected(container, '{{.Config.Image}}');
    const containerName = (await inspected(container, '{{.Name}}')).replace(
      /^\//,
      '',
    );
    const own = await recoveryRowReads(
      FIRST,
      await rowsWithLabel(FIRST, label, false),
      label,
    );
    const other = await recoveryRowReads(
      'local',
      await rowsWithLabel('local', label, true),
      label,
    );
    await closeWindow(FIRST);
    deepStrictEqual(
      {labelForm: LABEL_FORM.test(label), own, other},
      {
        labelForm: true,
        own: {
          under: true,
          icon: 'vm-active.svg',
          tooltip: `${label} (${containerName}) Connected`,
          inline: ['Attach in Current Window', 'Attach in New Window'],
          menu: [
            'Attach in Current Window',
            'Attach in New Window',
            'Show Details',
            'Inspect',
            'Show Container Log',
          ],
        },
        other: {
          under: true,
          icon: 'vm-running',
          tooltip: `${label} (${containerName}) Running`,
          inline: [
            'Attach in Current Window',
            'Attach in New Window',
            'Remove Container',
          ],
          menu: [
            'Attach in Current Window',
            'Attach in New Window',
            'Show Details',
            'Inspect',
            'Show Container Log',
            'Stop Container',
            'Remove Container',
          ],
        },
      },
    );
  });

  it('F-0410 AC-16, AC-16a, AC-16b: the recovery button connects a container of the bootstrap image on the volume, with Git and a docker client but no daemon, and a second start restarts the same container', async () => {
    await reachRecovery(repository.url, FIRST);
    const volume = await volumeOf(repository.url);
    const [container] = await recoveryContainers(volume);
    const tools = await execFileAsync('docker', [
      'exec',
      String(container),
      'sh',
      '-c',
      'git --version; docker version 2>&1; true',
    ]);
    const mounted = await mountsOf(String(container));
    const state = await windowState(FIRST);
    const first = {
      count: (await recoveryContainers(volume)).length,
      remoteName: state.remoteName,
      imageForm: LABEL_FORM.test(
        await inspected(String(container), '{{.Config.Image}}'),
      ),
      clones: mounted.clones,
      cache: mounted.cache,
      hasGit: tools.stdout.includes('git version'),
      hasClient: tools.stdout.includes('Client:'),
      noDaemon: tools.stdout.includes(
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      ),
    };
    await closeWindow(FIRST);
    await execFileAsync('docker', ['stop', String(container)]);
    await reachRecovery(repository.url, FIRST);
    const restarted = {
      containers: await recoveryContainers(volume),
      running: await inspected(String(container), '{{.State.Running}}'),
    };
    await closeWindow(FIRST);
    deepStrictEqual(
      {first, restarted},
      {
        first: {
          count: 1,
          remoteName: 'dev-container',
          imageForm: true,
          clones: volume,
          cache: 'vscode=/vscode',
          hasGit: true,
          hasClient: true,
          noDaemon: true,
        },
        restarted: {containers: [container], running: 'true'},
      },
    );
  });

  /**
   * Samples, every 200 ms until the returned function is called, the volume each bootstrap container but `skipped`
   * mounts at `/workspaces`: the volumes an attempt the window starts in the meantime works in, each named once, in
   * order.
   */
  function sampledBootstrapVolumes(
    skipped: readonly string[],
  ): () => Promise<string[]> {
    const seen: string[] = [];
    const state = {sampling: true};
    const sampler = (async () => {
      while (state.sampling) {
        const containers = await bootstrapContainers().catch(() => []);
        for (const container of containers.filter(
          each => !skipped.includes(each),
        )) {
          const name = await inspected(
            container,
            '{{range .Mounts}}{{if eq .Destination "/workspaces"}}{{.Name}}{{end}}{{end}}',
          ).catch(() => '');
          if (name !== '' && !seen.includes(name)) {
            seen.push(name);
          }
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    })();
    return async () => {
      state.sampling = false;
      await sampler;
      return seen;
    };
  }

  it('F-0410 AC-19, F-0401 AC-14 (c5965-recovery-reopen): in the recovery window Reopen in Container is in the Palette and not in the remote indicator, and it builds the volume’s tree again with an edit made there and no new clone, failing with the same dialog', async () => {
    await startClone(repository.url);
    const failed = await waitForDialog(FIRST, 900_000);
    await recover(FIRST);
    // The window opens the failed attempt's log at a time of its own, and an editor that takes the focus closes a palette
    // that is open, so the keys come after the log has opened.
    await waitFor(
      'the failed attempt’s log to open beside the configuration',
      async () =>
        (await editorTabNames(FIRST))
          .flat()
          .some(label => label.startsWith('dev-containers-attempt-')),
      60_000,
    );
    const palette = (
      await paletteRows(FIRST, 'Dev Containers: Reopen in Container')
    ).includes('Dev Containers: Reopen in Container');
    void inWindow(FIRST, 'workbench.action.remote.showMenu').catch(
      () => undefined,
    );
    await waitForQuickPick(FIRST, 30_000);
    const indicator = (await quickPickRows(FIRST)).some(
      entry => entry.label === 'Reopen in Container',
    );
    await pressEscape(FIRST);
    const volume = await volumeOf(repository.url);
    const [recovery = ''] = await recoveryContainers(volume);
    const image = await inspected(recovery, '{{.Config.Image}}');
    // An edit of the working tree, never committed, which the build that follows must find in the volume.
    await execFileAsync('docker', [
      'exec',
      recovery,
      'sh',
      '-c',
      `echo c5965 > /workspaces/${FIRST}/c5965-edit.txt`,
    ]);
    const mark = containersLog().length;
    // The recovery container runs on the bootstrap image too, and always mounts the volume it recovers.
    const mountedVolumes = sampledBootstrapVolumes([recovery]);
    // With the entries already wrong the command is not run, so the comparison gives the verdict without a wait.
    const entriesHold = palette && !indicator;
    if (entriesHold) {
      await startInWindow(FIRST, 'remote-containers.reopenInContainer');
    }
    const again = entriesHold
      ? await waitForDialog(FIRST, 900_000)
      : {buttons: [], details: ''};
    const lines = containersLogSince(mark);
    // The volumes the retried attempt worked in, read from its own container's mount; the edit is read from the last.
    const mounted = await mountedVolumes();
    const attempted = mounted.at(-1);
    const edit =
      attempted === undefined
        ? {stdout: ''}
        : await execFileAsync('docker', [
            'run',
            '--rm',
            '--entrypoint',
            'cat',
            '-v',
            `${attempted}:/workspaces`,
            image,
            `/workspaces/${FIRST}/c5965-edit.txt`,
          ]).catch(() => ({stdout: ''}));
    // A clone into a new volume is seen here; one into the same volume can't be, since its folder holds files.
    const volumes = (await clonedVolumes(repository.url)).map(
      entry => entry.split(' ')[0],
    );
    await closeWindow(FIRST);
    deepStrictEqual(
      {
        palette,
        indicator,
        openedAsItIs: lines.some(line =>
          line.includes(
            `the folder /workspaces/${FIRST} holds files already and is opened as it is`,
          ),
        ),
        volumes,
        mounted,
        edit: edit.stdout.trim(),
        buttons: again.buttons,
        details: again.details,
      },
      {
        palette: true,
        indicator: false,
        openedAsItIs: true,
        volumes: [volume],
        mounted: [volume],
        edit: 'c5965',
        buttons: cloneFailureButtons(),
        details: failed.details,
      },
      `the log of the retry: ${JSON.stringify(lines.slice(-40))}`,
    );
  });

  it('F-0410 AC-30 (c6021-fixed-reopen): a Dockerfile fixed in the recovery container and not committed, then Reopen in Container, builds from the edit with no clone, connects as the repository’s dev container with the edit still in the workspace, and stops the recovery container without removing it', async () => {
    try {
      await startClone(repository.url);
      await waitForDialog(FIRST, 900_000);
      await recover(FIRST);
      const volume = await volumeOf(repository.url);
      const [recovery = ''] = await recoveryContainers(volume);
      // The fix and an edit of the working tree, neither committed, which the build that follows must find in the volume.
      await execFileAsync('docker', [
        'exec',
        recovery,
        'sh',
        '-c',
        `printf 'FROM mcr.microsoft.com/devcontainers/javascript-node:22\\nRUN touch /c6021-built\\n' > /workspaces/${FIRST}/.devcontainer/Dockerfile && echo c6021 > /workspaces/${FIRST}/c6021-edit.txt`,
      ]);
      const mark = containersLog().length;
      await startInWindow(FIRST, 'remote-containers.reopenInContainer');
      // A retry that does not connect is read below by the comparison, not waited for longer.
      await connectedToContainer(FIRST, 300_000).catch(() => undefined);
      const [built = ''] = (
        await execFileAsync('docker', [
          'ps',
          '-q',
          '--filter',
          `volume=${volume}`,
        ])
      ).stdout
        .split('\n')
        .filter(each => each !== '' && !recovery.startsWith(each));
      const lines = containersLogSince(mark);
      const title = (await windowTitle(FIRST)).includes(
        `${FIRST} [Dev Container`,
      );
      const state = await stoppedState(recovery);
      const listed = (
        await execFileAsync('docker', ['ps', '-a', '-q'])
      ).stdout.includes(recovery);
      const reading = {
        title,
        openedAsItIs: lines.some(line =>
          line.includes(
            `the folder /workspaces/${FIRST} holds files already and is opened as it is`,
          ),
        ),
        volumes: (await clonedVolumes(repository.url)).map(
          entry => entry.split(' ')[0],
        ),
        built: await ranIn(
          built,
          'sh',
          '-c',
          'test -e /c6021-built && echo yes',
        ),
        edit: await ranIn(built, 'cat', `/workspaces/${FIRST}/c6021-edit.txt`),
        recovery: state,
        listed,
      };
      // A window that does not close, as when the retry went wrong, is read by the comparison below.
      await closeWindow(FIRST).catch(() => undefined);
      deepStrictEqual(
        reading,
        {
          title: true,
          openedAsItIs: true,
          volumes: [volume],
          built: 'yes',
          edit: 'c6021',
          recovery: 'exited 0',
          listed: true,
        },
        `the log of the retry: ${JSON.stringify(lines.slice(-40))}`,
      );
    } finally {
      // The rows after this one read this volume as the clone whose build fails; what this row fixed in it is cloned afresh.
      await closeWindow(FIRST).catch(() => undefined);
      // A restore that fails is not allowed to hide the comparison above; the rows after it then fail on their own.
      await removeClone(repository.url)
        .then(() => reachRecovery(repository.url, FIRST))
        .then(() => closeWindow(FIRST))
        .catch(() => undefined);
    }
  });

  it('F-0410 AC-29: a stopped recovery container is restarted on its own image after the bootstrap image setting changed', async () => {
    const volume = await volumeOf(repository.url);
    const [container] = await recoveryContainers(volume);
    await execFileAsync('docker', ['stop', String(container)]);
    const before = await inspected(String(container), '{{.Image}}');
    await userSettings({'dev.containers.bootstrapImage': 'alpine:3.20'});
    await reachRecovery(repository.url, FIRST);
    deepStrictEqual(
      {
        containers: await recoveryContainers(volume),
        image: await inspected(String(container), '{{.Image}}'),
        running: await inspected(String(container), '{{.State.Running}}'),
        fromNewImage: await dockerLines(
          'ps',
          '-a',
          '-q',
          '--filter',
          `ancestor=alpine:3.20`,
          '--filter',
          `label=vsch.local.volume=${volume}`,
        ),
      },
      {
        containers: [container],
        image: before,
        running: 'true',
        fromNewImage: [],
      },
    );
    await closeWindow(FIRST);
    restoreUserSettings(settingsBefore);
  });

  it('F-0410 AC-28: a stopped container with the labels of another temp root is left as it is, and a new one is made', async () => {
    const volume = await volumeOf(repository.url);
    const [recovery] = await recoveryContainers(volume);
    await execFileAsync('docker', ['rm', '-f', String(recovery)]);
    const {stdout} = await execFileAsync('docker', [
      'create',
      '--label',
      `vsch.local.volume=${volume}`,
      '--label',
      'devcontainer.config_file=/other-root/vsch-other/recovery-volume/0/x/.devcontainer.json',
      'alpine:3.20',
      'sleep',
      '1d',
    ]);
    const stopped = stdout.trim();
    await reachRecovery(repository.url, FIRST);
    const containers = await recoveryContainers(volume);
    deepStrictEqual(
      {
        count: containers.length,
        oldKept: containers.some(each => stopped.startsWith(each)),
        oldRunning: await inspected(stopped, '{{.State.Running}}'),
        oldLabel: await inspected(
          stopped,
          '{{index .Config.Labels "devcontainer.config_file"}}',
        ),
      },
      {
        count: 2,
        oldKept: true,
        oldRunning: 'false',
        oldLabel:
          '/other-root/vsch-other/recovery-volume/0/x/.devcontainer.json',
      },
    );
    await closeWindow(FIRST);
  });

  it('F-0105 AC-17 (c218-recovery-help): in a Recovery Container window, Help and Report Issue... are listed unconditionally and Provide Feedback is listed as the sole match, while Get Started is absent; running each opens its address with no picker', async () => {
    await reachRecovery(repository.url, FIRST);
    // The window opens the failed attempt's log at a time of its own, and an editor that takes the focus closes a palette
    // that is open (macOS read 48385901095: the palette listed nothing), so the keys come after the log has opened.
    await waitFor(
      'the failed attempt’s log to open beside the configuration',
      async () =>
        (await editorTabNames(FIRST))
          .flat()
          .some(label => label.startsWith('dev-containers-attempt-')),
      60_000,
    );
    try {
      installBrowser();
      const listing = {
        help: (await paletteRows(FIRST, 'Dev Containers: Help')).includes(
          'Dev Containers: Help',
        ),
        report: (
          await paletteRows(FIRST, 'Dev Containers: Report Issue')
        ).includes('Dev Containers: Report Issue...'),
        getStarted: (
          await paletteRows(FIRST, 'Dev Containers: Get Started')
        ).includes('Dev Containers: Get Started with Dev Containers'),
        feedback: await paletteRows(FIRST, 'Dev Containers: Provide Feedback'),
      };
      await runFromPalette(FIRST, 'Dev Containers: Help');
      await waitFor(
        'the Help address to be opened',
        async () => {
          const prompt = await dialogOf(FIRST);
          if (prompt !== undefined) {
            await answerDialog(FIRST, 'Open');
          }
          return openedUrls().length > 0;
        },
        30_000,
      );
      const helpAddress = openedUrls();
      installBrowser();
      await runFromPalette(FIRST, 'Dev Containers: Provide Feedback');
      await waitFor(
        'the feedback address to be opened',
        async () => {
          const prompt = await dialogOf(FIRST);
          if (prompt !== undefined) {
            await answerDialog(FIRST, 'Open');
          }
          return openedUrls().length > 0;
        },
        30_000,
      );
      deepStrictEqual(
        {
          ...listing,
          helpAddress,
          feedbackAddress: openedUrls(),
          pick: (await quickPickOf(FIRST)) !== undefined,
          remoteName: (await windowState(FIRST)).remoteName,
        },
        {
          help: true,
          report: true,
          getStarted: false,
          feedback: ['Dev Containers: Provide Feedback'],
          helpAddress: [
            'https://github.com/remote-oss/remote/tree/main/docs/remote-containers',
          ],
          feedbackAddress: [
            'https://github.com/remote-oss/remote/issues/new/choose',
          ],
          pick: false,
          remoteName: 'dev-container',
        },
      );
    } finally {
      await closeWindow(FIRST).catch(() => undefined);
    }
  });

  it('F-0410 AC-16 (concurrency-part): two windows recovering two volumes at once each get a container that mounts only its own volume', async () => {
    await removeClone(repository.url);
    await removeClone(repository.otherUrl);
    // The editor reuses a window already open on the in-memory folder, so each clone runs up to its dialog, which leaves
    // that folder, before the next window opens; the two recoveries then run at the same time.
    for (const [source, folder] of [
      [repository.url, FIRST],
      [repository.otherUrl, SECOND],
    ] as const) {
      await startClone(source);
      await waitForDialog(folder, 900_000);
    }
    await Promise.all([FIRST, SECOND].map(recover));
    const mounts = await Promise.all(
      [repository.url, repository.otherUrl].map(async source => {
        const volume = await volumeOf(source);
        const containers = await recoveryContainers(volume);
        return {
          containers: containers.length,
          clones: (await mountsOf(String(containers[0]))).clones,
          volume,
        };
      }),
    );
    deepStrictEqual(
      mounts.map(each => [each.containers, each.clones === each.volume]),
      [
        [1, true],
        [1, true],
      ],
    );
    await closeWindow(FIRST);
    await closeWindow(SECOND);
  });

  it('#4664 (c4664-empty-volume): after a clone that failed before it wrote anything, the recovery container opens on the volume and its empty folder', async () => {
    await removeClone(NO_BRANCH);
    await reachRecovery(NO_BRANCH, REPOSITORY_FOLDER);
    const volume = await volumeOf(NO_BRANCH);
    const containers = await recoveryContainers(volume);
    const listing = await execFileAsync('docker', [
      'exec',
      String(containers[0]),
      'ls',
      '-A',
      `/workspaces/${REPOSITORY_FOLDER}`,
    ]);
    const shown = {
      remoteName: (await windowState(REPOSITORY_FOLDER)).remoteName,
      containers: containers.length,
      clones: (await mountsOf(String(containers[0]))).clones,
      listing: listing.stdout,
    };
    await closeWindow(REPOSITORY_FOLDER);
    await removeClone(NO_BRANCH);
    deepStrictEqual(shown, {
      remoteName: 'dev-container',
      containers: 1,
      clones: volume,
      listing: '',
    });
  });

  it('#4664 (c4664-second-choice): in a recovery window whose setup failed, the recovery button sets the recovery up again and ends in the same failure', async () => {
    await removeClone(repository.url);
    await startClone(repository.url);
    await waitForDialog(FIRST, 900_000);
    await userSettings({'dev.containers.bootstrapImage': UNREACHABLE_IMAGE});
    const first = await recoveryFailure();
    const mark = containersLog().length;
    const second = await recoveryFailure();
    const again = containersLogSince(mark);
    await closeWindow(FIRST);
    restoreUserSettings(settingsBefore);
    await removeClone(repository.url);
    deepStrictEqual(
      {
        first: first.details,
        second: second.details,
        buttons: second.buttons,
        resolvedAgain: again.some(line => line.endsWith('Resolving Remote')),
        pulledAgain: again.some(line => line.includes(UNREACHABLE_IMAGE)),
      },
      {
        first: SETUP_FAILED,
        second: SETUP_FAILED,
        buttons: cloneFailureButtons(),
        resolvedAgain: true,
        pulledAgain: true,
      },
    );
  });

  it('F-0410 AC-16, F-0704 AC-25 (c4403-identity-part): the recovery window is labelled Recovery Container, opens the configuration in a preview tab, the failed attempt’s log in a second group beside it, and shows the notice with Reopen in Container first', async () => {
    await removeClone(repository.url);
    await reachRecovery(repository.url, FIRST);
    const buttons = await shownNotice(FIRST);
    await waitFor(
      'the configuration in a preview tab',
      async () =>
        (await editorTabs(FIRST)).some(opened =>
          opened.label.startsWith('devcontainer'),
        ),
      60_000,
    );
    // The log opens after the configuration, so the row waits for it before reading the groups.
    await waitFor(
      'the attempt’s log in a second editor group',
      async () =>
        (await editorGroupLabels(FIRST).catch(() => []))[1]?.some(label =>
          label.startsWith('dev-containers-attempt-'),
        ) === true,
      60_000,
    );
    const groups = await editorGroupLabels(FIRST);
    const configuration = (await editorTabs(FIRST)).find(each =>
      each.label.startsWith('devcontainer'),
    );
    const log = (await editorTabs(FIRST)).find(each =>
      each.label.startsWith('dev-containers-attempt-'),
    );
    const facts = {
      title: (await windowTitle(FIRST)).includes('[Recovery Container]'),
      indicator: (await connectedIndicator(FIRST)).includes(
        'Recovery Container',
      ),
      buttons,
      preview: configuration?.preview,
      groups: groups.length,
      logAlone: groups[1]?.length,
      logPreview: log?.preview,
    };
    await closeWindow(FIRST);
    deepStrictEqual(facts, {
      title: true,
      indicator: true,
      buttons: [
        {label: 'Reopen in Container', primary: true},
        {label: "Don't Show Again", primary: false},
      ],
      preview: true,
      groups: 2,
      logAlone: 1,
      logPreview: true,
    });
  });

  it('F-0410 AC-17, AC-31 (c4403-dont-show): Don’t Show Again stops the notice for a reload of the window, and a new clone of the same volume shows it again; the reload keeps the container', async () => {
    await removeClone(repository.url);
    await reachRecovery(repository.url, FIRST);
    const volume = await volumeOf(repository.url);
    const [container] = await recoveryContainers(volume);
    const startedAt = await inspected(
      String(container),
      '{{.State.StartedAt}}',
    );
    await shownNotice(FIRST);
    try {
      await reloadWindow(FIRST);
      await connectedToContainer(FIRST, 900_000);
      const againAfterReload = (await shownNotice(FIRST)).length > 0;
      const sameContainer = {
        containers: await recoveryContainers(volume),
        startedAt: await inspected(String(container), '{{.State.StartedAt}}'),
      };
      await answerNotification(FIRST, NOTICE_START, "Don't Show Again");
      await reloadWindow(FIRST);
      await connectedToContainer(FIRST, 900_000);
      const quietAfterReload = await showsNoNotice(FIRST);
      await closeWindow(FIRST);
      await startClone(repository.url);
      await waitForDialog(FIRST, 900_000);
      await recover(FIRST);
      const againAfterClone = (await shownNotice(FIRST)).length > 0;
      await closeWindow(FIRST);
      deepStrictEqual(
        {againAfterReload, sameContainer, quietAfterReload, againAfterClone},
        {
          againAfterReload: true,
          sameContainer: {containers: [container], startedAt},
          quietAfterReload: true,
          againAfterClone: true,
        },
      );
    } finally {
      await closeWindow(FIRST).catch(() => undefined);
    }
  });

  it('F-0410 AC-17, AC-18 (c4403-reset): a notice stopped for one volume leaves another volume’s recovery window showing it, and the reset from the other window shows it again in the first', async () => {
    await removeClone(repository.url);
    await removeClone(repository.otherUrl);
    for (const [source, folder] of [
      [repository.url, FIRST],
      [repository.otherUrl, SECOND],
    ] as const) {
      await startClone(source);
      await waitForDialog(folder, 900_000);
    }
    await Promise.all([FIRST, SECOND].map(recover));
    try {
      await shownNotice(FIRST);
      await answerNotification(FIRST, NOTICE_START, "Don't Show Again");
      const otherShows = (await shownNotice(SECOND)).length > 0;
      await inWindow(SECOND, RESET);
      await reloadWindow(FIRST);
      await connectedToContainer(FIRST, 900_000);
      const firstAgain = (await shownNotice(FIRST)).length > 0;
      deepStrictEqual(
        {otherShows, firstAgain},
        {otherShows: true, firstAgain: true},
      );
    } finally {
      await inWindow(SECOND, RESET).catch(() => undefined);
      await closeWindow(FIRST).catch(() => undefined);
      await closeWindow(SECOND).catch(() => undefined);
    }
  });

  it('F-0404 AC-32 (c3256-volume-recovery): in a Recovery Container window, Open Workspace in Container starts its file dialog at the local home and lists its entries, never /workspaces, and Escape changes nothing', async () => {
    await reachRecovery(repository.url, FIRST);
    deepStrictEqual(await volumeStartIn(FIRST), expectedVolumeStart());
  });

  it('F-0410 AC-32 (c6018-stopped-reload-command): a recovery container stopped from outside is started again by Developer: Reload Window, with no new container, volume, clone, build or dialog', async () => {
    await assertReloadAfterStop(repository.url);
  });
});
