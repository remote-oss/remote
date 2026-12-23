import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  openWindowNames,
  reopenInContainer,
  settingDefaultIn,
  settingIn,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerNotification,
  dialogHasMessageLine,
  dialogOf,
  notificationButtons,
  notificationCentre,
  notificationLinks,
  notifications,
  paletteRun,
  paletteRunRow,
  pressEscape,
  primaryButtonOf,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {sampling} from '../windows/sampling.ts';
import {coreButtons, skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {NOTICE_START, showsNotice} from './resolve-support.ts';
import {scriptProgram, shellPath} from '../windows/script-program.ts';

const STARTING = 'Starting Docker (show log)';
const READING = 'Reading Dev Container Configuration (show log)';
const ENGINE_ERROR = 'Docker returned an error.';

/** What `engineDialogOf` reads for F-0202's dialog: its texts and buttons, and a window that is the one it was, with no dialog left. */
const ENGINE_DIALOG = {
  message: ENGINE_ERROR,
  details: 'Make sure the Docker daemon is running.',
  buttons: coreButtons(['Cancel', 'Show Log']),
  primary: 'Show Log',
  sameRemote: true,
  sameTitle: true,
  sameWindows: true,
  dialogAfter: undefined,
};

/** The folder of the stand-in docker and the files that steer it. */
const STATE = path.join(variable('HARNESS_RUN_FOLDER'), 'availability');

/**
 * A `docker` for `dev.containers.dockerPath` whose version queries answer as the files of {@link STATE} say: after the
 * seconds `delay` holds, and with the daemon's error when `down` exists (every version query) or `down-resolve` exists
 * (the plain `docker version` of the resolve-time check alone). Each version query is counted in `calls`. Every other
 * call goes to the real docker.
 */
function standInDocker(): {
  program: string;
  steer(files: Readonly<Record<string, string | undefined>>): void;
  versionCalls(): number;
  remove(): void;
} {
  mkdirSync(STATE, {recursive: true});
  const error =
    'failed to connect to the docker API at unix:///var/run/remote-oss-none.sock';
  const program = scriptProgram(
    STATE,
    'docker',
    `state=${shellPath(STATE)}
if [ "$1" = version ]; then
  echo version >> "$state/calls"
  if [ -f "$state/delay" ]; then sleep "$(cat "$state/delay")"; fi
  if [ -f "$state/down" ] || { [ -f "$state/down-resolve" ] && [ $# -eq 1 ]; }; then
    echo '${error}' >&2
    exit 1
  fi
fi
exec docker "$@"`,
  );
  return {
    program,
    steer: files => {
      for (const file of ['calls', 'delay', 'down', 'down-resolve']) {
        const text = files[file];
        if (text === undefined) {
          rmSync(path.join(STATE, file), {force: true});
        } else {
          writeFileSync(path.join(STATE, file), text);
        }
      }
    },
    versionCalls: () => {
      try {
        return readFileSync(path.join(STATE, 'calls'), 'utf8')
          .split('\n')
          .filter(line => line !== '').length;
      } catch {
        return 0;
      }
    },
    remove: () => {
      rmSync(STATE, {recursive: true, force: true});
    },
  };
}

/** Runs the palette's row Dev Containers: Reopen in Container, which the fuzzy match lists after the rows that rebuild. */
function reopenFromPalette(name: string): Promise<void> {
  return paletteRunRow(
    name,
    'Dev Containers: Reopen in Container',
    'Dev Containers: Reopen in Container',
  );
}

/** Waits for the notification that starts with `message` to show in window `name`. */
async function toastShown(name: string, message: string): Promise<void> {
  await waitFor(
    `the toast ${message}`,
    async () => {
      try {
        return (await notifications(name)).includes(message);
      } catch {
        return false;
      }
    },
    60_000,
  );
}

describe('Docker availability rows (card containers-200, part B)', function () {
  this.timeout(600_000);

  let docker: ReturnType<typeof standInDocker>;

  beforeEach(async () => {
    docker = standInDocker();
    docker.steer({});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    await setUserSetting(
      'dev.containers.optimisticallyLaunchDocker',
      undefined,
    );
    docker.remove();
  });

  it('F-0202 AC-7 (c200-setting): the setting is contributed as a boolean that is true by default, and setting it to false changes nothing about a failing check', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c200-setting', {name: 'C200 Setting'});
    const name = await openFolderWindow(folder);
    const before = await settingDefaultIn(
      name,
      'dev.containers.optimisticallyLaunchDocker',
    );
    await setUserSetting('dev.containers.optimisticallyLaunchDocker', false);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name);
    const messageLine = await dialogHasMessageLine(name);
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        before,
        value: await settingIn(
          name,
          'dev.containers.optimisticallyLaunchDocker',
        ),
        dialog: dialog.message,
        messageLine,
        containers: await devContainersOf(folder),
      },
      {
        before: true,
        value: false,
        dialog: ENGINE_ERROR,
        messageLine: true,
        containers: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0202 AC-31, AC-34 (c200-slow-check): a first check that runs two seconds shows Starting Docker (show log) with a Cancel and a link to the log terminal, and the open goes on once the check passes', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '4'});
    const folder = devContainerFolder('c200-slow', {name: 'C200 Slow'});
    try {
      const name = await openFolderWindow(folder);
      const opening = reopenInContainer(name);
      await toastShown(name, STARTING);
      const facts = {
        buttons: await notificationButtons(name, STARTING),
        links: await notificationLinks(name, STARTING),
      };
      await opening;
      deepStrictEqual(
        {
          ...facts,
          remoteName: (await windowState(name)).remoteName,
          containers: (await devContainersOf(folder)).length,
        },
        {
          buttons: ['Cancel'],
          links: [
            {
              text: STARTING,
              href: 'command:remote-containers.revealLogTerminal',
            },
          ],
          remoteName: 'dev-container',
          containers: 1,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-32 (c200-cancel): Cancel on Starting Docker abandons the open although the check would have passed: no reload, no container, no other notification or dialog', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '10'});
    const folder = devContainerFolder('c200-cancel', {name: 'C200 Cancel'});
    const name = await openFolderWindow(folder);
    // The notice that the folder holds a configuration is the editor's own and stays until it is dismissed.
    await new Promise(resolve => setTimeout(resolve, 3000));
    await inWindow(name, 'notifications.clearAll');
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    await toastShown(name, STARTING);
    await answerNotification(name, STARTING, 'Cancel');
    await running.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 15_000));
    deepStrictEqual(
      {
        toasts: await notifications(name),
        centre: await notificationCentre(name),
        dialog: await dialogOf(name),
        remoteName: (await windowState(name)).remoteName,
        containers: await devContainersOf(folder),
      },
      {
        toasts: [],
        centre: [],
        dialog: undefined,
        remoteName: null,
        containers: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0202 AC-33 (c200-fast-fail): a check that fails within the two seconds shows its dialog and no Starting Docker or Reading notification', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '1', down: ''});
    const folder = devContainerFolder('c200-fast', {name: 'C200 Fast'});
    const name = await openFolderWindow(folder);
    const sampler = sampling(name);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name);
    const samples = await sampler.stop();
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: dialog.message,
        toasts: samples
          .flatMap(sample => sample.toasts.map(toast => toast.message))
          .filter(text => text === STARTING || text === READING),
      },
      {dialog: ENGINE_ERROR, toasts: []},
    );
    await closeWindow(name);
  });

  it('F-0202 AC-45 (c200-second-trigger): a second invocation during a running check runs its own check, so two failures show two dialogs', async function () {
    skipUntilEngineFakes(this);
    docker.steer({delay: '3', down: ''});
    const folder = devContainerFolder('c200-second', {name: 'C200 Second'});
    const name = await openFolderWindow(folder);
    const first = inWindow(name, 'remote-containers.reopenInContainer');
    const second = inWindow(name, 'remote-containers.reopenInContainer');
    first.catch(() => undefined);
    second.catch(() => undefined);
    const messages: string[] = [];
    for (let shown = 0; shown < 2; shown += 1) {
      const dialog = await waitForDialog(name, 90_000);
      messages.push(dialog.message);
      await answerDialog(name, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    await Promise.all([first, second]).catch(() => undefined);
    deepStrictEqual(
      {messages, containers: await devContainersOf(folder)},
      {messages: [ENGINE_ERROR, ENGINE_ERROR], containers: []},
    );
    await closeWindow(name);
  });

  it('F-0202 AC-39 (c200-retry): a rebuild whose resolve-time check fails has dropped its intent, so Retry reconnects to the same container', async () => {
    const folder = devContainerFolder('c200-retry', {name: 'C200 Retry'});
    try {
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      const created = await devContainersOf(folder);
      await closeWindow(first);
      docker.steer({'down-resolve': ''});
      const name = await openFolderWindow(folder);
      const rebuilding = inWindow(
        name,
        'remote-containers.rebuildAndReopenInContainer',
      );
      rebuilding.catch(() => undefined);
      const dialog = await waitForDialog(name, 300_000);
      docker.steer({});
      await answerDialog(name, 'Retry');
      await waitFor(
        `window ${name} to connect`,
        async () => (await windowState(name)).remoteName === 'dev-container',
        300_000,
      );
      deepStrictEqual(
        {
          retry: dialog.buttons.includes('Retry'),
          containers: await devContainersOf(folder),
        },
        {retry: true, containers: created},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  /** The dialog a trigger shows with the daemon down: its message, details and buttons, then what Cancel or Escape leaves. */
  async function engineDialogOf(
    name: string,
    trigger: () => Promise<unknown>,
    close: 'Cancel' | 'Escape',
  ) {
    const remoteBefore = (await windowState(name)).remoteName;
    const titleBefore = await windowTitle(name);
    const windowsBefore = openWindowNames().join();
    const running = trigger();
    running.catch(() => undefined);
    let dialog = await waitForDialog(name);
    if (dialog.buttons.includes('Got It')) {
      const warning = dialog.message;
      await answerDialog(name, 'Got It');
      await waitFor(
        'the attach warning to close',
        async () => (await dialogOf(name))?.message !== warning,
        30_000,
      );
      dialog = await waitForDialog(name);
    }
    const primary = await primaryButtonOf(name);
    if (close === 'Cancel') {
      await answerDialog(name, 'Cancel');
    } else {
      await pressEscape(name);
    }
    await running.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 3000));
    return {
      message: dialog.message,
      details: dialog.details,
      buttons: [...dialog.buttons],
      primary,
      sameRemote: (await windowState(name)).remoteName === remoteBefore,
      sameTitle: (await windowTitle(name)) === titleBefore,
      sameWindows: openWindowNames().join() === windowsBefore,
      dialogAfter: await dialogOf(name),
    };
  }

  it('F-0202 AC-1, AC-5 (c5524-notice-reopen): Reopen in Container on the folder notification with the daemon unreachable shows the dialog of Docker’s error with Cancel and Show Log, and Cancel closes it and leaves the window local and unchanged', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-notice', {name: 'C5524 Notice'});
    const name = await openFolderWindow(folder);
    try {
      await showsNotice(name, 30_000);
      deepStrictEqual(
        await engineDialogOf(
          name,
          () => answerNotification(name, NOTICE_START, 'Reopen in Container'),
          'Cancel',
        ),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-2, AC-15 (c5524-palette-escape): Dev Containers: Reopen in Container from the Command Palette with the daemon unreachable shows the same dialog, and Escape leaves what Cancel does', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-palette', {name: 'C5524 Palette'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        await engineDialogOf(name, () => reopenFromPalette(name), 'Escape'),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-3 (c5524-attach): Dev Containers: Attach to Running Container... with the daemon unreachable, once its warning is accepted, shows the same dialog', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-attach', {name: 'C5524 Attach'});
    const name = await openFolderWindow(folder);
    try {
      deepStrictEqual(
        await engineDialogOf(
          name,
          () =>
            paletteRun(name, 'Dev Containers: Attach to Running Container...'),
          'Cancel',
        ),
        ENGINE_DIALOG,
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-6 (c5524-again): after the dialog was dismissed, the same trigger shows it again and the check ran again, as the stand-in’s count of version queries grew', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-again', {name: 'C5524 Again'});
    const name = await openFolderWindow(folder);
    try {
      async function trigger(): Promise<void> {
        await reopenFromPalette(name);
      }
      const first = await engineDialogOf(name, trigger, 'Cancel');
      const callsFirst = docker.versionCalls();
      const second = await engineDialogOf(name, trigger, 'Cancel');
      deepStrictEqual(
        {
          first,
          second,
          checkedFirst: callsFirst > 0,
          checkedAgain: docker.versionCalls() > callsFirst,
        },
        {
          first: ENGINE_DIALOG,
          second: ENGINE_DIALOG,
          checkedFirst: true,
          checkedAgain: true,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });

  it('F-0202 AC-6 (c5524-attach-again): after the dialog was dismissed, Attach to Running Container... shows it again and its check ran again, as the stand-in’s count of version queries grew', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5524-attach-again', {
      name: 'C5524 Attach Again',
    });
    const name = await openFolderWindow(folder);
    try {
      async function trigger(): Promise<void> {
        await paletteRun(
          name,
          'Dev Containers: Attach to Running Container...',
        );
      }
      const first = await engineDialogOf(name, trigger, 'Cancel');
      const callsFirst = docker.versionCalls();
      const second = await engineDialogOf(name, trigger, 'Cancel');
      deepStrictEqual(
        {
          first,
          second,
          checkedFirst: callsFirst > 0,
          checkedAgain: docker.versionCalls() > callsFirst,
        },
        {
          first: ENGINE_DIALOG,
          second: ENGINE_DIALOG,
          checkedFirst: true,
          checkedAgain: true,
        },
      );
    } finally {
      docker.steer({});
      await closeWindow(name);
    }
  });
});
