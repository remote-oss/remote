import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {
  closeWindow,
  containerConnectionHeld,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reloadWindow,
  reopenInContainer,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {dockerExeStandIn} from '../windows/docker-exe-stand-in.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {rowsOfOpenedView, VIEW} from '../windows/dev-containers-view.ts';
import {sampled, sampling} from '../windows/sampling.ts';
import {
  composeFolder,
  dockerRun,
  openedCompose,
  removeComposeContainers,
  runningServicesOf,
} from '../windows/compose-support.ts';
import {
  answerDialog,
  answerDialogAt,
  answerNotification,
  chooseQuickPickRow,
  dialogOf,
  notificationCentre,
  pressEscape,
  quickPickRows,
  rememberPage,
  statusBarText,
  toastFacts,
  waitForDialog,
  waitForDialogElsewhere,
  waitForQuickPick,
  welcomeLinks,
  welcomeText,
} from '../windows/renderer.ts';

const DOCKER_PATH = 'dev.containers.dockerPath';
const LAUNCHING = 'dev.containers.optimisticallyLaunchDocker';

/** How many readings of the 40 seconds after a Cancel must have been taken, every 500 ms less each reading's own time, for the quiet to count. */
const MINIMUM_READINGS = 20;
const LOCAL = 'local';
const ATTACH = 'remote-containers.attachToRunningContainer';
const GROUP = 'c4111';

/** A named pipe no engine listens on: Docker's answer through it is a stopped engine's. */
const MISSING_PIPE = 'npipe:////./pipe/c4111-missing';

const STARTING = 'Starting Docker (show log)';
const CONNECTING = 'Connecting to Dev Container (show log)';

/** How many Docker Desktop processes run now. */
function desktopProcesses(): number {
  return execFileSync('tasklist', [
    '/fo',
    'csv',
    '/nh',
    '/fi',
    'imagename eq Docker Desktop.exe',
  ])
    .toString()
    .split('\n')
    .filter(line => line.includes('Docker Desktop.exe')).length;
}

/** What window `name` showed from `begin` until its first dialog, and when that came. */
interface Watched {
  toasts: Array<{takenAt: number; messages: string[]; buttons: string[][]}>;
  indicators: Array<{takenAt: number; text: string}>;
  dialogAt: number;
  dialog: {message: string; details: string; buttons: string[]};
}

/** Samples toasts, the remote indicator and dialogs of window `name` while `start` runs, until a dialog shows. */
async function watchedUntilDialog(
  name: string,
  start: () => void,
): Promise<Watched> {
  const surfaces = sampling(name);
  start();
  const dialog = await waitForDialog(name, 180_000);
  const dialogAt = Date.now();
  const taken = await surfaces.stop();
  return {
    toasts: taken.map(sample => ({
      takenAt: sample.takenAt,
      messages: sample.toasts.map(toast => toast.message),
      buttons: sample.toasts.map(toast => toast.buttons),
    })),
    indicators: taken.map(sample => ({
      takenAt: sample.takenAt,
      text: sample.indicator,
    })),
    dialogAt,
    dialog: {
      message: dialog.message,
      details: dialog.details,
      buttons: dialog.buttons,
    },
  };
}

/** The value of the label `key` on the container `containerId`. */
async function labelOf(containerId: string, key: string): Promise<string> {
  const text = await dockerRun(
    'inspect',
    '-f',
    `{{index .Config.Labels "${key}"}}`,
    containerId,
  );
  return text.trim();
}

/** The status lines of every container, running or not, of the Compose project `project`. */
async function statesOf(project: string): Promise<string[]> {
  const text = await dockerRun(
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--format',
    '{{.Status}}',
  );
  return text.split('\n').filter(line => line !== '');
}

/** How many times the agent of window `name` has reported that the window activated. */
function activationsOf(name: string): number {
  return windowEvents(name).filter(each => each.event === 'activated').length;
}

/**
 * Runs AC-47's state: Docker Desktop running and the engine answering through a named pipe that does not exist, a
 * Reopen in Container in a window on the folder `folderName`, watched until the dialog. It gives what was read and what
 * AC-47 expects, so that a row with the same outcome, such as AC-49's, compares them after it has cleaned up. A
 * `launching` is the value of `dev.containers.optimisticallyLaunchDocker` to set for the run, and none leaves it as it is.
 */
async function pipeMissingRun(
  folderName: string,
  launching?: boolean,
): Promise<{actual: object; expected: object}> {
  const standIn = dockerExeStandIn(
    path.join(variable('HARNESS_RUN_FOLDER'), folderName),
  );
  await setUserSetting(DOCKER_PATH, standIn.program);
  const folder = devContainerFolder(folderName, {name: folderName});
  let name = '';
  try {
    if (launching !== undefined) {
      await setUserSetting(LAUNCHING, launching);
    }
    name = await openFolderWindow(folder);
    const processesBefore = desktopProcesses();
    standIn.steer({host: MISSING_PIPE});
    const begin = Date.now();
    const watched = await watchedUntilDialog(name, () => {
      inWindow(name, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
    });
    const checks = standIn
      .calls()
      .filter(call => call.text.startsWith('version '))
      .map(call => call.millis);
    const gaps = checks
      .slice(1)
      .map((millis, index) => millis - (checks[index] ?? 0));
    const starting = watched.toasts.find(sample =>
      sample.messages.includes(STARTING),
    );
    process.stdout.write(
      `c4111-pipe-missing: ${JSON.stringify({
        begin,
        dialogAt: watched.dialogAt,
        checks,
        gaps,
        calls: standIn
          .calls()
          .map(call => [call.millis, call.text.slice(0, 60)]),
      })}\n`,
    );
    return {
      actual: {
        desktopRunning: processesBefore > 0,
        processes: [processesBefore, desktopProcesses()],
        startingButtons: starting?.buttons[starting.messages.indexOf(STARTING)],
        startingWithinFiveSeconds:
          starting !== undefined && starting.takenAt - begin <= 5_000,
        rechecks: checks.length - 1,
        gapsAboutFiveSeconds: gaps.every(
          millis => millis >= 4_000 && millis <= 7_500,
        ),
        dialogAfterFirstCheck:
          watched.dialogAt - (checks[0] ?? 0) >= 28_000 &&
          watched.dialogAt - (checks[0] ?? 0) <= 40_000,
        dialog: watched.dialog,
      },
      expected: {
        desktopRunning: true,
        processes: [processesBefore, processesBefore],
        startingButtons: ['Cancel'],
        startingWithinFiveSeconds: true,
        rechecks: 6,
        gapsAboutFiveSeconds: true,
        dialogAfterFirstCheck: true,
        dialog: {
          message: 'Docker returned an error.',
          details: 'Make sure the Docker daemon is running.',
          buttons: ['Show Log', 'Cancel'],
        },
      },
    };
  } finally {
    await answerDialog(name, 'Cancel').catch(() => undefined);
    await closeWindow(name).catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
    if (launching !== undefined) {
      await setUserSetting(LAUNCHING, undefined);
    }
    await removeContainers(folder).catch(() => undefined);
    standIn.remove();
  }
}

describe('Dev Containers on Docker Desktop for Windows: the engine and the program (card #4111, part A)', function () {
  this.timeout(600_000);

  before(() => rememberPage(LOCAL));

  afterEach(async () => {
    await pressEscape(LOCAL).catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
  });

  it('F-0601 AC-30 (c4111-stopped): a container stopped after the picker opened gives the not-running dialog in the new window, with its buttons in the order Start Container, Close Remote, More Actions...', async () => {
    const name = 'c4111-stopped';
    await started(name, GROUP);
    const before = windowNames();
    try {
      await startInWindow(LOCAL, ATTACH);
      await waitForDialog(LOCAL, 60_000).then(
        () => answerDialog(LOCAL, 'Got It'),
        () => undefined,
      );
      await waitForQuickPick(LOCAL, 60_000);
      await waitFor(
        'the picker to list the container',
        async () =>
          (await quickPickRows(LOCAL)).some(each => each.label === `/${name}`),
        60_000,
      );
      await docker('stop', '-t', '0', name);
      await chooseQuickPickRow(LOCAL, `/${name}`);
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        name,
      );
      const context = await docker('context', 'show');
      const suffix = context === 'default' ? '' : ` @ ${context}`;
      const {dialog, address} = await waitForDialogElsewhere(LOCAL, 120_000);
      await answerDialogAt(address, 'Close Remote');
      deepStrictEqual(
        {details: dialog.details, buttons: dialog.buttons},
        {
          details: `Cannot attach to the container ${image} (${name})${suffix}, it is not running.`,
          buttons: ['Start Container', 'Close Remote', 'More Actions...'],
        },
      );
    } finally {
      for (const opened of windowNames().filter(
        each => !before.includes(each),
      )) {
        await closeWindow(opened).catch(() => undefined);
      }
      await removeGroup(GROUP);
    }
  });

  it('F-0202 AC-47 (c4111-pipe-missing): with Docker Desktop running and the engine answering through a named pipe that does not exist, Reopen in Container starts no Docker Desktop, shows Starting Docker with Cancel at about two seconds, re-checks six times about every five seconds, and gives way to the Docker error dialog at about thirty', async () => {
    const {actual, expected} = await pipeMissingRun('c4111-pipe');
    deepStrictEqual(actual, expected);
  });

  it('F-0202 AC-49 (c5696-pipe-missing-no-launch): with dev.containers.optimisticallyLaunchDocker off, the same state gives the same outcome: Starting Docker with Cancel, six re-checks about every five seconds, then the Docker error dialog', async () => {
    const {actual, expected} = await pipeMissingRun('c5696-no-launch', false);
    deepStrictEqual(actual, expected);
  });

  it('F-0202 AC-50 (c5696-pipe-missing-cancel): Cancel on Starting Docker takes the notification away at once, and nothing follows: no dialog, no connect, the window stays local, Docker Desktop keeps running, and the daemon reachable afterwards changes nothing', async () => {
    const standIn = dockerExeStandIn(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c5696-cancel'),
    );
    await setUserSetting(DOCKER_PATH, standIn.program);
    const folder = devContainerFolder('c5696-cancel', {name: 'c5696-cancel'});
    let name = '';
    try {
      name = await openFolderWindow(folder);
      const processesBefore = desktopProcesses();
      const activationsBefore = activationsOf(name);
      const stateBefore = await windowState(name);
      standIn.steer({host: MISSING_PIPE});
      inWindow(name, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
      const startingShown = await waitFor(
        'the Starting Docker notification',
        async () =>
          (await toastFacts(name)).some(toast => toast.message === STARTING),
        10_000,
      ).then(
        () => true,
        () => false,
      );
      const before = (await toastFacts(name))
        .map(toast => toast.message)
        .filter(message => message !== STARTING);
      await answerNotification(name, 'Starting Docker', 'Cancel');
      const cancelledAt = Date.now();
      const afterCancel = sampled(() => toastFacts(name), 100);
      await new Promise(resolve => setTimeout(resolve, 1_000));
      const goneWithinASecond = (await afterCancel.stop()).some(toasts =>
        toasts.every(toast => !toast.message.startsWith('Starting Docker')),
      );
      standIn.steer({});
      const later = sampled(async () => {
        const state = await windowState(name);
        return {
          dialog: await dialogOf(name),
          toasts: (await toastFacts(name))
            .map(toast => toast.message)
            .filter(message => !before.includes(message)),
          folders: state.folders,
          remoteAuthority: state.remoteAuthority,
        };
      }, 500);
      await new Promise(resolve => setTimeout(resolve, 40_000));
      const readings = await later.stop();
      const lateChecks = standIn
        .calls()
        .filter(
          call =>
            call.text.startsWith('version ') &&
            call.millis > cancelledAt + 1_000,
        ).length;
      deepStrictEqual(
        {
          desktopRunning: processesBefore > 0,
          processes: [processesBefore, desktopProcesses()],
          startingShown,
          goneWithinASecond,
          dialogsShown: readings.filter(each => each.dialog !== undefined)
            .length,
          readings: readings.length >= MINIMUM_READINGS,
          newToasts: readings.flatMap(each => each.toasts),
          stayedLocal: readings.every(
            each =>
              each.remoteAuthority === null &&
              each.folders.join('|') === stateBefore.folders.join('|'),
          ),
          newActivations: activationsOf(name) - activationsBefore,
          atMostOneLateCheck: lateChecks <= 1,
          containers: await devContainersOf(folder),
        },
        {
          desktopRunning: true,
          processes: [processesBefore, processesBefore],
          startingShown: true,
          goneWithinASecond: true,
          dialogsShown: 0,
          readings: true,
          newToasts: [],
          stayedLocal: true,
          newActivations: 0,
          atMostOneLateCheck: true,
          containers: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(DOCKER_PATH, undefined);
      await removeContainers(folder).catch(() => undefined);
      standIn.remove();
    }
  });

  it('F-0202 AC-53 (c4111-reload-pipe-missing): a connected window whose engine then answers through a named pipe that does not exist, on Reload Window, shows Opening Remote and Connecting to Dev Container for about thirty seconds, no Starting Docker, starts no Docker Desktop, and then the setup error dialog', async () => {
    const standIn = dockerExeStandIn(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c4111-reload'),
    );
    await setUserSetting(DOCKER_PATH, standIn.program);
    const folder = devContainerFolder('c4111-reload', {name: 'c4111-reload'});
    let name = '';
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const processesBefore = desktopProcesses();
      standIn.steer({host: MISSING_PIPE});
      const begin = Date.now();
      const watched = await watchedUntilDialog(name, () => {
        reloadWindow(name).catch(() => undefined);
      });
      const connecting = watched.toasts.filter(sample =>
        sample.messages.includes(CONNECTING),
      );
      deepStrictEqual(
        {
          desktopRunning: processesBefore > 0,
          processes: [processesBefore, desktopProcesses()],
          startingShown: watched.toasts.some(sample =>
            sample.messages.includes(STARTING),
          ),
          connectingSeconds: Math.round(
            ((connecting.at(-1)?.takenAt ?? 0) -
              (connecting[0]?.takenAt ?? 0)) /
              10_000,
          ),
          openingRemote: watched.indicators.some(sample =>
            sample.text.includes('Opening Remote'),
          ),
          dialogAfterReload: watched.dialogAt - begin >= 25_000,
          buttons: watched.dialog.buttons,
        },
        {
          desktopRunning: true,
          processes: [processesBefore, processesBefore],
          startingShown: false,
          connectingSeconds: 3,
          openingRemote: true,
          dialogAfterReload: true,
          buttons: recoveryButtons(),
        },
      );
    } finally {
      await answerDialog(name, 'Cancel').catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(DOCKER_PATH, undefined);
      await removeContainers(folder).catch(() => undefined);
      standIn.remove();
    }
  });

  it('F-0202 AC-59 (c5699-reload-recovers): a reload whose engine answers again during the re-checks goes straight on, with no dialog and no Starting Docker, and the window connects to the same container, its indicator starting with Dev Container', async () => {
    const standIn = dockerExeStandIn(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c5699-recovers'),
    );
    await setUserSetting(DOCKER_PATH, standIn.program);
    const folder = devContainerFolder('c5699-recovers', {
      name: 'c5699-recovers',
    });
    let name = '';
    let reloadedAt = 0;
    let steeredAt = 0;
    let surfaces: ReturnType<typeof sampling> | undefined;
    let taken:
      Awaited<ReturnType<ReturnType<typeof sampling>['stop']>> | undefined;
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const before = await devContainersOf(folder);
      standIn.steer({host: MISSING_PIPE});
      reloadedAt = Date.now();
      surfaces = sampling(name);
      reloadWindow(name).catch(() => undefined);
      function callsSinceReload(): string[] {
        return standIn
          .calls()
          .filter(call => call.millis >= reloadedAt)
          .map(call => call.text);
      }
      function rechecks(): number {
        return callsSinceReload().filter(
          text => text.split(' ')[0] === 'version',
        ).length;
      }
      await waitFor(
        'two re-checks after the reload',
        () => rechecks() >= 2,
        30_000,
      ).catch((caught: unknown) => {
        throw new Error(
          `${(caught as Error).message}; the calls since the reload: ${JSON.stringify(callsSinceReload())}`,
        );
      });
      standIn.steer({});
      steeredAt = Date.now();
      let dialogText = '';
      await waitFor(
        'the window to connect to its container or a dialog to show',
        async () => {
          const shown = await dialogOf(name);
          if (shown !== undefined) {
            dialogText = `${shown.message} | ${shown.details} | ${shown.buttons.join(', ')}`;
          }
          return dialogText !== '' || (await containerConnectionHeld(name));
        },
        120_000,
      );
      taken = await surfaces.stop();
      const after = await devContainersOf(folder);
      deepStrictEqual(
        {
          dialogSeen: dialogText !== '',
          dialogText,
          startingSeen: taken.some(sample =>
            sample.toasts.some(toast =>
              toast.message.startsWith('Starting Docker'),
            ),
          ),
          connected: await containerConnectionHeld(name),
          sameContainer: before.length === 1 && after.join() === before.join(),
          indicatorStarts: (
            await statusBarText(name, 'status.host')
          ).startsWith('Dev Container: c5699-recovers'),
          withinSixRechecks: rechecks() <= 6,
        },
        {
          dialogSeen: false,
          dialogText: '',
          startingSeen: false,
          connected: true,
          sameContainer: true,
          indicatorStarts: true,
          withinSixRechecks: true,
        },
      );
    } finally {
      const hosts = standIn.hosts();
      process.stdout.write(
        `c5699-reload-recovers trace (milliseconds after the reload; steer({}) at ${String(steeredAt - reloadedAt)}): ${JSON.stringify(
          standIn
            .calls()
            .filter(call => call.millis >= reloadedAt - 2000)
            .map(call => [
              call.millis - reloadedAt,
              call.text,
              hosts.find(each => each.millis === call.millis)?.text,
            ]),
        )}\n`,
      );
      if (taken === undefined) {
        await surfaces?.stop().catch(() => undefined);
      }
      await answerDialog(name, 'Cancel').catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(DOCKER_PATH, undefined);
      await removeContainers(folder).catch(() => undefined);
      standIn.remove();
    }
  });

  it('F-0202 AC-48, AC-58 (c5529-no-desktop-phrase): with Docker Desktop running and a fresh-open check that fails with a refused tcp port, a failing ssh DOCKER_HOST or no output at all, Reopen in Container shows the dialog as the check ends, with no re-check and no Docker Desktop start, and Starting Docker only for a check that runs past its two seconds', async () => {
    const forms: Array<Record<string, string>> = [
      {host: 'tcp://127.0.0.1:1'},
      {host: 'ssh://nobody@127.0.0.1:1'},
      {silent: ''},
    ];
    const seen: Array<{observed: unknown; band: string}> = [];
    const timings: string[] = [];
    for (const [index, files] of forms.entries()) {
      const group = `c5529-form-${String(index)}`;
      const standIn = dockerExeStandIn(
        path.join(variable('HARNESS_RUN_FOLDER'), group),
      );
      await setUserSetting(DOCKER_PATH, standIn.program);
      const folder = devContainerFolder(group, {name: group});
      let name = '';
      try {
        name = await openFolderWindow(folder);
        const processesBefore = desktopProcesses();
        // The first start of the CLI on a fresh runner is not the check's time: run it once in this form first.
        standIn.steer({...files, timed: ''});
        try {
          execFileSync(standIn.program, ['version'], {stdio: 'ignore'});
        } catch {
          // The form fails the call.
        }
        const warm = standIn.calls().length;
        const logged = containersLog().length;
        const watched = await watchedUntilDialog(name, () => {
          inWindow(name, 'remote-containers.reopenInContainer').catch(
            () => undefined,
          );
        });
        for (const line of containersLog()
          .slice(logged)
          .filter(each => each.includes('engine check:'))) {
          console.log(`acceptance: c5529 ${group}: ${line}`);
        }
        const checks = standIn.calls().slice(warm);
        const checkStart = checks[0]?.millis ?? 0;
        // Each end is paired with its own start, so calls that overlap or outlive the check cannot mix their times.
        const ends = standIn.ends().filter(each => each.started >= checkStart);
        const checkEnd = Math.max(...ends.map(each => each.ended), checkStart);
        const checkMilliseconds = checkEnd - checkStart;
        const cliMilliseconds = ends.reduce(
          (total, each) => total + (each.ended - each.started),
          0,
        );
        timings.push(
          `${group}: check ${String(checkMilliseconds)} ms, of which the CLI calls ${String(cliMilliseconds)} ms and the rest ${String(checkMilliseconds - cliMilliseconds)} ms; dialog ${String(watched.dialogAt - checkEnd)} ms after the check's end`,
        );
        console.log(`acceptance: c5529 ${timings.at(-1) ?? ''}`);
        // S332 was shown when a sampled toast carries it or the centre holds it at the dialog. It is gone when the check
        // ends, within core's 800 ms minimum: from the dialog the centre is polled until none is left, and what is left
        // 1000 ms after the check's end is quoted. A check that never showed it is read to 1000 ms after its end too.
        async function startingEntries(): Promise<string[]> {
          return (await notificationCentre(name)).filter(text =>
            text.startsWith('Starting Docker'),
          );
        }
        let startingLeft = await startingEntries();
        const startingAtDialog = startingLeft.length > 0;
        const settleBy = checkEnd + 1_000;
        while (startingLeft.length > 0 && Date.now() < settleBy) {
          await new Promise(resolve => setTimeout(resolve, 100));
          startingLeft = await startingEntries();
        }
        if (!startingAtDialog && Date.now() < settleBy) {
          await new Promise(resolve =>
            setTimeout(resolve, settleBy - Date.now()),
          );
          startingLeft = await startingEntries();
        }
        const startingShown =
          watched.toasts.some(sample => sample.messages.includes(STARTING)) ||
          startingAtDialog ||
          startingLeft.length > 0;
        if (startingLeft.length > 0) {
          timings.push(
            `${group}: left in the centre ${String(Date.now() - checkEnd)} ms after the check's end: ${JSON.stringify(startingLeft)}`,
          );
        }
        // AC-48: S332 never shows for a check under 1.75 s, and shows for one over 2.7 s; in between, either.
        const band =
          checkMilliseconds < 1_750
            ? 'never'
            : checkMilliseconds > 2_700
              ? 'shown'
              : 'either';
        seen.push({
          band,
          observed: {
            desktopRunning: processesBefore > 0,
            processesUnchanged: desktopProcesses() === processesBefore,
            rechecks:
              checks.filter(call => call.text.startsWith('version ')).length -
              1,
            starting:
              band === 'either' ? band : startingShown ? 'shown' : 'never',
            startingInCentre: startingLeft,
            dialogWithinSecond: watched.dialogAt - checkEnd <= 1_000,
            dialog: watched.dialog,
          },
        });
      } finally {
        await answerDialog(name, 'Cancel').catch(() => undefined);
        await closeWindow(name).catch(() => undefined);
        await setUserSetting(DOCKER_PATH, undefined);
        await removeContainers(folder).catch(() => undefined);
        standIn.remove();
      }
    }
    deepStrictEqual(
      seen.map(each => each.observed),
      seen.map(each => ({
        desktopRunning: true,
        processesUnchanged: true,
        rechecks: 0,
        starting: each.band,
        startingInCentre: [],
        dialogWithinSecond: true,
        dialog: {
          message: 'Docker returned an error.',
          details: 'Make sure the Docker daemon is running.',
          buttons: ['Show Log', 'Cancel'],
        },
      })),
      timings.join('; '),
    );
  });

  it('F-0202 AC-54 (c5529-reload-retry): Retry on the dialog that a reload shows once the engine answers again reconnects the window to the same container, its indicator starting with Dev Container: and the name', async () => {
    const standIn = dockerExeStandIn(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c5529-reload'),
    );
    await setUserSetting(DOCKER_PATH, standIn.program);
    const folder = devContainerFolder('c5529-reload-retry', {
      name: 'c5529-reload-retry',
    });
    let name = '';
    try {
      name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const before = await devContainersOf(folder);
      standIn.steer({host: MISSING_PIPE});
      await watchedUntilDialog(name, () => {
        reloadWindow(name).catch(() => undefined);
      });
      standIn.steer({});
      await answerDialog(name, 'Retry');
      await waitFor(
        'the window to hold its connection to the container again',
        () => containerConnectionHeld(name),
        300_000,
      );
      const indicator = await statusBarText(name, 'status.host');
      deepStrictEqual(
        {
          before: before.length,
          sameContainer: (await devContainersOf(folder)).join(),
          indicator: indicator.startsWith('Dev Container: c5529-reload-retry'),
        },
        {before: 1, sameContainer: before.join(), indicator: true},
      );
    } finally {
      await answerDialog(name, 'Cancel').catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(DOCKER_PATH, undefined);
      await removeContainers(folder).catch(() => undefined);
      standIn.remove();
    }
  });

  it('F-0203 AC-21 (c5529-desktop-running): with Docker Desktop running and the default dockerPath, the Dev Containers view shows no installing Docker link and the reopen shows no dialog', async () => {
    await setUserSetting(DOCKER_PATH, undefined);
    const folder = devContainerFolder('c5529-desktop-running', {
      name: 'c5529-desktop-running',
    });
    let name = '';
    try {
      name = await openFolderWindow(folder);
      await rowsOfOpenedView(name, () => true, 120_000, true);
      const installLinks = [
        ...(await welcomeLinks(name, VIEW)),
        (await welcomeText(name, VIEW)) ?? '',
      ].filter(text => /install(ing)? docker/iu.test(text));
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialogs: string[] = [];
      await waitFor(
        'the window to hold its container, with no dialog on the way',
        async () => {
          const shown = await dialogOf(name);
          if (shown !== undefined) {
            dialogs.push(shown.message);
            return true;
          }
          return containerConnectionHeld(name);
        },
        300_000,
      );
      deepStrictEqual(
        [
          desktopProcesses() > 0,
          installLinks,
          dialogs,
          (await devContainersOf(folder)).length,
        ],
        [true, [], [], 1],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0413 AC-63 (c4111-compose-windows): a Compose folder named F0413Win.Caps runs both services under project f0413wincaps, with app from its own image and no -uid image, an override file under the global storage, labels with Windows paths, and both containers Exited (137) within 30 seconds of Close Remote Connection', async () => {
    const folder = composeFolder({
      name: 'F0413Win.Caps',
      place: 'workspace',
    });
    try {
      const opened = await openedCompose(folder);
      const services = await runningServicesOf(opened.project);
      const configFiles = (
        await labelOf(
          opened.containerId,
          'com.docker.compose.project.config_files',
        )
      ).split(',');
      const image = (
        await dockerRun(
          'inspect',
          '-f',
          '{{.Config.Image}}',
          opened.containerId,
        )
      ).trim();
      const uidImages = (
        await dockerRun('images', '--format', '{{.Repository}}')
      )
        .split('\n')
        .filter(each => each.startsWith('vsc-') && each.endsWith('-uid'));
      const override = configFiles.at(-1) ?? '';
      await closeWindow(opened.name);
      await waitFor(
        'both containers to be Exited (137)',
        async () => {
          const states = await statesOf(opened.project);
          return (
            states.length === 2 &&
            states.every(state => state.startsWith('Exited (137)'))
          );
        },
        30_000,
      );
      deepStrictEqual(
        {
          project: opened.project,
          services,
          ownImage: image === variable('HARNESS_DEVCONTAINER_IMAGE'),
          uidImages,
          overrideInStorage:
            /^[a-z]:\\.*\\globalStorage\\remote-oss\.remote-containers\\data\\docker-compose\\[^\\]+$/iu.test(
              override,
            ) && existsSync(override),
          windowsPaths: [
            ...configFiles,
            await labelOf(
              opened.containerId,
              'com.docker.compose.project.working_dir',
            ),
          ].map(each => /^[a-z]:\\/u.test(each)),
          exited: (await statesOf(opened.project)).length,
        },
        {
          project: 'f0413wincaps',
          services: ['app', 'db'],
          ownImage: true,
          uidImages: [],
          overrideInStorage: true,
          windowsPaths: [true, true, true],
          exited: 2,
        },
      );
    } finally {
      await removeComposeContainers();
    }
  });
});
