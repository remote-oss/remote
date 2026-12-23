import {deepStrictEqual} from 'node:assert';
import {totalmem} from 'node:os';
import {docker} from '../windows/attach-support.ts';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';
import {
  cleanedUp,
  daemonLine,
  figuresOf,
  gigabytes,
  inspected,
  limitsOf,
  listsNvidia,
  REQUIREMENTS_BUTTONS,
  REQUIREMENTS_MESSAGE,
  requirementsDialogOf,
  waitForContainer,
} from '../windows/host-requirements-support.ts';

/** The key the dev container format gives the GPU requirement. */
const GPU_KEY = 'gpu';

/** The figures of Docker Desktop's own engine, which is a VM's and not the host's. */
async function desktopFigures() {
  return figuresOf(await docker('info', '--format', '{{.NCPU}} {{.MemTotal}}'));
}

/** Whether Docker Desktop lists an NVIDIA runtime. */
async function nvidiaListed(): Promise<boolean> {
  return listsNvidia(await docker('info', '--format', '{{json .Runtimes}}'));
}

describe('Host requirements with Docker Desktop (card #5551, F-0206)', function () {
  this.timeout(900_000);

  it('F-0206 AC-39 (c5551-desktop-figures): with Docker Desktop’s default settings, a reopen first asks core’s trust dialog and then the dialog shows the `docker info` figures of the engine, not the host’s memory, Continue is primary and listed first, and Continue connects with no CPU or memory limit', async () => {
    const folder = devContainerFolder('c5551-desktop-figures', {
      name: 'c5551-desktop-figures',
      hostRequirements: {cpus: 64, memory: '512gb'},
    });
    const figures = await desktopFigures();
    const nvidia = await nvidiaListed();
    const hostRam = gigabytes(totalmem());
    let window: string | undefined;
    let bodyFailed = false;
    try {
      const name = await openFolderWindow(folder);
      window = name;
      const {reading, running, trusted} = await requirementsDialogOf(name);
      await answerDialog(name, 'Continue');
      await running.catch(() => undefined);
      const containerId = await waitForContainer(name, folder);
      const shownRam = /RAM (\S+?)(?:,|$)/.exec(reading.daemon)?.[1];
      deepStrictEqual(
        {
          trusted,
          reading,
          notTheHosts:
            hostRam === gigabytes(figures.memoryBytes) || shownRam !== hostRam,
          limits: await limitsOf(containerId),
        },
        {
          trusted: ['Trust Folder & Continue'],
          reading: {
            message: REQUIREMENTS_MESSAGE,
            daemon: daemonLine(figures, nvidia),
            configuration: 'CPUs 64, RAM 512gb',
            buttons: REQUIREMENTS_BUTTONS,
            primary: 'Continue',
          },
          notTheHosts: true,
          limits: '0 0 0',
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      const opened = window;
      await cleanedUp(bodyFailed, [
        async () => {
          if (opened !== undefined) {
            await closeWindow(opened);
          }
        },
        () => removeContainers(folder),
      ]);
    }
  });

  it('F-0206 AC-40 (c5551-desktop-gpu-runtime): with an NVIDIA runtime listed and unmet CPUs, the daemon line ends with ", GPU" under `detect` and under `none`, with no `gpu` key in the configuration', async () => {
    if (!(await nvidiaListed())) {
      throw new Error(
        `Docker Desktop lists no NVIDIA runtime: ${await docker('info', '--format', '{{json .Runtimes}}')}`,
      );
    }
    const figures = await desktopFigures();
    const lines: string[] = [];
    for (const availability of [undefined, 'none']) {
      await setUserSetting('dev.containers.gpuAvailability', availability);
      const folder = devContainerFolder(
        `c5551-gpu-runtime-${availability ?? 'detect'}`,
        {
          name: `c5551-gpu-runtime-${availability ?? 'detect'}`,
          hostRequirements: {cpus: 4096},
        },
      );
      let window: string | undefined;
      let bodyFailed = false;
      try {
        const name = await openFolderWindow(folder);
        window = name;
        const {reading, running} = await requirementsDialogOf(name);
        await answerDialog(name, 'Cancel');
        await running.catch(() => undefined);
        lines.push(reading.daemon, reading.configuration);
      } catch (caught) {
        bodyFailed = true;
        throw caught;
      } finally {
        const opened = window;
        await cleanedUp(bodyFailed, [
          () => setUserSetting('dev.containers.gpuAvailability', undefined),
          async () => {
            if (opened !== undefined) {
              await closeWindow(opened);
            }
          },
          () => removeContainers(folder),
        ]);
      }
    }
    deepStrictEqual(lines, [
      daemonLine(figures, true),
      'CPUs 4096',
      daemonLine(figures, true),
      'CPUs 4096',
    ]);
  });

  it('F-0206 AC-41 (c5551-desktop-gpu-request): with `"gpu": true` and unmet CPUs on a machine without a GPU, Continue under `detect` creates the container with a GPU device request and does not start it, and F-0410’s dialog shows; under `none` the window connects and the container has no device request', async () => {
    const detected = devContainerFolder('c5551-gpu-request-detect', {
      name: 'c5551-gpu-request-detect',
      hostRequirements: {cpus: 64, [GPU_KEY]: true},
    });
    const none = devContainerFolder('c5551-gpu-request-none', {
      name: 'c5551-gpu-request-none',
      hostRequirements: {cpus: 64, [GPU_KEY]: true},
    });
    const windows: string[] = [];
    let bodyFailed = false;
    try {
      const first = await openFolderWindow(detected);
      windows.push(first);
      const {running} = await requirementsDialogOf(first);
      await answerDialog(first, 'Continue');
      const error = await waitForDialog(first, 300_000);
      const [created = ''] = await devContainersOf(detected);
      const [status = '', requests = ''] = (
        await inspected(
          created,
          '{{json .State.Status}}\t{{json .HostConfig.DeviceRequests}}',
        )
      ).split('\t');
      await pressEscape(first);
      await running.catch(() => undefined);
      await waitFor(
        'the error dialog to close',
        async () => (await dialogOf(first)) === undefined,
        30_000,
      );
      // Its window is closed before the setting changes: a window that holds a dialog answers no read of the setting.
      await closeWindow(first);
      windows.splice(0);
      const devices = JSON.parse(requests) as Array<{
        Capabilities: string[][];
        Count: number;
      }> | null;
      const detect = {
        details: error.details,
        buttons: [...error.buttons],
        status: JSON.parse(status) as string,
        requests: devices?.map(request => [
          request.Capabilities,
          request.Count,
        ]),
      };
      await setUserSetting('dev.containers.gpuAvailability', 'none');
      const second = await openFolderWindow(none);
      windows.push(second);
      const again = await requirementsDialogOf(second);
      await answerDialog(second, 'Continue');
      await again.running.catch(() => undefined);
      const containerId = await waitForContainer(second, none);
      deepStrictEqual(
        {
          detect,
          none: {
            remoteName: (await windowState(second)).remoteName,
            requests: await inspected(
              containerId,
              '{{json .HostConfig.DeviceRequests}}',
            ),
          },
        },
        {
          detect: {
            details: 'An error occurred setting up the container.',
            buttons: recoveryButtons(),
            status: 'created',
            requests: [[[['gpu']], -1]],
          },
          none: {remoteName: 'dev-container', requests: 'null'},
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      await cleanedUp(bodyFailed, [
        () => setUserSetting('dev.containers.gpuAvailability', undefined),
        ...windows.map(window => () => closeWindow(window)),
        () => removeContainers(detected),
        () => removeContainers(none),
      ]);
    }
  });
});
