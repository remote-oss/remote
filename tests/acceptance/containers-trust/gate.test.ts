import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  isTrusted,
  reloadWindow,
  recentlyOpenedIn,
  reopenInContainer,
  inWindow,
  isOpen,
  trustSettled,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerDialogAt,
  answerFolderDialog,
  dialogOf,
  clickButton,
  dialogIconOf,
  dialogLinks,
  dialogText,
  dialogTextAt,
  hasStatusItem,
  notificationProgress,
  toastsOfPages,
  notifications,
  pageText,
  pressEscape,
  statusBarText,
  quickPickOf,
  waitForDialog,
  waitForDialogOfName,
  welcomeText,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {coreButtons, folderUriOf} from '../windows/platform-forms.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {
  stateOf as containerStateOf,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {answerNativeFolderDialog} from './native-folder-dialog.ts';
import {folderProgram, recordedCalls} from '../windows/folder-wrapper.ts';
import {closeLeftoverWindows} from '../windows/maintenance.ts';
import {registryRequests} from '../windows/registry-log.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';

const execFileAsync = promisify(execFile);

/** The question core asks of a folder, F-0106 5.0 step 2. */
/** The button of the Workspace Trust editor that trusts the folder. */
const TRUST_BUTTON = 'Trust';

const TRUST_QUESTION = 'Do you trust the authors of the files in this folder?';

/** The host requirements dialog's text, STR:S244. */
const S244 =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** The start of the discovery notification, which F-0301 5.0 step 2 shows in Restricted Mode as well. */
const DISCOVERY = 'Folder contains a Dev Container configuration file.';

/** The body the extension gives core's dialog, STR:S265. */
const S265 =
  'Opening a folder in a Dev Container may execute arbitrary code both inside and outside the container.';

/** VS Code core's line under the extension's message in its trust dialog, with the "our docs" link. */
const TRUST_RECOMMENDATION =
  "If you don't trust the authors of these files, we do not recommend continuing as the files may be malicious. See our docs to learn more.";

/** The text of the connect progress toast. */
const CONNECTING = 'Connecting to Dev Container (show log)';

/** The modal that says the local folder is not trusted, and its detail, STR:S360 and STR:S377. */
const S360 = 'The local folder is currently not trusted.';
const S377 =
  'Trust is required to build a dev container from it. The folder will now reopen locally.';

/** A path in the run's folder. */
function inRun(name: string): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), name);
}

/**
 * An `initializeCommand` that creates the empty file `file` on the host, in the host's own shell. On Windows the CLI
 * starts `cmd.exe /c <command>` with the command as one argument, whose inner quotes cmd cannot read, so the path,
 * which holds no space, goes unquoted.
 */
function touchCommand(file: string): string {
  return process.platform === 'win32' ? `type nul > ${file}` : `touch ${file}`;
}

/**
 * Whether the run's host can start the shell script that records Docker's calls as `dev.containers.dockerPath`: Windows
 * starts no script without a shell, so the recorded calls are proved on Linux and macOS (reading-2828-dockerpath-windows).
 */
const RECORDS_CALLS = process.platform !== 'win32';

/** What a row compares in place of the recorded calls on Windows: they are proved on the other platforms. */
const NOT_RECORDED = 'recorded on Linux and macOS only';

/** Writes the program that records each Docker call it gets in the run's folder, and gives its path; none on Windows. */
function dockerRecorder(): string | undefined {
  if (!RECORDS_CALLS) {
    return undefined;
  }
  const recorder = inRun('docker-recorder');
  writeFileSync(
    recorder,
    `#!/bin/sh\nprintf '%s\\n' "$*" >>"${inRun('gate-trust-docker-calls')}"\nexec docker "$@"\n`,
  );
  chmodSync(recorder, 0o755);
  return recorder;
}

/**
 * The Docker calls the open commands make, from the recorder's file: the engine check's `version` and the CLI's work on
 * the folder. The Dev Containers view lists the engine's containers on its own, so its calls are not counted. On Windows,
 * the Dev Containers log's `Reading configuration` lines since the log held `mark` lines: a command writes it once it has
 * passed trust and goes on to check the engine and read the configuration.
 */
function commandDockerCalls(mark: number): string[] {
  if (!RECORDS_CALLS) {
    return containersLogSince(mark).filter(
      line => line === 'Reading configuration',
    );
  }
  const file = inRun('gate-trust-docker-calls');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(
          line =>
            line.startsWith('version') ||
            line.includes('devcontainer.local_folder'),
        )
    : [];
}

/** What has run on the host for `folder`, as a row reads it: the Docker calls, the initialize hook and the containers. */
async function ranOnHost(
  folder: string,
  mark: number,
): Promise<{
  dockerCalls: boolean;
  initialized: boolean;
  containers: string[];
}> {
  return {
    dockerCalls: commandDockerCalls(mark).length > 0,
    initialized: existsSync(inRun('gate-trust-initialized')),
    containers: await devContainersOf(folder),
  };
}

const NOTHING_RAN = {dockerCalls: false, initialized: false, containers: []};

/** How long the dialog the row answered may stay the one on the page before the row fails; the wait is bounded. */
const ANSWERED_DIALOG_MILLISECONDS = 60_000;

/**
 * The next dialog of window `name` after the one saying `answered` was answered: the answered dialog stays on the page for
 * a moment while it closes, so a dialog with the same message is not the next one. The wait is bounded, and it fails
 * naming which it was: the same question shown again after the page held none (core asked a second time, a behaviour of
 * the product), no dialog at all (the next question never came), or the answered dialog never closed (a stale dialog).
 */
async function afterAnswered<Found>(
  name: string,
  answered: string,
  look: (milliseconds: number) => Promise<Found>,
  messageOf: (found: Found) => string,
): Promise<Found> {
  let gone = false;
  const deadline = Date.now() + ANSWERED_DIALOG_MILLISECONDS;
  while (Date.now() < deadline) {
    const shown = await look(300).then(
      found => ({found}),
      () => undefined,
    );
    if (shown === undefined) {
      gone = true;
    } else if (messageOf(shown.found) !== answered) {
      return shown.found;
    } else if (gone) {
      throw new Error(
        `window ${name}: same question again: ${JSON.stringify(answered)} was on the page again after the page held no dialog, once it had been answered Cancel`,
      );
    }
  }
  throw new Error(
    gone
      ? `window ${name}: no next dialog: the page held no dialog for ${String(ANSWERED_DIALOG_MILLISECONDS / 1000)} s after ${JSON.stringify(answered)} was answered Cancel`
      : `window ${name}: stale dialog never closed: ${JSON.stringify(answered)} was still the dialog on the page ${String(ANSWERED_DIALOG_MILLISECONDS / 1000)} s after it was answered Cancel`,
  );
}

