/**
 * @fileoverview Host requirements recorded in an image's label (card #5548, F-0206 AC-23, AC-27 and AC-28, BR-13): the
 * dialog counts them with the configuration's own, and a GPU the label asks for is not asked about unless something
 * else is unmet.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  variable,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  notificationCentre,
  pressEscape,
  waitForDialog,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** The two local images: one whose label records four thousand CPUs, one whose label records a GPU. */
const CPUS_IMAGE = 'remote-oss-labels-cpus:1';
const GPU_IMAGE = 'remote-oss-labels-gpu:1';

/** The key the dev container format gives the GPU requirement, which is shorter than a name may be. */
const GPU_KEY = 'gpu';

/** Builds the image `image` from the run's base image, with a `devcontainer.metadata` label that records `requirements`. */
async function buildLabelled(
  image: string,
  requirements: Record<string, unknown>,
): Promise<void> {
  const building = execFileAsync('docker', ['build', '-t', image, '-']);
  const metadata = JSON.stringify([{hostRequirements: requirements}]);
  building.child.stdin?.end(
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='${metadata}'\n`,
  );
  await building;
}

/** The configuration's part of the dialog that Reopen in Container raises for `folder`, which Cancel then answers. */
async function configurationPartOf(folder: string): Promise<string> {
  const name = await openFolderWindow(folder);
  try {
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name, 120_000);
    await answerDialog(name, 'Cancel');
    await running;
    return /devcontainer\.json: (.+)$/.exec(dialog.details)?.[1] ?? '';
  } finally {
    await closeWindow(name);
    await removeContainers(folder);
  }
}

/** The message of the first dialog window `name` shows before it is connected to its container, answered with Escape; none when it connects first. */
async function dialogBeforeConnected(name: string): Promise<string[]> {
  const progress = {settled: false};
  const connected = connectedToContainer(name, 300_000);
  connected.then(
    () => {
      progress.settled = true;
    },
    () => {
      progress.settled = true;
    },
  );
  while (!progress.settled) {
    const shown = await dialogOf(name);
    if (shown !== undefined) {
      await pressEscape(name);
      return [shown.message];
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await connected;
  return [];
}

describe('Host requirements in an image label (card #5548, F-0206)', function () {
  this.timeout(600_000);

  before(async () => {
    const {stdout} = await execFileAsync('docker', [
      'info',
      '--format',
      '{{json .Runtimes}}',
    ]);
    if (stdout.includes('nvidia')) {
      throw new Error(
        'the daemon has an nvidia runtime: the rows need a host without a GPU',
      );
    }
    await buildLabelled(CPUS_IMAGE, {cpus: 4096});
    await buildLabelled(GPU_IMAGE, {[GPU_KEY]: true});
  });

  after(async () => {
    await execFileAsync('docker', ['rmi', '-f', CPUS_IMAGE, GPU_IMAGE]);
  });

  it('F-0206 AC-23 (c5548-label-cpus): an image label that records more CPUs than the daemon has shows in the dialog whether the configuration asks for fewer or for none', async () => {
    deepStrictEqual(
      [
        await configurationPartOf(
          devContainerFolder('c5548-label-cpus-low', {
            name: 'c5548-label-cpus-low',
            image: CPUS_IMAGE,
            hostRequirements: {cpus: 1},
          }),
        ),
        await configurationPartOf(
          devContainerFolder('c5548-label-cpus-none', {
            name: 'c5548-label-cpus-none',
            image: CPUS_IMAGE,
          }),
        ),
      ],
      ['CPUs 4096', 'CPUs 4096'],
    );
  });

  it('F-0206 AC-27 (c5548-label-gpu-listed): an image label that records a GPU ends the configuration line of the dialog with ", GPU"', async () => {
    deepStrictEqual(
      await configurationPartOf(
        devContainerFolder('c5548-label-gpu-listed', {
          name: 'c5548-label-gpu-listed',
          image: GPU_IMAGE,
          hostRequirements: {cpus: 4096},
        }),
      ),
      'CPUs 4096, GPU',
    );
  });

  it('F-0206 AC-28 (c5548-label-gpu-quiet): an image label that records a GPU, with detection on a host without one, shows no dialog, no GPU warning, and no device request', async () => {
    const folder = devContainerFolder('c5548-label-gpu-quiet', {
      name: 'c5548-label-gpu-quiet',
      image: GPU_IMAGE,
    });
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialogs = await dialogBeforeConnected(name);
      await running.catch(() => undefined);
      const lines = containersLog()
        .slice(mark)
        .filter(line => /gpu/i.test(line) && /optional/i.test(line));
      const [containerId] = await devContainersOf(folder);
      const requests =
        containerId === undefined
          ? 'no container'
          : (JSON.parse(
              (
                await execFileAsync('docker', [
                  'inspect',
                  '--format',
                  '{{json .HostConfig.DeviceRequests}}',
                  containerId,
                ])
              ).stdout,
            ) as unknown);
      const notices = (await notificationCentre(name)).filter(text =>
        text.includes('host requirements'),
      );
      await closeWindow(name);
      deepStrictEqual([dialogs, lines, notices, requests], [[], [], [], null]);
    } finally {
      await removeContainers(folder);
    }
  });
});
