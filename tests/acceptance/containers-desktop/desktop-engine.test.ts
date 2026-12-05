import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  reloadWindow,
  reopenInContainer,
  startInWindow,
  variable,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {dockerExeStandIn} from '../windows/docker-exe-stand-in.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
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
  chooseQuickPickRow,
  dialogOf,
  pressEscape,
  quickPickRows,
  rememberPage,
  waitForDialog,
  waitForDialogElsewhere,
  waitForQuickPick,
} from '../windows/renderer.ts';

const DOCKER_PATH = 'dev.containers.dockerPath';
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
  const dialogs = sampled(
    async () => ({takenAt: Date.now(), dialog: await dialogOf(name)}),
    250,
  );
  start();
  const dialog = await waitForDialog(name, 180_000);
  const taken = await surfaces.stop();
  const shown = (await dialogs.stop()).find(each => each.dialog !== undefined);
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
    dialogAt: shown?.takenAt ?? 0,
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
    const standIn = dockerExeStandIn(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c4111-pipe'),
    );
    await setUserSetting(DOCKER_PATH, standIn.program);
    const folder = devContainerFolder('c4111-pipe', {name: 'c4111-pipe'});
    let name = '';
    try {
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
      deepStrictEqual(
        {
          processes: [processesBefore, desktopProcesses()],
          startingButtons:
            starting?.buttons[starting.messages.indexOf(STARTING)],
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
        {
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
      );
    } finally {
      await answerDialog(name, 'Cancel').catch(() => undefined);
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
          processes: [processesBefore, processesBefore],
          startingShown: false,
          connectingSeconds: 3,
          openingRemote: true,
          dialogAfterReload: true,
          buttons: [
            'Retry',
            'Edit devcontainer.json Locally',
            'More Actions...',
          ],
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

  it('F-0413 AC-63 (c4111-compose-windows): a Compose folder named F0413Win.Caps runs both services under project f0413wincaps, with app from its own image and no -uid image, an override file under the global storage, labels with Windows paths, and both containers Exited (137) within 30 seconds of Close Remote Connection', async () => {
    const folder = composeFolder({
      name: 'F0413Win.Caps',
      place: 'devcontainer',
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
          project: 'f0413wincaps_devcontainer',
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