/** The next dialog of window `name` after the one saying `answered` was answered, in the window's own page. */
function dialogAfter(name: string, answered: string) {
  return afterAnswered(
    name,
    answered,
    milliseconds => waitForDialog(name, milliseconds),
    shown => shown.message,
  );
}

/** The next dialog of the window `name`, wherever its page is, after the one saying `answered` was answered. */
function dialogOfNameAfter(name: string, answered: string) {
  return afterAnswered(
    name,
    answered,
    milliseconds => waitForDialogOfName(name, milliseconds),
    shown => shown.dialog.message,
  );
}

describe('Dev Containers trust gate rows (card containers-12)', function () {
  this.timeout(600_000);

  // A row that fails before its own close, and the windows that a row opens to open an entry from and never closes, would
  // stay in the editor's list for the rest of the launch (#2936).
  afterEach(async () => {
    await closeLeftoverWindows();
  });

  it('F-0207 AC-16, F-0106 AC-3, AC-4, AC-7, F-0401 AC-21, F-0201 AC-55 (gate-row-11): Reopen in Container in an untrusted folder asks core’s dialog, with its shield icon, S265 first and then core’s recommendation line once with the “our docs” link, before anything runs (BR-2); Cancel leaves everything as it was, twice (6.4); Trust Folder & Continue goes on to the container', async () => {
    await setUserSetting('dev.containers.dockerPath', dockerRecorder());
    try {
      const folder = devContainerFolder('gate-trust', {
        name: 'Gate Trust',
        initializeCommand: touchCommand(inRun('gate-trust-initialized')),
      });
      const logMark = containersLog().length;
      const name = await openFolderWindow(folder);
      const untrustedAtOpen = (await isTrusted(name)) === false;
      const activated = activations(name);
      const declined = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        const shown = await waitForDialog(name);
        const text = await dialogText(name);
        const icon = await dialogIconOf(name);
        const links = await dialogLinks(name);
        const whileOpen = {
          host: await ranOnHost(folder, logMark),
          title: withoutAdministratorMark(await windowTitle(name)),
        };
        const before = await notifications(name);
        await answerDialog(name, 'Cancel');
        await running;
        await new Promise(resolve => setTimeout(resolve, 2000));
        // The discovery notification shows before the attempt, in Restricted Mode too: it isn't the attempt's.
        const after = (await notifications(name)).filter(
          text => !text.startsWith(DISCOVERY),
        );
        declined.push({
          shown: [
            shown.message,
            text?.includes(S265),
            shown.buttons,
            icon?.split(' ').includes('codicon-shield'),
            (text ?? '').split(TRUST_RECOMMENDATION).length - 1,
            links,
            text?.includes(S265) === true &&
              text.indexOf(S265) < text.indexOf(TRUST_RECOMMENDATION),
          ],
          whileOpen,
          after: {
            dialog: await dialogOf(name),
            trusted: await isTrusted(name),
            remoteName: (await windowState(name)).remoteName,
            activated: activations(name),
            host: await ranOnHost(folder, logMark),
            noNewNotification: after.every(text => before.includes(text)),
          },
        });
      }
      console.log(
        `containers-12 row 11: the dialog's buttons in DOM order: ${JSON.stringify(declined[0]?.shown[2])}`,
      );
      const reopened = reopenInContainer(name);
      await waitForDialog(name);
      const whileAcceptOpen = await ranOnHost(folder, logMark);
      await answerDialog(name, 'Trust Folder & Continue');
      await reopened;
      const accepted = {
        remoteName: (await windowState(name)).remoteName,
        initialized: existsSync(inRun('gate-trust-initialized')),
        dockerCalls: commandDockerCalls(logMark).length > 0,
        containerCount: (await devContainersOf(folder)).length,
      };
      const expectedDeclined = {
        shown: [
          TRUST_QUESTION,
          true,
          coreButtons(['Manage', 'Cancel', 'Trust Folder & Continue']),
          true,
          1,
          ['our docs'],
          true,
        ],
        whileOpen: {host: NOTHING_RAN, title: `[${name}]`},
        after: {
          dialog: undefined,
          trusted: false,
          remoteName: null,
          activated,
          host: NOTHING_RAN,
          noNewNotification: true,
        },
      };
      deepStrictEqual(
        {untrustedAtOpen, declined, whileAcceptOpen, accepted},
        {
          untrustedAtOpen: true,
          declined: [expectedDeclined, expectedDeclined],
          whileAcceptOpen: NOTHING_RAN,
          accepted: {
            remoteName: 'dev-container',
            initialized: true,
            dockerCalls: true,
            containerCount: 1,
          },
        },
      );
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0207 AC-16, F-0106 AC-27 (gate-row-11b): trust comes before the engine check (BR-8); Trust Folder & Continue trusts the folder in place without a window reload and the flow goes on: a bogus dockerPath shows the pre-flight dialog, and the trust stays', async () => {
    const bogus = inRun('no-such-docker');
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const folder = devContainerFolder('gate-trust-noengine');
      const name = await openFolderWindow(folder);
      const untrustedAtOpen = (await isTrusted(name)) === false;
      const activated = activations(name);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      const first = await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      await waitFor(
        'the pre-flight dialog in place of the trust dialog',
        async () => {
          const shown = await dialogOf(name);
          return shown !== undefined && shown.message !== TRUST_QUESTION;
        },
        60_000,
      );
      const second = await waitForDialog(name);
      await answerDialog(name, 'Cancel');
      await running;
      deepStrictEqual(
        {
          untrustedAtOpen,
          first: first.message,
          second: second.message,
          trusted: await trustSettled(name, true),
          remoteName: (await windowState(name)).remoteName,
          activated: activations(name),
          containers: await devContainersOf(folder),
        },
        {
          untrustedAtOpen: true,
          first: TRUST_QUESTION,
          second: missingDockerReading(bogus).message,
          trusted: true,
          remoteName: null,
          activated,
          containers: [],
        },
      );
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  /** Reopens `folder` in a container from an untrusted window and trusts it in core's dialog; the window is connected. */
  async function trustedContainerWindow(folder: string): Promise<string> {
    const name = await openFolderWindow(folder);
    const reopened = reopenInContainer(name);
    await waitForDialog(name);
    await answerDialog(name, 'Trust Folder & Continue');
    await reopened;
    return name;
  }

  it('F-0106 AC-2 (c69-reload): (BR-13) a connected window of a folder trusted at the first Reopen is reloaded and connects again with no second trust question', async () => {
    const folder = devContainerFolder('gate-trust-reload', {
      name: 'Trust Reload',
    });
    const name = await trustedContainerWindow(folder);
    try {
      await reloadWindow(name);
      const dialog = await Promise.race([
        waitForDialog(name, 90_000).then(
          shown => shown.message,
          () => undefined,
        ),
        connectedToContainer(name, 90_000).then(() => undefined),
      ]);
      await connectedToContainer(name, 300_000).catch(() => undefined);
      deepStrictEqual(
        {
          dialog,
          remoteName: (await windowState(name)).remoteName,
          trusted: await trustSettled(name, true),
        },
        {dialog: undefined, remoteName: 'dev-container', trusted: true},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0106 AC-2 (c69-reload-missing): (BR-13) a connected window of a trusted folder whose configuration file is gone is reloaded: F-0410’s dialog shows at once, with no trust question', async () => {
    const folder = devContainerFolder('gate-trust-missing', {
      name: 'Trust Missing',
    });
    const name = await trustedContainerWindow(folder);
    try {
      rmSync(path.join(folder, '.devcontainer'), {recursive: true});
      await reloadWindow(name);
      const shown = await waitForDialog(name, 90_000);
      deepStrictEqual(
        [shown.message, shown.details],
        ['', 'An error occurred setting up the container.'],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('containers-22 (t1) F-0106 6.11: after a trusted Reopen, the connected window is trusted by the local folder’s entry and shows no Restricted Mode item', async () => {
    const folder = devContainerFolder('gate-trust-held', {name: 'Trust Held'});
    const name = await trustedContainerWindow(folder);
    deepStrictEqual(
      {
        remoteName: (await windowState(name)).remoteName,
        trusted: await trustSettled(name, true),
        restrictedItem: await hasStatusItem(name, 'status.workspaceTrust'),
      },
      {remoteName: 'dev-container', trusted: true, restrictedItem: false},
    );
    await closeWindow(name);
  });

  it('F-0106 AC-39, AC-41, AC-42 (t2): trust is not forced in the connected window; Don’t Trust makes the next resolve ask, and declining shows S360 with S377, then reopens the folder locally and restricted, with the container kept', async () => {
    const folder = devContainerFolder('gate-trust-manage', {
      name: 'Trust Manage',
    });
    const name = await trustedContainerWindow(folder);
    const [containerId = ''] = await devContainersOf(folder);
    await inWindow(name, 'workbench.trust.manage');
    await waitFor(
      'the trust editor of the connected window',
      async () => (await pageText(name)).includes('You trust this folder'),
      30_000,
    );
    await clickButton(name, "Don't Trust");
    const reloaded = reloadWindow(name);
    const asked = await waitForDialog(name);
    const askedText = await dialogText(name);
    await answerDialog(name, 'Cancel');
    const declined = await dialogAfter(name, asked.message);
    const declinedText = await dialogText(name);
    await answerDialog(name, 'OK').catch((caught: unknown) => {
      throw new Error(
        `${String(caught)}; the dialog up said ${JSON.stringify(declined.message)} after ${JSON.stringify(asked.message)} was answered Cancel`,
        {cause: caught},
      );
    });
    await reloaded;
    await waitFor(
      `window ${name} to be a local folder again`,
      async () => (await windowState(name)).remoteName === null,
      60_000,
    );
    deepStrictEqual(
      {
        asked: [asked.message, askedText?.includes(S265)],
        declined: [
          declined.message,
          declinedText?.includes(S377),
          declined.buttons,
        ],
        trusted: await trustSettled(name, false),
        containers: await devContainersOf(folder),
        folders: (await windowState(name)).folders.map(entry =>
          decodeURIComponent(entry),
        ),
      },
      {
        asked: [TRUST_QUESTION, true],
        declined: [S360, true, ['OK']],
        trusted: false,
        containers: [containerId],
        folders: [folderUriOf(folder)],
      },
    );
    await closeWindow(name);
  });

  /**
   * Reloads the connected window of a folder after Don't Trust, waits until the reload's shutdown has stopped the
   * container, answers core's trust dialog with `answer`, and gives what the window and the container are after.
   */
  async function stoppedThenAnswered(key: string, answer: string) {
    const folder = devContainerFolder(`gate-${key}`, {name: `Gate ${key}`});
    const name = await trustedContainerWindow(folder);
    const [containerId = ''] = await devContainersOf(folder);
    await inWindow(name, 'workbench.trust.manage');
    await waitFor(
      'the trust editor of the connected window',
      async () => (await pageText(name)).includes('You trust this folder'),
      30_000,
    );
    await clickButton(name, "Don't Trust");
    const reloaded = reloadWindow(name);
    const asked = await waitForDialog(name);
    await waitFor(
      'the reload to stop the container',
      async () => (await containerStateOf(containerId)) === 'exited',
      120_000,
    );
    await answerDialog(name, answer);
    return {name, folder, containerId, reloaded, asked: asked.message};
  }

  it('F-0106 AC-48 (c123-restart-accepted): Trust Folder & Continue after the reload stopped the container starts that same container again, without a build, and the window connects to it', async () => {
    const {name, folder, containerId, reloaded} = await stoppedThenAnswered(
      'restart-accepted',
      'Trust Folder & Continue',
    );
    await reloaded;
    await connectedToContainer(name);
    deepStrictEqual(
      [
        await devContainersOf(folder),
        await containerStateOf(containerId),
        (await windowState(name)).remoteName,
      ],
      [[containerId], 'running', 'dev-container'],
    );
    await closeWindow(name);
  });

  it('F-0106 AC-48 (c123-restart-declined): declining the trust dialog after the reload stopped the container leaves that container stopped', async () => {
    const {name, folder, containerId, reloaded, asked} =
      await stoppedThenAnswered('restart-declined', 'Cancel');
    await dialogAfter(name, asked);
    await answerDialog(name, 'OK');
    await reloaded;
    await waitFor(
      `window ${name} to be a local folder again`,
      async () => (await windowState(name)).remoteName === null,
      60_000,
    );
    deepStrictEqual(
      [await devContainersOf(folder), await containerStateOf(containerId)],
      [[containerId], 'exited'],
    );
    await closeWindow(name);
  });

  it('F-0106 AC-45 (reading-2340-trust-click): trusting the folder in the editor that Manage opens leaves the command not resumed: no connecting notification and no container, also 15 s later, and a second Reopen in Container asks nothing', async () => {
    const folder = devContainerFolder('c123-manage-trust', {
      name: 'C123 Manage Trust',
    });
    const name = await openFolderWindow(folder);
    try {
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await waitForDialog(name, 60_000);
      await answerDialog(name, 'Manage');
      // The criterion's trigger is Ctrl+Enter in the editor; the row clicks the editor's trust button, the same action,
      // since a key chord needs a helper in the shared renderer (reading-2340-trust-click).
      await waitFor(
        'the trust editor to take the trust button',
        async () => {
          try {
            await clickButton(name, TRUST_BUTTON);
            return true;
          } catch {
            return false;
          }
        },
        30_000,
      );
      await trustSettled(name, true);
      await new Promise(resolve => setTimeout(resolve, 15_000));
      const afterwards = {
        trusted: await isTrusted(name),
        restrictedItem: await hasStatusItem(name, 'status.workspaceTrust'),
        connecting: (await notifications(name)).filter(text =>
          text.startsWith('Connecting to Dev Container'),
        ),
        remoteName: (await windowState(name)).remoteName,
        containers: await devContainersOf(folder),
      };
      await reopenInContainer(name);
      deepStrictEqual(
        [
          afterwards,
          await dialogOf(name),
          (await devContainersOf(folder)).length,
        ],
        [
          {
            trusted: true,
            restrictedItem: false,
            connecting: [],
            remoteName: null,
            containers: [],
          },
          undefined,
          1,
        ],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  /** Runs Open Folder in Container in window `name`, picks `folder`, and leaves the command running. */
  async function openFolderFrom(name: string, folder: string): Promise<void> {
    const running = inWindow(name, 'remote-containers.openFolder');
    running.catch(() => undefined);
    await answerFolderDialog(name, folder);
  }

  it('F-0403 AC-17 (o0): a folder trusted before shows no dialog at any moment from the pick until the window is connected', async () => {
    const folder = devContainerFolder('open-trusted', {name: 'Open Trusted'});
    const trusted = await trustedContainerWindow(folder);
    await closeWindow(trusted);
    const from = await openFolderWindow(
      devContainerFolder('open-trusted-from'),
    );
    await openFolderFrom(from, folder);
    const progress = {settled: false, failure: undefined as unknown};
    const settledConnect = connectedToContainer('open-trusted').then(
      () => {
        progress.settled = true;
      },
      (caught: unknown) => {
        progress.failure = caught;
        progress.settled = true;
      },
    );
    const shown: Array<string | undefined> = [];
    while (!progress.settled) {
      shown.push(
        (await dialogOf('open-trusted').catch(() => undefined))?.message,
      );
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await settledConnect;
    if (progress.failure !== undefined) {
      throw new Error(
        `the window open-trusted did not connect: ${progress.failure instanceof Error ? progress.failure.message : JSON.stringify(progress.failure)}; the dialogs seen: ${JSON.stringify(shown.filter(message => message !== undefined))}`,
        {cause: progress.failure},
      );
    }
    deepStrictEqual(
      shown.filter(message => message !== undefined),
      [],
    );
    await closeWindow('open-trusted');
  });

  it('F-0403 AC-17 (o5): Open Folder on an untrusted folder switches the window first, then core asks with S265, and trusting goes on to the container', async () => {
    const folder = devContainerFolder('open-ask', {name: 'Open Ask'});
    const from = await openFolderWindow(devContainerFolder('open-ask-from'));
    await openFolderFrom(from, folder);
    const asked = await waitForDialog('open-ask');
    const askedText = await dialogText('open-ask');
    await answerDialog('open-ask', 'Trust Folder & Continue');
    await connectedToContainer('open-ask');
    deepStrictEqual(
      {
        asked: [asked.message, askedText?.includes(S265)],
        remoteName: (await windowState('open-ask')).remoteName,
        containerCount: (await devContainersOf(folder)).length,
      },
      {
        asked: [TRUST_QUESTION, true],
        remoteName: 'dev-container',
        containerCount: 1,
      },
    );
    await closeWindow('open-ask');
  });

  it('F-0403 AC-17 (o6): declining shows S360 with S377 and one OK, then the same window is the local folder, restricted, with no container', async () => {
    const folder = devContainerFolder('open-decline', {name: 'Open Decline'});
    const from = await openFolderWindow(
      devContainerFolder('open-decline-from'),
    );
    await openFolderFrom(from, folder);
    const asked = await waitForDialog('open-decline');
    await answerDialog('open-decline', 'Cancel');
    const declined = await dialogAfter('open-decline', asked.message);
    const declinedText = await dialogText('open-decline');
    await answerDialog('open-decline', 'OK');
    await waitFor(
      'the window to be the local folder again',
      async () => (await windowState('open-decline')).remoteName === null,
      60_000,
    );
    deepStrictEqual(
      {
        declined: [
          declined.message,
          declinedText?.includes(S377),
          declined.buttons,
        ],
        trusted: await trustSettled('open-decline', false),
        containers: await devContainersOf(folder),
      },
      {declined: [S360, true, ['OK']], trusted: false, containers: []},
    );
    await closeWindow('open-decline');
  });

  it('F-0301 AC-68 (o7): declining shows S360, and with no OK pressed the window is the local folder within 10 s, restricted, with no container', async () => {
    const folder = devContainerFolder('open-wait', {name: 'Open Wait'});
    const from = await openFolderWindow(devContainerFolder('open-wait-from'));
    await openFolderFrom(from, folder);
    const asked = await waitForDialog('open-wait');
    await answerDialog('open-wait', 'Cancel');
    const declined = await dialogAfter('open-wait', asked.message);
    const declinedText = await dialogText('open-wait');
    await waitFor(
      'the window to be the local folder again, with no OK pressed',
      async () => (await windowState('open-wait')).remoteName === null,
      10_000,
    );
    deepStrictEqual(
      {
        declined: [
          declined.message,
          declinedText?.includes(S377),
          declined.buttons,
        ],
        trusted: await trustSettled('open-wait', false),
        containers: await devContainersOf(folder),
        dialog: await dialogOf('open-wait'),
      },
      {
        declined: [S360, true, ['OK']],
        trusted: false,
        containers: [],
        dialog: undefined,
      },
    );
    await closeWindow('open-wait');
  });

  it('F-0201 AC-55 (t55): a relative dockerPath in the folder runs nothing while the folder is untrusted, in the window, the view, the trust dialog and its Cancel; after Trust Folder & Continue the wrapper runs the checks and the window connects', async () => {
    const calls = inRun('t55-calls');
    const folder = devContainerFolder('gate-trust-wrapper', {name: 'Wrapper'});
    await setUserSetting(
      'dev.containers.dockerPath',
      folderProgram(folder, calls),
    );
    /** The calls the folder's program recorded; on Windows, where it records none, that they are proved elsewhere. */
    function callsOf(): string[] | string {
      return RECORDS_CALLS ? recordedCalls(calls) : NOT_RECORDED;
    }
    const noCalls = RECORDS_CALLS ? [] : NOT_RECORDED;
    try {
      const name = await openFolderWindow(folder);
      const untrusted = (await isTrusted(name)) === false;
      await new Promise(resolve => setTimeout(resolve, 5000));
      const atOpen = callsOf();
      await inWindow(name, 'workbench.view.remote');
      await new Promise(resolve => setTimeout(resolve, 5000));
      const view = {
        welcome: await welcomeText(name, VIEW),
        calls: callsOf(),
      };
      // A change of the Docker configuration is what the engine watch reads the engine again for; the folder's program must not run for it either.
      mkdirSync(inRun('docker-config'), {recursive: true});
      writeFileSync(path.join(inRun('docker-config'), 'config.json'), '{}');
      await new Promise(resolve => setTimeout(resolve, 6000));
      const afterConfigurationChange = callsOf();
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      const shown = await waitForDialog(name);
      const whileAsking = callsOf();
      await answerDialog(name, 'Cancel');
      await running;
      await new Promise(resolve => setTimeout(resolve, 2000));
      const declined = {
        remoteName: (await windowState(name)).remoteName,
        trusted: await isTrusted(name),
        containers: await devContainersOf(folder),
        calls: callsOf(),
      };
      const reopened = reopenInContainer(name);
      await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      await reopened;
      const connected = {
        remoteName: (await windowState(name)).remoteName,
        dialog: await dialogOf(name),
        wrapped: RECORDS_CALLS
          ? recordedCalls(calls).some(call => call.startsWith('version'))
          : NOT_RECORDED,
      };
      await closeWindow(name);
      deepStrictEqual(
        {
          untrusted,
          atOpen,
          view,
          afterConfigurationChange,
          asked: shown.message,
          whileAsking,
          declined,
          connected,
        },
        {
          untrusted: true,
          atOpen: noCalls,
          view: {
            welcome:
              'Get started with containers by installing Docker or by visiting the help view. Refresh after installation and startup.',
            calls: noCalls,
          },
          afterConfigurationChange: noCalls,
          asked: TRUST_QUESTION,
          whileAsking: noCalls,
          declined: {
            remoteName: null,
            trusted: false,
            containers: [],
            calls: noCalls,
          },
          connected: {
            remoteName: 'dev-container',
            dialog: undefined,
            wrapped: RECORDS_CALLS ? true : NOT_RECORDED,
          },
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  /**
   * What window `name` showed while `connecting` ran: whether the Connecting toast showed in it or in a window of `also`,
   * any quick pick, every dialog message, the titles and remote indicators seen, and whether the Restricted Mode item did.
   */
  async function watchConnect(
    name: string,
    connecting: Promise<unknown>,
    also: string[] = [],
  ): Promise<{
    toast: boolean;
    pick: boolean;
    dialogs: string[];
    titles: string[];
    indicators: string[];
    restricted: boolean;
  }> {
    const seen = {
      toast: false,
      pick: false,
      dialogs: [] as string[],
      titles: [] as string[],
      indicators: [] as string[],
      restricted: false,
    };
    const state = {running: true};
    const ended = connecting.finally(() => {
      state.running = false;
    });
    ended.catch(() => undefined);
    while (state.running) {
      for (const window of [name, ...also]) {
        const toast = await notificationProgress(
          window,
          'Connecting to Dev Container',
        ).catch(() => undefined);
        seen.toast ||= toast?.message === CONNECTING;
      }
      seen.pick ||=
        (await quickPickOf(name).catch(() => undefined)) !== undefined;
      const dialog = await dialogOf(name).catch(() => undefined);
      if (dialog !== undefined) {
        seen.dialogs.push(dialog.message);
      }
      const title = await windowTitle(name).catch(() => undefined);
      if (title !== undefined) {
        seen.titles.push(title);
      }
      const indicator = await statusBarText(name, 'status.host').catch(
        () => undefined,
      );
      if (indicator !== undefined) {
        seen.indicators.push(indicator);
      }
      seen.restricted ||= await hasStatusItem(
        name,
        'status.workspaceTrust',
      ).catch(() => false);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await ended;
    return seen;
  }

  /** The part of a {@link watchConnect} result that says how the connect went: the toast, any quick pick and the dialogs. */
  function connectOutcomeOf(seen: {
    toast: boolean;
    pick: boolean;
    dialogs: string[];
  }) {
    return {toast: seen.toast, pick: seen.pick, dialogs: seen.dialogs};
  }

  /** Trusts `folder` through a container window, waits until that window holds the trust, and closes it. */
  async function closeTrusted(folder: string): Promise<void> {
    const name = await trustedContainerWindow(folder);
    await trustSettled(name, true);
    await closeWindow(name);
  }

  /**
   * Opens `key`'s folder in a container from another window with `open`, and gives what the new window shows while
   * core's trust question is open, then declines it.
   */
  async function switchedBeforeCore(
    key: string,
    open: (from: string, folder: string) => Promise<void>,
  ) {
    const folder = devContainerFolder(key, {name: key});
    const from = await openFolderWindow(devContainerFolder(`${key}-from`));
    await open(from, folder);
    const asked = await waitForDialog(key);
    const authority = decodeURIComponent(
      (await windowState(key)).folders[0] ?? '',
    );
    const encoded = /^vscode-remote:\/\/dev-container\+([0-9a-f]+)\//.exec(
      authority,
    )?.[1];
    const shown = {
      title: (await windowTitle(key)).includes(key),
      hostPath: (
        JSON.parse(Buffer.from(encoded ?? '', 'hex').toString()) as {
          hostPath: string;
        }
      ).hostPath,
      remoteName: (await windowState(key)).remoteName,
      indicator: await statusBarText(key, 'status.host'),
    };
    await answerDialog(key, 'Cancel');
    await dialogAfter(key, asked.message);
    await answerDialog(key, 'OK');
    await closeWindow(key);
    return {shown, folder};
  }

  it('F-0106 AC-6 (c69-6): Open Folder in Container on an untrusted folder switches the window title and the status bar to the target folder before core asks', async () => {
    const {shown, folder} = await switchedBeforeCore(
      'c69-switch',
      openFolderFrom,
    );
    deepStrictEqual(shown, {
      title: true,
      hostPath: editorFolderOf(folder),
      remoteName: 'dev-container',
      indicator: 'Opening Remote...',
    });
  });

  it('F-0206 AC-53 (c3714-label-only-part): Open Folder in Container onto a folder whose not-local image alone records CPUs above the daemon’s makes no registry request and no pull before the trust dialog, shows no host requirements dialog, and the window switches to the folder and asks for trust first', async () => {
    const reference = `${variable('HARNESS_REGISTRY').replace('127.0.0.1', 'localhost')}/c3714-label-only:${String(Date.now())}`;
    const context = await mkdtemp(path.join(tmpdir(), 'c3714-'));
    await writeFile(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"hostRequirements":{"cpus":1024}}]'\n`,
    );
    await execFileAsync('docker', ['build', '--tag', reference, context]);
    await execFileAsync('docker', ['push', reference]);
    await execFileAsync('docker', ['image', 'rm', reference]);
    const folder = devContainerFolder('c3714-label', {
      name: 'c3714-label',
      image: reference,
    });
    try {
      const from = await openFolderWindow(
        devContainerFolder('c3714-label-from'),
      );
      const before = await registryRequests('c3714-label-only');
      await openFolderFrom(from, folder);
      const asked = await waitForDialog('c3714-label');
      const shown = {
        first: asked.message,
        requests: (await registryRequests('c3714-label-only')) - before,
        local: await execFileAsync('docker', [
          'image',
          'inspect',
          '--format',
          '{{.Id}}',
          reference,
        ]).then(
          () => true,
          () => false,
        ),
        remoteName: (await windowState('c3714-label')).remoteName,
      };
      await answerDialog('c3714-label', 'Cancel');
      await dialogAfter('c3714-label', asked.message);
      await answerDialog('c3714-label', 'OK');
      await closeWindow('c3714-label');
      deepStrictEqual(shown, {
        first: TRUST_QUESTION,
        requests: 0,
        local: false,
        remoteName: 'dev-container',
      });
    } finally {
      await removeContainers(folder);
      await execFileAsync('docker', [
        'image',
        'rm',
        '--force',
        reference,
      ]).catch(() => undefined);
      await rm(context, {recursive: true, force: true});
    }
  });

  it('F-0206 AC-31 (c3714-own-file): Open Folder in Container onto a folder whose own file asks for CPUs above the daemon’s shows the host requirements dialog in the calling window while it still shows its own folder, and the target’s trust dialog only after Continue', async () => {
    const folder = devContainerFolder('c3714-own', {
      name: 'c3714-own',
      hostRequirements: {cpus: 1024},
    });
    try {
      const from = await openFolderWindow(devContainerFolder('c3714-own-from'));
      await openFolderFrom(from, folder);
      const shown = await waitForDialog(from);
      const seen = {
        message: shown.message,
        buttons: [...shown.buttons].sort(),
        stillFrom: (await windowTitle(from)).includes('c3714-own-from'),
      };
      await answerDialog(from, 'Continue');
      const asked = await waitForDialog('c3714-own');
      const afterContinue = asked.message;
      await answerDialog('c3714-own', 'Cancel');
      await dialogAfter('c3714-own', asked.message);
      await answerDialog('c3714-own', 'OK');
      await closeWindow('c3714-own');
      deepStrictEqual(
        {...seen, afterContinue},
        {
          message: S244,
          buttons: ['Cancel', 'Continue'],
          stillFrom: true,
          afterContinue: TRUST_QUESTION,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0106 AC-50 (c123-native-dialog): with the editor’s own folder dialog off, Open Folder in Container on an untrusted folder switches the window and shows Opening Remote... before core asks, as with the in-window dialog', async function () {
    // The chooser is answered through xdotool on the harness's X11 display, which only the Linux launches have.
    if (process.platform !== 'linux') {
      this.skip();
    }
    await setUserSetting('files.simpleDialog.enable', false);
    try {
      const {shown, folder} = await switchedBeforeCore(
        'c123-native',
        async (from, target) => {
          inWindow(from, 'remote-containers.openFolder').catch(() => undefined);
          await answerNativeFolderDialog(target);
        },
      );
      deepStrictEqual(shown, {
        title: true,
        hostPath: editorFolderOf(folder),
        remoteName: 'dev-container',
        indicator: 'Opening Remote...',
      });
    } finally {
      // The launch's own value, which the row's false replaced in the user settings the launch wrote.
      await setUserSetting('files.simpleDialog.enable', true);
    }
  });

  it('F-0106 AC-6a (c69-6a): accepting core’s dialog for a folder with a configuration goes straight to Connecting to Dev Container, with no quick pick', async () => {
    const folder = devContainerFolder('c69-accept', {name: 'C69 Accept'});
    const from = await openFolderWindow(devContainerFolder('c69-accept-from'));
    await openFolderFrom(from, folder);
    await waitForDialog('c69-accept');
    await answerDialog('c69-accept', 'Trust Folder & Continue');
    const seen = await watchConnect(
      'c69-accept',
      connectedToContainer('c69-accept'),
    );
    deepStrictEqual(
      {
        seen: connectOutcomeOf(seen),
        remoteName: (await windowState('c69-accept')).remoteName,
      },
      {
        seen: {toast: true, pick: false, dialogs: []},
        remoteName: 'dev-container',
      },
    );
    await closeWindow('c69-accept');
  });

  it('F-0106 AC-6b (c69-6b): an already trusted folder shows no dialog and goes straight to the build', async () => {
    const folder = devContainerFolder('c69-trusted', {name: 'C69 Trusted'});
    await closeTrusted(folder);
    await removeContainers(folder);
    const from = await openFolderWindow(devContainerFolder('c69-trusted-from'));
    await openFolderFrom(from, folder);
    const seen = await watchConnect(
      'c69-trusted',
      connectedToContainer('c69-trusted'),
    );
    deepStrictEqual(
      {
        pick: seen.pick,
        dialogs: seen.dialogs,
        containers: (await devContainersOf(folder)).length,
      },
      {pick: false, dialogs: [], containers: 1},
    );
    await closeWindow('c69-trusted');
  });

  it('F-0106 AC-6b (c69-6c): an already trusted folder with no configuration shows no dialog and goes straight to the add-configuration quick pick', async () => {
    const folder = devContainerFolder('c69-bare', {name: 'C69 Bare'});
    await closeTrusted(folder);
    await removeContainers(folder);
    rmSync(path.join(folder, '.devcontainer'), {recursive: true});
    const from = await openFolderWindow(devContainerFolder('c69-plain-start'));
    await openFolderFrom(from, folder);
    await waitFor(
      'the location quick pick',
      async () =>
        (await quickPickOf(from))?.placeholder.startsWith('Where would you') ??
        false,
      60_000,
    );
    deepStrictEqual(await dialogOf(from), undefined);
    await pressEscape(from);
    await closeWindow(from);
  });

  /**
   * Declines core's dialog for a new folder with `decline`, closes the S360 dialog with `finish` (OK by default), and
   * gives what the window is after, and apart from it the discovery notification and the windows the open added.
   */
  async function declinedOpenOf(
    key: string,
    decline: (name: string) => Promise<void>,
    finish: (name: string) => Promise<void> = name => answerDialog(name, 'OK'),
  ) {
    const name = `c69-${key}`;
    const folder = devContainerFolder(name, {name: `C69 ${key}`});
    const from = await openFolderWindow(devContainerFolder(`${name}-from`));
    const before = windowNames().filter(isOpen);
    await openFolderFrom(from, folder);
    const asked = await waitForDialog(name);
    await decline(name);
    const declined = await dialogAfter(name, asked.message);
    const declinedText = await dialogText(name);
    await finish(name);
    await waitFor(
      'the window to be the local folder again',
      async () => (await windowState(name)).remoteName === null,
      60_000,
    );
    const observed = {
      declined: [
        declined.message,
        declinedText?.includes(S377),
        declined.buttons,
      ],
      folders: (await windowState(name)).folders.map(entry =>
        decodeURIComponent(entry),
      ),
      remoteName: (await windowState(name)).remoteName,
      trusted: await trustSettled(name, false),
    };
    const opened = {
      discovery: (await notifications(name)).filter(text =>
        text.startsWith(DISCOVERY),
      ).length,
      added: windowNames()
        .filter(isOpen)
        .filter(each => !before.includes(each)),
    };
    await closeWindow(name);
    return {observed, opened, folder};
  }

  /** What {@link declinedOpenOf} gives for a decline of core's dialog, for the new folder `folder`. */
  function declinedOpenExpected(folder: string) {
    return {
      declined: [S360, true, ['OK']],
      folders: [folderUriOf(folder)],
      remoteName: null,
      trusted: false,
    };
  }

  it('F-0106 AC-7a (c69-7a): Escape on core’s dialog shows S360 with S377 and one OK, and OK leaves the window on the new folder, local and restricted', async () => {
    const {observed, folder} = await declinedOpenOf('escape', pressEscape);
    deepStrictEqual(observed, declinedOpenExpected(folder));
  });

  it('F-0106 AC-7a (c69-7b): Cancel on core’s dialog shows S360 with S377 and one OK, and OK leaves the window on the new folder, local and restricted', async () => {
    const {observed, folder} = await declinedOpenOf('cancel', name =>
      answerDialog(name, 'Cancel'),
    );
    deepStrictEqual(observed, declinedOpenExpected(folder));
  });

  it('F-0106 AC-46 (c123-escape-ok): Escape on the S360 dialog ends as OK does: the window is the target folder, local and restricted, with the discovery notification, and no other window opened', async () => {
    const {observed, opened, folder} = await declinedOpenOf(
      'escape-ok',
      pressEscape,
      pressEscape,
    );
    deepStrictEqual(
      [observed, opened],
      [
        declinedOpenExpected(folder),
        {discovery: 1, added: [path.basename(folder)]},
      ],
    );
  });

  it('F-0106 AC-8a (c69-8a): opening the [Dev Container] recent entry from another window reattaches with no dialog, and the title and indicator never show a local or Restricted Mode window', async () => {
    const folder = devContainerFolder('c69-recent', {name: 'C69 Recent'});
    await closeWindow(await trustedContainerWindow(folder));
    const from = await openFolderWindow(devContainerFolder('c69-recent-from'));
    const entry = (await recentlyOpenedIn(from)).find(
      each =>
        each.remoteAuthority?.startsWith('dev-container+') === true &&
        each.uri.endsWith('/workspaces/c69-recent'),
    );
    const opening = inWindow(from, 'acceptance.agent.openWindow', entry?.uri);
    const seen = await watchConnect(
      'c69-recent',
      opening.then(() => connectedToContainer('c69-recent')),
    );
    deepStrictEqual(
      {
        entry: entry?.label?.endsWith('[Dev Container]'),
        seen: {
          pick: seen.pick,
          dialogs: seen.dialogs,
          restricted: seen.restricted,
          localTitles: seen.titles.filter(
            title =>
              title.includes('c69-recent') && !title.includes('Dev Container'),
          ),
          localIndicators: seen.indicators.filter(
            text =>
              !text.startsWith('Opening Remote') &&
              !text.startsWith('Dev Container'),
          ),
        },
        remoteName: (await windowState('c69-recent')).remoteName,
      },
      {
        entry: true,
        seen: {
          pick: false,
          dialogs: [],
          restricted: false,
          localTitles: [],
          localIndicators: [],
        },
        remoteName: 'dev-container',
      },
    );
    await closeWindow('c69-recent');
  });

  it('F-0106 AC-49 (c123-recent-revoked): the [Dev Container] recent entry of a folder whose trust was revoked asks core’s question while resolving, and Cancel ends in S360 with S377 and a local, restricted window, never a connected one', async () => {
    const folder = devContainerFolder('c123-recent-revoked', {
      name: 'C123 Recent Revoked',
    });
    const name = await trustedContainerWindow(folder);
    await inWindow(name, 'workbench.trust.manage');
    await waitFor(
      'the trust editor of the connected window',
      async () => (await pageText(name)).includes('You trust this folder'),
      30_000,
    );
    await clickButton(name, "Don't Trust");
    const reloaded = reloadWindow(name);
    const trustAsked = await waitForDialog(name);
    await answerDialog(name, 'Cancel');
    await dialogAfter(name, trustAsked.message);
    await answerDialog(name, 'OK');
    await reloaded;
    await closeWindow(name);
    const from = await openFolderWindow(
      devContainerFolder('c123-recent-revoked-from'),
    );
    const entry = (await recentlyOpenedIn(from)).find(
      each =>
        each.remoteAuthority?.startsWith('dev-container+') === true &&
        each.uri.endsWith('/workspaces/c123-recent-revoked'),
    );
    inWindow(from, 'acceptance.agent.openWindow', entry?.uri).catch(
      () => undefined,
    );
    const question = await waitForDialogOfName(name);
    const asked = question.dialog;
    const askedText = await dialogTextAt(question.address);
    await answerDialogAt(question.address, 'Cancel');
    const refusal = await dialogOfNameAfter(name, asked.message);
    const declined = refusal.dialog;
    const declinedText = await dialogTextAt(refusal.address);
    await answerDialogAt(refusal.address, 'OK');
    await waitFor(
      `window ${name} to be a local folder`,
      async () => (await windowState(name)).remoteName === null,
      60_000,
    );
    deepStrictEqual(
      {
        entry: entry?.label?.endsWith('[Dev Container]'),
        asked: [asked.message, askedText?.includes(S265)],
        declined: [
          declined.message,
          declinedText?.includes(S377),
          declined.buttons,
        ],
        remoteName: (await windowState(name)).remoteName,
        trusted: await trustSettled(name, false),
      },
      {
        entry: true,
        asked: [TRUST_QUESTION, true],
        declined: [S360, true, ['OK']],
        remoteName: null,
        trusted: false,
      },
    );
    await closeWindow(name);
  });

  it('F-0106 AC-28 (c69-28): with no Docker engine, Open Folder in Container and Try a Dev Container Sample each show the Docker-availability dialog before any picker, and no trust or confirmation surface follows it', async () => {
    const bogus = inRun('c69-no-docker');
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const folder = devContainerFolder('c69-nodocker', {
        name: 'C69 No Docker',
      });
      const name = await openFolderWindow(folder);
      const read: unknown[] = [];
      for (const command of [
        'remote-containers.openFolder',
        'remote-containers.trySample',
      ]) {
        const running = inWindow(name, command);
        const dialog = await waitForDialog(name);
        const shown = {
          dialog: [dialog.message, dialog.details],
          pick: await quickPickOf(name),
        };
        await answerDialog(name, 'Cancel');
        await running;
        read.push({
          ...shown,
          after: {dialog: await dialogOf(name), pick: await quickPickOf(name)},
        });
      }
      const expected = {
        dialog: [
          missingDockerReading(bogus).message,
          missingDockerReading(bogus).details,
        ],
        pick: undefined,
        after: {dialog: undefined, pick: undefined},
      };
      deepStrictEqual(read, [expected, expected]);
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0106 AC-30 (c69-30): with workspace trust disabled, Reopen in Container and Open Folder in Container show no trust dialog', async () => {
    await setUserSetting('security.workspace.trust.enabled', false);
    try {
      const reopenFolder = devContainerFolder('c69-off-reopen', {name: 'Off'});
      const reopenName = await openFolderWindow(reopenFolder);
      const reopened = await watchConnect(
        reopenName,
        reopenInContainer(reopenName),
      );
      await closeWindow(reopenName);
      const openFolder = devContainerFolder('c69-off-open', {name: 'Off Open'});
      const from = await openFolderWindow(devContainerFolder('c69-off-from'));
      await openFolderFrom(from, openFolder);
      const connected = connectedToContainer('c69-off-open');
      const state = {toastOfNewWindow: false, finished: false};
      void connected
        .finally(() => {
          state.finished = true;
        })
        .catch(() => undefined);
      const watching = (async () => {
        while (!state.finished) {
          state.toastOfNewWindow ||= (
            await toastsOfPages().catch(() => [])
          ).some(text => text.startsWith('Connecting to Dev Container'));
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      })();
      const opened = await watchConnect('c69-off-open', connected);
      await watching;
      deepStrictEqual(
        {
          reopened: connectOutcomeOf(reopened),
          opened: {
            toast: state.toastOfNewWindow,
            pick: opened.pick,
            dialogs: opened.dialogs,
          },
          containers: (await devContainersOf(openFolder)).length,
        },
        {
          reopened: {toast: true, pick: false, dialogs: []},
          opened: {toast: true, pick: false, dialogs: []},
          containers: 1,
        },
      );
      await closeWindow('c69-off-open');
    } finally {
      await setUserSetting('security.workspace.trust.enabled', undefined);
    }
  });

  it('F-0501 AC-15 (c74-manage): Manage on core’s dialog leaves the window local, untrusted and unchanged, with nothing run on the host', async () => {
    await setUserSetting('dev.containers.dockerPath', dockerRecorder());
    try {
      const folder = devContainerFolder('c74-manage', {
        name: 'C74 Manage',
        initializeCommand: touchCommand(inRun('gate-trust-initialized')),
      });
      const name = await openFolderWindow(folder);
      const activated = activations(name);
      // The Docker log and the initialize marker belong to the whole file, so the rows before this one may have
      // left their traces: the marker goes, and the log is compared with what it held.
      rmSync(inRun('gate-trust-initialized'), {force: true});
      const logMark = containersLog().length;
      const callsBefore = commandDockerCalls(logMark);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const shown = await waitForDialog(name);
      await answerDialog(name, 'Manage');
      await new Promise(resolve => setTimeout(resolve, 3000));
      const state = {
        shown: [shown.message, shown.buttons],
        dialog: await dialogOf(name),
        remoteName: (await windowState(name)).remoteName,
        trusted: await isTrusted(name),
        activated: activations(name),
        title: withoutAdministratorMark(await windowTitle(name)),
        newDockerCalls: commandDockerCalls(logMark).slice(callsBefore.length),
        initialized: existsSync(inRun('gate-trust-initialized')),
        containers: await devContainersOf(folder),
      };
      await closeWindow(name);
      deepStrictEqual(state, {
        shown: [
          TRUST_QUESTION,
          coreButtons(['Manage', 'Cancel', 'Trust Folder & Continue']),
        ],
        dialog: undefined,
        remoteName: null,
        trusted: false,
        activated,
        title: `[${name}]`,
        newDockerCalls: [],
        initialized: false,
        containers: [],
      });
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0501 AC-22 (c74-recent-untrusted): opening the stored entry of a folder that is not trusted switches the title and indicator to the container before core asks, and declining shows S360 with S377, then reopens the same folder locally and restricted', async () => {
    const folder = devContainerFolder('c74-untrusted', {name: 'C74 Untrusted'});
    const connected = await trustedContainerWindow(folder);
    await trustSettled(connected, true);
    await inWindow(connected, 'workbench.trust.manage');
    await waitFor(
      'the trust editor of the connected window',
      async () => (await pageText(connected)).includes('You trust this folder'),
      30_000,
    );
    await clickButton(connected, "Don't Trust");
    await closeWindow(connected);
    const from = await openFolderWindow(
      devContainerFolder('c74-untrusted-from'),
    );
    const entry = (await recentlyOpenedIn(from)).find(
      each =>
        each.remoteAuthority?.startsWith('dev-container+') === true &&
        each.uri.endsWith('/workspaces/c74-untrusted'),
    );
    const opening = inWindow(from, 'acceptance.agent.openWindow', entry?.uri);
    opening.catch(() => undefined);
    const asked = await waitForDialog('c74-untrusted');
    const whileAsked = {
      title: (await windowTitle('c74-untrusted')).includes('C74 Untrusted'),
      remoteName: (await windowState('c74-untrusted')).remoteName,
      indicator: await statusBarText('c74-untrusted', 'status.host'),
    };
    await answerDialog('c74-untrusted', 'Cancel');
    const declined = await dialogAfter('c74-untrusted', asked.message);
    const declinedText = await dialogText('c74-untrusted');
    await answerDialog('c74-untrusted', 'OK');
    await waitFor(
      'the window to be the local folder again',
      async () => (await windowState('c74-untrusted')).remoteName === null,
      60_000,
    );
    const after = {
      folders: (await windowState('c74-untrusted')).folders.map(each =>
        decodeURIComponent(each),
      ),
      trusted: await trustSettled('c74-untrusted', false),
    };
    await closeWindow('c74-untrusted');
    deepStrictEqual(
      {
        asked: asked.message,
        whileAsked,
        declined: [
          declined.message,
          declinedText?.includes(S377),
          declined.buttons,
        ],
        after,
      },
      {
        asked: TRUST_QUESTION,
        whileAsked: {
          title: true,
          remoteName: 'dev-container',
          indicator: 'Opening Remote...',
        },
        declined: [S360, true, ['OK']],
        after: {folders: [folderUriOf(folder)], trusted: false},
      },
    );
  });
});
