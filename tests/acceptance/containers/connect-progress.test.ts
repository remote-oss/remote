import {deepStrictEqual} from 'node:assert';
import {hostProcessIdsHolding} from '../windows/host-processes.ts';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reloadWindow,
  reopenInContainer,
  reopenStarted,
  startInWindow,
  variable,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  editorTabs,
  focusToasts,
  notificationCentre,
  notificationProgress,
  pressDelete,
  statusBarText,
  pageText,
  toastDetails,
  dialogOf,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {
  connectingOf,
  sampled,
  sampling,
  slowBuildFolder,
} from '../windows/sampling.ts';
import {
  isPreReloadNotice,
  preReloadNoticeFor,
  largestGapOf,
  preReloadNoticeSampled,
  readMillisecondsOf,
} from '../windows/platform-forms.ts';

const CONNECTING = 'Connecting to Dev Container (show log)';

/** How long a progress toast that has been closed may stay on screen. */
const TOAST_LEAVES_MILLISECONDS = 1000;
const LOG_LINK = 'command:remote-containers.revealLogTerminal';

/** The strings F-0408 says never reach the user (BR-4, AC-12). */
const NEVER_SHOWN = [
  'Building image',
  'Configuring...',
  'Dev Containers waiting for connection request',
  'Setting up Dev Containers',
  'Creating Dev Container',
  'Starting container',
];

/** What window `name` showed on its surfaces and the log held while `connect` went on, and the log terminal's text after it. */
async function flowOf(name: string, connect: () => Promise<void>) {
  const logMark = containersLog().length;
  const sampler = sampled(async () => [
    await statusBarText(name, 'status.host'),
    await statusBarText(name, 'status.progress'),
    await windowTitle(name),
    ...(await toastDetails(name)).map(toast => toast.message),
    ...(await editorTabs(name)).map(editor => editor.label),
  ]);
  await connect();
  const surfaces = (await sampler.stop()).flat();
  await startInWindow(name, 'remote-containers.revealLogTerminal');
  await new Promise(resolve => setTimeout(resolve, 2000));
  // The log opens in the Output panel in this release (the log terminal is F-0104's, deferred), so the panel's text is
  // what the page shows of it; the integrated terminal's viewport holds none of it. The editor draws a space of a line
  // as a no-break space, which is read as the space it stands for.
  const panel = (await pageText(name)).replaceAll('\u00a0', ' ');
  const lines = containersLogSince(logMark);
  return {
    onSurfaces: surfaces.filter(text =>
      NEVER_SHOWN.some(shown => text.includes(shown)),
    ),
    inPanel: NEVER_SHOWN.filter(
      shown => shown !== 'Starting container' && panel.includes(shown),
    ),
    inLog: NEVER_SHOWN.filter(
      shown =>
        shown !== 'Starting container' &&
        lines.some(line => line.includes(shown)),
    ),
    stepInLog: lines.includes('Starting container'),
    // The panel shows the log: a line of it is on the page, so the absence of the strings above is read, not assumed.
    panelShowsLog: lines.some(line => line.length >= 8 && panel.includes(line)),
  };
}

