import {deepStrictEqual} from 'node:assert';
import {
  attachedWindow,
  closedWindowsBut,
  docker,
  listingOnly,
  removeGroup,
  started,
  writeNameFile,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  callCommand,
  openWindowNames,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  quickPickOf,
  toastFacts,
  waitForDialog,
} from '../windows/renderer.ts';

const NAME = 'c5718-attached';
const GROUP = 'c5718';

/** The text of the notice S009 and of the modal S240. */
const NOT_POSSIBLE = "'Reopen Locally' not possible in current context.";
const NO_OTHER =
  'No other Dev Container configurations found in folder. Did you mean to open another folder in a container?';

/** What the window shows and holds that a refused command must leave as it was. */
async function unchanged(
  window: string,
  containerId: string,
): Promise<unknown> {
  return {
    windows: openWindowNames(),
    remoteName: (await windowState(window)).remoteName,
    folders: (await windowState(window)).folders,
    running: await docker('inspect', '-f', '{{.State.Running}}', containerId),
    containers: (
      await docker('ps', '-aq', '--filter', `label=${GROUP}=${GROUP}`)
    ).split('\n'),
  };
}

/** The lines `docker` prints for `parameters`, sorted: the engine lists what it holds in no fixed order. */
async function listed(...parameters: string[]): Promise<string[]> {
  return (await docker(...parameters)).split('\n').sort();
}

/** Waits until `running` ends, or the window shows a dialog or a pick, whichever comes first. */
async function settledOrShown(
  window: string,
  running: Promise<unknown>,
): Promise<void> {
  let ended = false;
  void running.then(
    () => {
      ended = true;
    },
    () => {
      ended = true;
    },
  );
  await waitFor(
    'the command to end or show something',
    async () =>
      ended ||
      (await dialogOf(window)) !== undefined ||
      (await quickPickOf(window)) !== undefined,
    60_000,
  );
}

/** Dismisses a dialog or a pick the window shows. */
async function dismissed(window: string): Promise<void> {
  if (
    (await dialogOf(window)) !== undefined ||
    (await quickPickOf(window)) !== undefined
  ) {
    await pressEscape(window);
  }
}

describe('Commands that are out of context in a window attached to a running container (card #5718, F-0109 AC-38)', function () {
  this.timeout(900_000);

  let known: string[] = [];
  let window = '';
  let containerId = '';

  before(async () => {
    await waitFor(
      'the local window',
      () => Promise.resolve(windowNames().includes('local')),
      120_000,
    );
    known = openWindowNames();
    const windowsBefore = windowNames();
    await docker('rm', '-f', NAME).catch(() => undefined);
    containerId = await started(NAME, GROUP, undefined, [`${GROUP}=${GROUP}`]);
    await setUserSetting('dev.containers.dockerPath', listingOnly(NAME, GROUP));
    writeNameFile(NAME, {workspaceFolder: '/tmp'});
    window = await attachedWindow(NAME, windowsBefore);
  });

  after(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    await closedWindowsBut(known);
    await removeGroup(GROUP);
  });

  it('F-0109 AC-38 (c5718-reopen-locally): Reopen Locally says S009 as a notice with no button, and the window, its folder and the number of windows are as they were', async () => {
    const before = await unchanged(window, containerId);
    const result = await callCommand(window, 'remote-containers.reopenLocally');
    deepStrictEqual(
      [
        result.rejection,
        (await toastFacts(window)).map(({message, severity, buttons}) => ({
          message,
          severity,
          buttons,
        })),
        await dialogOf(window),
        await unchanged(window, containerId),
      ],
      [
        undefined,
        [{message: NOT_POSSIBLE, severity: 'info', buttons: []}],
        undefined,
        before,
      ],
    );
  });

  it('F-0109 AC-38 (c5718-switch-container): Switch Container shows the modal S240 with Cancel and Open Folder in Container..., and Cancel leaves the window as it was', async () => {
    const before = await unchanged(window, containerId);
    const running = callCommand(window, 'remote-containers.switchContainer');
    const modal = await waitForDialog(window, 60_000);
    await answerDialog(window, 'Cancel');
    await running;
    deepStrictEqual(
      [modal, await unchanged(window, containerId)],
      [
        {
          message: '',
          details: NO_OTHER,
          buttons: coreButtons(['Cancel', 'Open Folder in Container...']),
        },
        before,
      ],
    );
  });

  it('F-0109 AC-38 (c5718-rebuild-reopen): the rebuild and reopen commands leave the attached container, its image and its volumes as they were when what they show is dismissed', async () => {
    const before = await unchanged(window, containerId);
    const imagesBefore = await listed('images', '-q');
    const volumesBefore = await listed('volume', 'ls', '-q');
    for (const command of [
      'rebuildContainer',
      'rebuildContainerNoCache',
      'reopenInContainer',
      'rebuildAndReopenInContainer',
    ]) {
      const running = callCommand(window, `remote-containers.${command}`);
      running.catch(() => undefined);
      await settledOrShown(window, running);
      await dismissed(window);
      await running;
    }
    deepStrictEqual(
      [
        await unchanged(window, containerId),
        await listed('images', '-q'),
        await listed('volume', 'ls', '-q'),
      ],
      [before, imagesBefore, volumesBefore],
    );
  });
});
