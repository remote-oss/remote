import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  devContainersOf,
  reloadWindow,
  reopenInContainer,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {rowsWhen, VIEW} from '../windows/dev-containers-view.ts';
import {removeContainer, runContainer} from './scratch-containers.ts';
import {
  openFolderWindow,
  clearEarlierRows,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  notificationCentre,
  rowDetails,
  rowContextMenu,
  titleAction,
  titleActions,
  toggleRow,
  unwatchView,
  viewFrames,
  type ViewFrame,
  viewRows,
  watchView,
  welcomeLinkTargets,
  welcomeText,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** The headers of the groups of the view, in order. */
const GROUPS = ['Dev Containers', 'Other Containers'];

/** How soon after a change of Docker the view follows it, in milliseconds (F-0901 AC-56). */
const FOLLOW_MILLISECONDS = 5_000;

/** The start of the notification F-0402 shows in a local window whose folder holds a configuration; it is not the view's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

/** The title actions of the view of window `name` once it has any: what the view shows while it lists containers. */
async function shownTitleActions(name: string): Promise<string[]> {
  let shown: string[] = [];
  await waitFor(
    'the title actions of the view',
    async () => {
      shown = await titleActions(name, VIEW);
      return shown.length > 0;
    },
    FOLLOW_MILLISECONDS,
  );
  return shown;
}

/** Whether view rows of window `name` hold a row whose description is `containerName`. */
async function lists(name: string, containerName: string): Promise<boolean> {
  try {
    return ((await viewRows(name, VIEW)) ?? []).some(
      each => each.description === containerName,
    );
  } catch {
    return false;
  }
}

/**
 * Starts a plain container, so that the view has a row to show (on an engine with no container it shows its welcome
 * text), then opens a local window on a new folder named `folderName` with its Dev Containers view showing rows.
 */
async function windowWithRows(folderName: string): Promise<string> {
  await runContainer(runScopedName(`${folderName}-seed`));
  const name = await openFolderWindow(devContainerFolder(folderName));
  await inWindow(name, 'workbench.view.remote');
  await rowsWhen(name, rows => rows.length > 0);
  return name;
}

/** The title actions the view keeps while it lists containers, in order: F-0901 AC-56's three less "New Dev Container...", whose command card #1979 registers. */
const TITLE_ACTIONS = ['Clean Up Dev Containers...', 'Refresh'];

/** How long after the last event of a case the view must show the current list, in milliseconds (F-0901 AC-56). */
const LIST_BOUND_MILLISECONDS = 1_000;

/** The icon the view gives the row of a container in each state of Docker. */
const STATE_ICONS: Readonly<Record<string, string>> = {
  running: 'vm-running',
  exited: 'vm',
  paused: 'vm-outline',
};

/** The rows of `rows` that belong to the run's containers, as `name icon`, in the order of the names. */
function ownRows(rows: readonly string[]): string[] {
  return rows
    .filter(each => each.includes(`-${variable('HARNESS_RUN_ID')} `))
    .sort();
}

/** The Docker welcome the view shows while Docker cannot be reached, whole (F-0901 WELCOME:targetsContainers#0). */
const DOCKER_WELCOME =
  'Get started with containers by installing Docker or by visiting the help view. Refresh after installation and startup.';

/** The notifications of window `name` that are not the reopen offer of F-0402, which is not the view's. */
async function notShown(name: string): Promise<string[]> {
  return (await notificationCentre(name)).filter(
    text => !text.startsWith(REOPEN_NOTIFICATION),
  );
}

/** How soon after the setting changes the view follows it, in milliseconds: the criterion's "about 3 seconds" with a second to read (F-0901 AC-44). */
const DOCKER_PATH_MILLISECONDS = 4_000;

/** The run's own rows of the view of window `name`, as `name icon`, in the order of the names. */
async function ownRowsOf(name: string): Promise<string[]> {
  return ownRows(
    ((await rowDetails(name, VIEW)) ?? []).map(
      each => `${each.description} ${each.icon}`,
    ),
  );
}

/** The rows the view should show for the containers of the run that Docker holds now, as `name icon`. */
async function currentRows(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'ps',
    '--all',
    '--filter',
    `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    '--format',
    '{{.Names}} {{.State}}',
  ]);
  return stdout
    .split('\n')
    .filter(line => line !== '')
    .map(line => {
      const [containerName = '', state = ''] = line.split(' ');
      return `${containerName} ${STATE_ICONS[state] ?? state}`;
    })
    .sort();
}

/** Waits until the clock shows `moment`, in milliseconds since the epoch. */
async function sleepUntil(moment: number): Promise<void> {
  const wait = moment - Date.now();
  if (wait > 0) {
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/** What a case of F-0901 AC-56 read of the frames its events left in the view. */
interface Followed {
  /** The frames that lack a title action or show welcome text or a message, as JSON. */
  broken: string[];
  /** The rows of the frame in force `LIST_BOUND_MILLISECONDS` after the last event. */
  atBound: string[];
  /** The rows of the last frame. */
  last: string[];
  /** The rows of the frames that are neither empty nor one of the allowed lists, as JSON. */
  strays: string[];
  /** The rows Docker holds. */
  expected: string[];
}

/**
 * Reads the frames of window `name` since its `watchView`, once the bound after `lastEvent` has passed and a margin: the
 * frames that break the criterion's invariants, the list at the bound and at the end, and Docker's list. A frame
 * between the events may be empty or one of the `allowed` lists; with none given, any list is allowed.
 */
async function followed(
  name: string,
  lastEvent: number,
  allowed?: ReadonlyArray<readonly string[]>,
): Promise<Followed> {
  await sleepUntil(lastEvent + LIST_BOUND_MILLISECONDS + 500);
  const frames: ViewFrame[] = await viewFrames(name);
  function listOf(frame: ViewFrame | undefined): string[] {
    return ownRows(frame?.rows ?? []);
  }
  const atBound =
    [...frames]
      .reverse()
      .find(frame => frame.at <= lastEvent + LIST_BOUND_MILLISECONDS) ??
    frames[0];
  return {
    broken: frames
      .filter(
        frame =>
          frame.titleActions.join('|') !== TITLE_ACTIONS.join('|') ||
          frame.welcome !== '' ||
          frame.message !== '',
      )
      .map(frame => JSON.stringify(frame)),
    atBound: listOf(atBound),
    last: listOf(frames[frames.length - 1]),
    strays:
      allowed === undefined
        ? []
        : frames
            .map(listOf)
            .filter(
              rows =>
                rows.length > 0 &&
                !allowed.some(
                  each => JSON.stringify(each) === JSON.stringify(rows),
                ),
            )
            .map(rows => JSON.stringify(rows)),
    expected: await currentRows(),
  };
}

/** What a case that the view follows exactly reads: no broken frame, no stray list, and Docker's list at the bound and at the end. */
function following(read: Followed): Followed {
  return {
    broken: [],
    atBound: read.expected,
    last: read.expected,
    strays: [],
    expected: read.expected,
  };
}

/** Runs `workers` loops for `milliseconds`, each running a container and then forcing it away, and gives the moment the last call returned. */
async function storm(
  prefix: string,
  workers: number,
  milliseconds: number,
): Promise<number> {
  const end = Date.now() + milliseconds;
  await Promise.all(
    [...Array(workers).keys()].map(async worker => {
      for (let round = 0; Date.now() < end; round += 1) {
        const stormed = runScopedName(
          `${prefix}-${String(worker)}-${String(round)}`,
        );
        await runContainer(stormed);
        if (Date.now() < end) {
          await removeContainer(stormed);
        }
      }
    }),
  );
  return Date.now();
}

describe('the Dev Containers view follows Docker (card containers-31)', function () {
  this.timeout(600_000);

  beforeEach(clearEarlierRows);

  it('F-0901 AC-56 (gate-row-14-part): a container started from the command line gets its row, and one removed loses it, each within 5 s and with no Refresh; through a single run, stop, start and removal, a burst of creations and a storm of runs and forced removals the title actions stay, no welcome text or message shows, and 1 s after the last event the view shows the current list', async () => {
    const started = runScopedName('events-one-c');
    const name = await windowWithRows('events-one');
    const initialActions = await shownTitleActions(name);
    await runContainer(started);
    await waitFor(
      'the row of the started container',
      () => lists(name, started),
      FOLLOW_MILLISECONDS,
    );
    await removeContainer(started);
    await waitFor(
      'the row of the removed container to go',
      async () => !(await lists(name, started)),
      FOLLOW_MILLISECONDS,
    );
    const single = runScopedName('events-one-single');
    const reads: Followed[] = [];
    let before = await currentRows();
    for (const step of [
      () => runContainer(single),
      () => execFileAsync('docker', ['stop', single]),
      () => execFileAsync('docker', ['start', single]),
      () => removeContainer(single),
    ]) {
      await watchView(name, VIEW);
      await step();
      const lastEvent = Date.now();
      const after = await currentRows();
      // A forced removal of a running container stops it first, so its row may show as exited for a moment.
      const stopped = before.map(each =>
        each.startsWith(single) ? each.replace('vm-running', 'vm') : each,
      );
      reads.push(await followed(name, lastEvent, [before, stopped, after]));
      before = after;
    }
    await watchView(name, VIEW);
    await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map(each =>
        runContainer(runScopedName(`events-one-burst-${each}`)),
      ),
    );
    reads.push(await followed(name, Date.now()));
    await watchView(name, VIEW);
    reads.push(await followed(name, await storm('events-one-storm', 3, 4_000)));
    await unwatchView(name);
    deepStrictEqual(
      [initialActions, reads],
      [TITLE_ACTIONS, reads.map(following)],
    );
    await closeWindow(name);
  });

  it('F-0901 AC-44: in a local window a dockerPath that names no program gives the Docker welcome, whole, within about 3 s (read at ≤ 4 s), with no title actions and no notification, and the old one brings the same rows and the title actions back within the same bound, with no Refresh or reload', async () => {
    const name = await windowWithRows('events-two');
    const before = await shownTitleActions(name);
    const rowsBefore = await ownRowsOf(name);
    const changed = Date.now();
    await setUserSetting(
      'dev.containers.dockerPath',
      path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker'),
    );
    let welcomed: unknown[] | undefined;
    let welcomeMilliseconds: number | undefined;
    try {
      await waitFor(
        'the Docker welcome',
        async () => {
          try {
            return (await welcomeText(name, VIEW)) !== undefined;
          } catch {
            return false;
          }
        },
        FOLLOW_MILLISECONDS,
      );
      welcomeMilliseconds = Date.now() - changed;
      welcomed = [
        await welcomeText(name, VIEW),
        await welcomeLinkTargets(name, VIEW),
        await notShown(name),
        await titleActions(name, VIEW),
      ];
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
    const fixed = Date.now();
    await waitFor(
      'the rows and the title actions to return',
      async () => {
        try {
          return (
            (await titleActions(name, VIEW)).join() === before.join() &&
            (await ownRowsOf(name)).join() === rowsBefore.join()
          );
        } catch {
          return false;
        }
      },
      FOLLOW_MILLISECONDS,
    );
    const returnMilliseconds = Date.now() - fixed;
    deepStrictEqual(
      [
        welcomed,
        welcomeMilliseconds <= DOCKER_PATH_MILLISECONDS,
        returnMilliseconds <= DOCKER_PATH_MILLISECONDS,
        await notShown(name),
      ],
      [
        [
          DOCKER_WELCOME,
          [
            ['installing Docker', 'command:remote-containers.installDocker'],
            ['help view', 'command:~remote.helpPanel.focus'],
            ['Refresh', 'command:remote-containers.explorerTargetsRefresh'],
          ],
          [],
          [],
        ],
        true,
        true,
        [],
      ],
      `the welcome took ${String(welcomeMilliseconds)} ms and the rows ${String(returnMilliseconds)} ms`,
    );
    await closeWindow(name);
  });

  it('F-0901 AC-45: in a dev container window a dockerPath that names no program changes nothing (the groups and the title actions stay), and a container started afterwards still gets its row, with no welcome', async () => {
    const later = runScopedName('events-three-c');
    const folder = devContainerFolder('events-three');
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    await inWindow(name, 'workbench.view.remote');
    await rowsWhen(name, rows => rows.length > 0);
    const before = await shownTitleActions(name);
    await setUserSetting(
      'dev.containers.dockerPath',
      path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker'),
    );
    try {
      await runContainer(later);
      await waitFor(
        'the row of the container started after the change',
        () => lists(name, later),
        FOLLOW_MILLISECONDS,
      );
      deepStrictEqual(
        [
          await welcomeText(name, VIEW),
          await titleActions(name, VIEW),
          ((await viewRows(name, VIEW)) ?? []).some(
            each => each.label === 'Dev Containers',
          ),
        ],
        [undefined, before, true],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
    await closeWindow(name);
  });

  /** Whether each group header of window `name`'s view is expanded; undefined for a header that is not shown. */
  async function headerStates(
    name: string,
  ): Promise<Record<string, boolean | undefined>> {
    const rows = (await viewRows(name, VIEW)) ?? [];
    return Object.fromEntries(
      GROUPS.map(label => [
        label,
        rows.find(each => each.label === label)?.expanded,
      ]),
    );
  }

  /** Lets the view follow Docker: its events come within a second. */
  function settled(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 3_000));
  }

  it('F-0901 AC-57 (collapse): a collapsed header stays collapsed through a Refresh and every start, run and stop; a group that empties comes back expanded; a reload expands both; a header has no context menu', async () => {
    const running = runScopedName('events-five-a');
    const stopped = runScopedName('events-five-stopped');
    const startedLater = runScopedName('events-five-b');
    const afterEmptied = runScopedName('events-five-c');
    const folder = devContainerFolder('events-five', {name: 'Events Five'});
    const own = await openFolderWindow(folder);
    await reopenInContainer(own);
    await inWindow(own, 'workbench.view.remote');
    await rowsWhen(own, rows => rows.length > 0);
    // The row of the window's own dev container has a menu; a header, by the same right click, has none.
    const ownMenu = await rowContextMenu(own, VIEW, 'events-five');
    await closeWindow(own);
    await runContainer(running);
    await execFileAsync('docker', [
      'create',
      '--name',
      stopped,
      ...runLabelArguments(),
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '600',
    ]);
    const name = await openFolderWindow(devContainerFolder('events-five-from'));
    await inWindow(name, 'workbench.view.remote');
    await rowsWhen(name, rows =>
      GROUPS.every(group => rows.some(each => each.label === group)),
    );
    await toggleRow(name, VIEW, 'Other Containers');
    const steps: Array<Record<string, boolean | undefined>> = [
      await headerStates(name),
    ];
    async function afterEach(): Promise<void> {
      await settled();
      steps.push(await headerStates(name));
    }
    await titleAction(name, VIEW, 'Refresh');
    await afterEach();
    await execFileAsync('docker', ['start', stopped]);
    await afterEach();
    await runContainer(startedLater);
    await afterEach();
    const [devId] = await devContainersOf(folder);
    await execFileAsync('docker', ['stop', devId ?? '']);
    await afterEach();
    const menus = [
      await rowContextMenu(name, VIEW, 'Other Containers'),
      await rowContextMenu(name, VIEW, 'Dev Containers'),
    ];
    for (const plain of [running, stopped, startedLater]) {
      await removeContainer(plain);
    }
    await settled();
    const emptied = (await headerStates(name))['Other Containers'];
    await runContainer(afterEmptied);
    await settled();
    const returned = await headerStates(name);
    await toggleRow(name, VIEW, 'Other Containers');
    await toggleRow(name, VIEW, 'Dev Containers');
    const collapsed = await headerStates(name);
    await reloadWindow(name);
    await inWindow(name, 'workbench.view.remote');
    await rowsWhen(name, rows =>
      GROUPS.every(group => rows.some(each => each.label === group)),
    );
    const reloaded = await headerStates(name);
    deepStrictEqual(
      {
        steps,
        ownMenuHasRebuild: ownMenu.includes('Rebuild Container'),
        menus,
        emptied,
        returned,
        collapsed,
        reloaded,
      },
      {
        steps: [
          {'Dev Containers': true, 'Other Containers': false},
          {'Dev Containers': true, 'Other Containers': false},
          {'Dev Containers': true, 'Other Containers': false},
          {'Dev Containers': true, 'Other Containers': false},
          {'Dev Containers': true, 'Other Containers': false},
        ],
        ownMenuHasRebuild: true,
        menus: [[], []],
        emptied: undefined,
        returned: {'Dev Containers': true, 'Other Containers': true},
        collapsed: {'Dev Containers': false, 'Other Containers': false},
        reloaded: {'Dev Containers': true, 'Other Containers': true},
      },
    );
    await closeWindow(name);
  });
});
