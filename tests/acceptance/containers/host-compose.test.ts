import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  type ShownDialog,
  waitForDialog,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  composeContainersOfRun,
  composeFolder,
  removeComposeContainers,
  serviceLines,
} from '../windows/compose-support.ts';
import {coreButtons} from '../windows/platform-forms.ts';

const execFileAsync = promisify(execFile);

/** The requirements no runner meets, which both configurations of the row carry. */
const REQUIREMENTS = {cpus: 4096, memory: '512gb'};

/** The message of the host-requirements dialog. */
const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** The daemon's figures, then the configuration's requirements, as the dialog's details give them. */
const DETAILS =
  /^Docker daemon: CPUs \d+, RAM [\d.]+gb(, GPU)?\s*devcontainer\.json: CPUs 4096, RAM 512gb$/;

/** The window and folder names of the row. */
const IMAGE = 'c5566-image';
const COMPOSE = 'c5566-compose';

/** What a dialog shows that the row compares: its message, its details and its buttons. */
interface Shown {
  message: string;
  details: string;
  buttons: string[];
}

/** The parts of `dialog` that the host-requirements dialog is compared by. */
function shownOf(dialog: ShownDialog): Shown {
  return {
    message: dialog.message,
    details: dialog.details,
    buttons: [...dialog.buttons].sort(),
  };
}

/** Starts Reopen in Container in window `name` and gives the dialog it raises, with the command still pending. */
async function reopenToDialog(name: string): Promise<{
  dialog: ShownDialog;
  running: Promise<unknown>;
}> {
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  running.catch(() => undefined);
  return {dialog: await waitForDialog(name, 300_000), running};
}

/** The limits a container's host configuration holds, as the engine reports them. */
async function limitsOf(containerId: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{.HostConfig.NanoCpus}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}}',
    containerId,
  ]);
  return stdout.trim();
}

describe('The host-requirements dialog of a Compose configuration (card #5566, F-0206)', function () {
  this.timeout(900_000);

  const windows: string[] = [];
  const folders: string[] = [];

  afterEach(async () => {
    for (const name of windows.splice(0)) {
      await closeWindow(name).catch(() => undefined);
    }
    await removeComposeContainers();
    await removeContainers(devContainerFolder(IMAGE, {name: IMAGE})).catch(
      () => undefined,
    );
  });

  it('F-0206 AC-19 (c5566-compose): a Compose configuration with unmet cpus and memory shows the dialog of an image configuration, Cancel leaves the window local with no container of the project, and Continue connects with no limit applied', async () => {
    const imageFolder = devContainerFolder(IMAGE, {
      name: IMAGE,
      hostRequirements: REQUIREMENTS,
    });
    folders.push(imageFolder);
    const imageName = await openFolderWindow(imageFolder);
    windows.push(imageName);
    const fromImage = await reopenToDialog(imageName);
    await answerDialog(imageName, 'Cancel');
    await fromImage.running;
    const composeText = [
      'services:',
      ...serviceLines('app', [
        '    volumes:',
        `      - "..:/workspaces/${COMPOSE}"`,
      ]),
      '',
    ].join('\n');
    const folder = composeFolder({
      name: COMPOSE,
      place: 'devcontainer',
      composeText,
      configuration: {hostRequirements: REQUIREMENTS},
    });
    folders.push(folder);
    const name = await openFolderWindow(folder);
    windows.push(name);
    const cancelled = await reopenToDialog(name);
    await answerDialog(name, 'Cancel');
    await cancelled.running;
    const afterCancel = {
      remoteName: (await windowState(name)).remoteName,
      containers: await devContainersOf(folder),
      project: await composeContainersOfRun(),
    };
    const continued = await reopenToDialog(name);
    await answerDialog(name, 'Continue');
    await continued.running;
    await connectedToContainer(name, 600_000);
    const [containerId = ''] = await devContainersOf(folder);
    const image = shownOf(fromImage.dialog);
    deepStrictEqual(
      {
        image: {
          message: image.message,
          details: DETAILS.test(image.details),
          buttons: image.buttons,
        },
        compose: [shownOf(cancelled.dialog), shownOf(continued.dialog)],
        afterCancel,
        limits: await limitsOf(containerId),
      },
      {
        image: {
          message: MESSAGE,
          details: true,
          buttons: coreButtons(['Cancel', 'Continue']).sort(),
        },
        compose: [image, image],
        afterCancel: {remoteName: null, containers: [], project: []},
        limits: '0 0 0',
      },
    );
  });
});