/** Whether the process `processId` still runs. */
function isAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits, for up to `milliseconds`, until `read` gives something. */
async function eventually<Value>(
  what: string,
  read: () => Promise<Value | undefined>,
  milliseconds = 120_000,
): Promise<Value> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    try {
      const value = await read();
      if (value !== undefined) {
        return value;
      }
    } catch {
      // The window is reloading.
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

describe('F-0408 the connect progress (card containers-53)', function () {
  this.timeout(900_000);

  it('F-0408 AC-1, AC-2, AC-3, AC-5, AC-10, AC-11, AC-12 (p1): a first open with a slow build shows one S087 link toast with no buttons, a suffix only with a determinate bar, nothing for the build, a gap with no toast, and ends clean', async () => {
    const folder = slowBuildFolder('c53-first', 'Progress One');
    const name = await openFolderWindow(folder);
    try {
      const logMark = containersLog().length;
      const sampler = sampling(name);
      await reopenInContainer(name);
      const samples = await sampler.stop();
      const readMilliseconds = readMillisecondsOf(containersLogSince(logMark));
      const largestGap = largestGapOf(samples.map(sample => sample.takenAt));
      const connecting = connectingOf(samples);
      const first = connecting[0];
      const lastToastAt = Math.max(
        ...samples
          .filter(sample =>
            sample.toasts.some(toast => toast.message.startsWith('Connecting')),
          )
          .map(sample => sample.takenAt),
      );
      const connectingFirstAt = samples.find(sample =>
        sample.toasts.some(toast => toast.message.startsWith('Connecting')),
      )?.takenAt;
      const quiet = samples.filter(
        sample =>
          sample.takenAt > lastToastAt &&
          sample.indicator === 'Opening Remote...' &&
          sample.toasts.length === 0,
      );
      const staged = connecting.filter(toast => toast.message.includes(': '));
      const thisFeature = samples.flatMap(sample =>
        sample.toasts.filter(
          toast => !toast.message.startsWith('Folder contains'),
        ),
      );
      console.log(
        `F-0415 S283: the configuration read took ${String(readMilliseconds)} ms, the sampler took ${String(samples.length)} readings with a largest gap of ${String(largestGap)} ms between them, and the notice was ${thisFeature.some(isPreReloadNotice) ? 'seen' : 'not seen'}`,
      );
      const everything = samples.flatMap(sample => [
        sample.indicator,
        sample.progress,
        ...sample.toasts.map(toast => toast.message),
      ]);
      const configuring = samples.filter(sample =>
        sample.progress.includes('Configuring Dev Container'),
      );
      const firstConfiguring = configuring[0];
      // The span S085 was sampled, 0 when never sampled.
      const configuringSpan =
        firstConfiguring === undefined
          ? 0
          : (configuring[configuring.length - 1]?.takenAt ?? 0) -
            firstConfiguring.takenAt;
      const centre = await notificationCentre(name);
      deepStrictEqual(
        {
          first: first && {
            links: first.links,
            buttons: first.buttons,
            toolbar: first.toolbar,
            progress: first.progress,
            severity: first.severity,
          },
          texts: [...new Set(connecting.map(toast => toast.message))].filter(
            text =>
              ![
                CONNECTING,
                `${CONNECTING}: Installing server`,
                `${CONNECTING}: Starting server`,
              ].includes(text),
          ),
          doubled: samples.some(
            sample =>
              sample.toasts.filter(toast =>
                toast.message.startsWith('Connecting'),
              ).length > 1,
          ),
          stagedBars: [...new Set(staged.map(toast => toast.progress))],
          plainDuringBuild:
            connecting.filter(toast => toast.message === CONNECTING).length >=
            10,
          readLogged: readMilliseconds !== undefined,
          noticeSeenWhenSampled:
            readMilliseconds === undefined ||
            !preReloadNoticeSampled(readMilliseconds, largestGap) ||
            thisFeature.some(isPreReloadNotice),
          otherToasts: thisFeature.filter(
            toast =>
              !toast.message.startsWith('Connecting') &&
              !(
                readMilliseconds !== undefined &&
                preReloadNoticeFor(readMilliseconds) !== 'forbidden' &&
                isPreReloadNotice(toast)
              ),
          ),
          neverShown: everything.filter(text =>
            NEVER_SHOWN.some(shown => text.includes(shown)),
          ),
          configuringToast: thisFeature.some(toast =>
            toast.message.includes('Configuring Dev Container'),
          ),
          // S085 is status-bar progress only, never a notification (the toast half is configuringToast).
          configuringProgressOnlyAfterToast: configuring.every(
            sample =>
              !sample.toasts.some(toast =>
                toast.message.startsWith('Connecting'),
              ),
          ),
          // S085 shows for no more than about 2 s; the samples are every 100 ms, so the measured span allows the bound plus the sampling margin.
          configuringProgressBrief: configuringSpan <= 3000,
          quietGap: quiet.length >= 1,
          // S087 stays until it is removed: no sample between its first and its last lacks it.
          connectingUnbroken: samples
            .filter(
              sample =>
                sample.takenAt >= (connectingFirstAt ?? Infinity) &&
                sample.takenAt <= lastToastAt,
            )
            .every(sample =>
              sample.toasts.some(toast =>
                toast.message.startsWith('Connecting'),
              ),
            ),
          indicator: await statusBarText(name, 'status.host'),
          title: await windowTitle(name),
          containers: (await devContainersOf(folder)).length,
          centreOfThisFeature: centre.filter(text =>
            /^(Connecting|Reading|Configuring) /.test(text),
          ),
        },
        {
          first: {
            links: [{text: CONNECTING, href: LOG_LINK}],
            buttons: [],
            toolbar: ['More Actions...', 'Expand Notification'],
            progress: 'infinite',
            severity: 'info',
          },
          texts: [],
          doubled: false,
          stagedBars: ['discrete'],
          plainDuringBuild: true,
          readLogged: true,
          noticeSeenWhenSampled: true,
          otherToasts: [],
          neverShown: [],
          configuringToast: false,
          configuringProgressOnlyAfterToast: true,
          configuringProgressBrief: true,
          quietGap: true,
          connectingUnbroken: true,
          indicator: 'Dev Container: Progress One',
          title: '[c53-first [Dev Container: Progress One]]',
          containers: 1,
          centreOfThisFeature: [],
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-12 (p12): in a first open, a rebuild and the reopening of a stopped container, none of the strings that never show is in a notification, the indicator, the title, an editor tab, the log terminal or the log, and Starting container is a step of the log alone', async () => {
    const folder = slowBuildFolder('c58-surfaces', 'Surfaces');
    try {
      const first = await openFolderWindow(folder);
      const opened = await flowOf(first, () => reopenInContainer(first));
      const rebuilt = await flowOf(first, () =>
        reopenInContainer(first, 300_000, 'remote-containers.rebuildContainer'),
      );
      const [containerId = ''] = await devContainersOf(folder);
      await closeWindow(first);
      await promisify(execFile)('docker', ['stop', containerId]);
      const second = await openFolderWindow(folder);
      const restarted = await flowOf(second, () => reopenInContainer(second));
      await closeWindow(second);
      const clean = {
        onSurfaces: [],
        inPanel: [],
        inLog: [],
        stepInLog: true,
        panelShowsLog: true,
      };
      deepStrictEqual(
        {opened, rebuilt, restarted},
        {
          opened: clean,
          rebuilt: clean,
          restarted: clean,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-18 (p18): Delete on the focused S087 leaves it in place, in the toasts and in the centre, and its toolbar never offers Clear Notification (Del)', async () => {
    const folder = slowBuildFolder('c53-del', 'Progress Delete', 'sleep 12');
    const name = await openFolderWindow(folder);
    try {
      const connecting = reopenInContainer(name);
      await eventually('the S087 toast', async () =>
        (await notificationProgress(name, CONNECTING)) === undefined
          ? undefined
          : true,
      );
      const focused = await focusToasts(name);
      await pressDelete(name);
      await new Promise(resolve => setTimeout(resolve, 1000));
      const toasts = (await toastDetails(name)).filter(toast =>
        toast.message.startsWith('Connecting'),
      );
      const centre = await notificationCentre(name);
      await connecting;
      deepStrictEqual(
        {
          focused,
          toasts: toasts.length,
          clear: toasts
            .flatMap(toast => toast.toolbar)
            .filter(label => label.startsWith('Clear')),
          centre,
        },
        {focused: true, toasts: 1, clear: [], centre: [CONNECTING]},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-19 (p19): a build that fails shows the dialog with S087 already gone, and nothing of the connect is left in the centre', async () => {
    const folder = slowBuildFolder('c53-fail', 'Progress Fail', 'exit 7');
    const name = await openFolderWindow(folder);
    try {
      const sampler = sampling(name);
      await startInWindow(name, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(name, 300_000);
      const samples = await sampler.stop();
      // The progress closes before the dialog is asked for, and the editor takes the toast away a moment later: a connect
      // that fails soon after the half second leaves it up for some tens of milliseconds.
      let atDialog = await toastDetails(name);
      for (
        let waited = 0;
        waited < TOAST_LEAVES_MILLISECONDS &&
        atDialog.some(toast => toast.message.startsWith('Connecting'));
        waited += 50
      ) {
        await new Promise(resolve => setTimeout(resolve, 50));
        atDialog = await toastDetails(name);
      }
      const centre = await notificationCentre(name);
      await answerDialog(name, 'Cancel').catch(() => undefined);
      deepStrictEqual(
        {
          shownBefore: connectingOf(samples).length > 0,
          dialog: dialog.details,
          connectingAtDialog: atDialog.filter(toast =>
            toast.message.startsWith('Connecting'),
          ),
          centre: centre.filter(text => text.startsWith('Connecting')),
        },
        {
          shownBefore: true,
          dialog: 'An error occurred setting up the container.',
          connectingAtDialog: [],
          centre: [],
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-20 (p20): reloading the window during the build starts the whole sequence again, with S087, ending in one container and no dialog', async () => {
    const folder = slowBuildFolder('c53-reload', 'Progress Reload', 'sleep 15');
    const name = await openFolderWindow(folder);
    try {
      const started = reopenStarted(name);
      await started;
      await eventually('the first S087', async () =>
        (await notificationProgress(name, CONNECTING)) === undefined
          ? undefined
          : true,
      );
      const building = await eventually('the build to start', async () => {
        const found = await hostProcessIdsHolding('vsc-c53-reload');
        return found.length > 0 ? found : undefined;
      });
      await reloadWindow(name);
      const again = await eventually('S087 again', async () =>
        (await notificationProgress(name, CONNECTING)) === undefined
          ? undefined
          : true,
      );
      const rebuilding = await eventually(
        'the build to start again',
        async () => {
          const found = (await hostProcessIdsHolding('vsc-c53-reload')).filter(
            processId => !building.includes(processId),
          );
          return found.length > 0 ? found : undefined;
        },
      );
      await eventually(
        'the first build to stop',
        () =>
          Promise.resolve(
            building.every(processId => !isAlive(processId)) ? true : undefined,
          ),
        20_000,
      );
      const stopped = building.filter(processId => isAlive(processId));
      await connectedToContainer(name, 400_000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        {
          started: building.length > 0,
          stopped,
          restarted: rebuilding.length > 0,
          again,
          containers: (await devContainersOf(folder)).length,
          indicator: await statusBarText(name, 'status.host'),
          dialog: await dialogOf(name),
        },
        {
          started: true,
          stopped: [],
          restarted: true,
          again: true,
          containers: 1,
          indicator: 'Dev Container: Progress Reload',
          dialog: undefined,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-23 (p23): with a docker that does not exist none of the feature’s strings show before the pre-flight dialog', async () => {
    const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker');
    const folder = devContainerFolder('c53-pre', {name: 'Progress Pre'});
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const name = await openFolderWindow(folder);
      const sampler = sampling(name);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      const dialog = await waitForDialog(name);
      const samples = await sampler.stop();
      await answerDialog(name, 'Cancel');
      await running;
      deepStrictEqual(
        {
          sampled: samples.length > 0,
          dialog: dialog.message,
          strings: samples
            .flatMap(sample => [
              sample.progress,
              ...sample.toasts.map(toast => toast.message),
            ])
            .filter(text =>
              /Connecting|Reading Dev Container|Configuring Dev Container/.test(
                text,
              ),
            ),
        },
        {
          sampled: true,
          dialog: 'Docker version 17.12.0 or later required.',
          strings: [],
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await removeContainers(folder);
    }
  });
});
