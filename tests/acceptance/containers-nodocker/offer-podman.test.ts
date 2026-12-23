/**
 * @fileoverview F-0202 AC-68 with no `docker` on the editor's PATH and a `podman` that starts (card #5622): Reopen in
 * Container offers Podman in one information message instead of the missing-Docker dialog. "Not Now" stores nothing
 * and shows the missing-Docker dialog; "Use Podman" sets `dev.containers.dockerPath` in the user's settings only and
 * the open goes on with Podman; "Don't Ask Again" is remembered, and the message is not shown again. Windows has its
 * own dialog for an absent Docker (7.E10), so this row runs on Linux and macOS.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  inWindow,
  launchSetting,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerNotification,
  dialogOf,
  notificationButtons,
  notificationCentre,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {putDockerBack} from '../windows/docker-on-path.ts';
import {scriptProgram} from '../windows/script-program.ts';

/** The missing-Docker dialog's message (S146). */
const MISSING = 'Docker version 17.12.0 or later required.';

/** The message of 3.4a, and the buttons it has. */
const OFFER =
  "Docker isn't available, but Podman is installed. Use Podman for dev containers? This sets `dev.containers.dockerPath` to `podman` in your user settings.";
const OFFER_BUTTONS = ['Use Podman', 'Not Now', "Don't Ask Again"];

/** How the message starts, which finds it whatever the rest of its text reads as. */
const OFFER_START = "Docker isn't available";

/** The dialog of a check whose daemon does not answer (F-0202 7.E1). */
const ENGINE_ERROR = 'Docker returned an error.';

/** The dialog of AC-1 for a daemon that does not answer, as the rows of `docker-availability.test.ts` read it. */
const ENGINE_DIALOG = {
  message: ENGINE_ERROR,
  details: 'Make sure the Docker daemon is running.',
  buttons: coreButtons(['Cancel', 'Show Log']),
};

/** The line of the log that says what "Use Podman" did. */
const SET_LINE =
  'dev.containers.dockerPath was set to podman in the user settings';

describe('a window with no docker on its PATH and a podman that starts (card #5622, F-0202 AC-68)', function () {
  this.timeout(600_000);

  it('F-0202 AC-68 (c5622-offer-podman): with no docker on the PATH and a podman that starts, Reopen in Container offers Podman in one message: "Not Now" stores nothing and shows the missing-Docker dialog, "Use Podman" sets the user setting only and goes on with Podman, and "Don’t Ask Again" is remembered', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    // This process needs the folder to read what Docker holds.
    putDockerBack();
    const calls = path.join(variable('HARNESS_RUN_FOLDER'), 'podman-calls');
    const podman = scriptProgram(
      variable('HARNESS_PATH_EXTRA'),
      'podman',
      `echo "$@" >> '${calls}'
if [ "$1" = --version ]; then echo 'podman version 4.9.3'; exit 0; fi
echo 'Cannot connect to Podman: the stand-in has no engine' >&2
exit 1`,
    );
    await setUserSetting('dev.containers.dockerPath', undefined);
    const folder = devContainerFolder('c5622-offer-podman', {
      name: 'c5622-offer-podman',
    });
    const name = await openFolderWindow(folder);
    function trigger(): Promise<unknown> {
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      return running;
    }
    function callsNow(): string[] {
      return existsSync(calls)
        ? readFileSync(calls, 'utf8')
            .split('\n')
            .filter(line => line !== '')
        : [];
    }
    /** The notifications of the window that are the offer: the message is in the notification centre, which holds it as long as it is unanswered. */
    async function offers(): Promise<string[]> {
      return (await notificationCentre(name)).filter(each =>
        each.startsWith(OFFER_START),
      );
    }
    /** Waits for the offer and gives its text and buttons. */
    async function offerShown(): Promise<[string[], string[]]> {
      await waitFor(
        `the offer of Podman in ${name}`,
        async () => (await offers()).length > 0,
        60_000,
      );
      return [await offers(), await notificationButtons(name, OFFER_START)];
    }
    /** Waits for the missing-Docker dialog and gives its buttons, then cancels it. */
    async function missingCancelled(running: Promise<unknown>) {
      await waitFor(
        `the missing-Docker dialog of ${name}`,
        async () => (await dialogOf(name))?.message === MISSING,
        60_000,
      );
      const buttons = (await waitForDialog(name)).buttons;
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      return buttons;
    }
    try {
      // Not Now: the message, then the missing-Docker dialog; nothing is stored, so the next trigger asks again.
      const first = trigger();
      await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      const offeredFirst = await offerShown();
      await answerNotification(name, OFFER_START, 'Not Now');
      const missingButtons = await missingCancelled(first);
      const userAfterNotNow = launchSetting('dev.containers.dockerPath');
      const callsAfterNotNow = callsNow();
      // Use Podman: the setting in the user's settings only, the log line, and the check goes on with podman.
      const second = trigger();
      const offeredAgain = await offerShown();
      await answerNotification(name, OFFER_START, 'Use Podman');
      await waitFor(
        'the user setting to name podman',
        () =>
          Promise.resolve(
            launchSetting('dev.containers.dockerPath') === 'podman',
          ),
        60_000,
      );
      await waitFor(
        `the dialog of the check with podman in ${name}`,
        async () => (await dialogOf(name))?.message === ENGINE_ERROR,
        60_000,
      );
      await answerDialog(name, 'Show Log');
      await second.catch(() => undefined);
      const afterUse = {
        user: launchSetting('dev.containers.dockerPath'),
        folderSettings: existsSync(
          path.join(folder, '.vscode', 'settings.json'),
        ),
        logged: containersLog().filter(line => line.includes(SET_LINE)).length,
        checked: [
          callsNow().slice(1).includes('--version'),
          callsNow().includes('version --format {{json .}}'),
        ],
      };
      // Don't Ask Again, with the setting reset: the message goes and does not come back.
      await setUserSetting('dev.containers.dockerPath', undefined);
      const third = trigger();
      await offerShown();
      await answerNotification(name, OFFER_START, "Don't Ask Again");
      await missingCancelled(third);
      const callsBeforeFourth = callsNow().length;
      const fourth = trigger();
      const buttonsFourth = await missingCancelled(fourth);
      deepStrictEqual(
        {
          offeredFirst,
          missingButtons,
          userAfterNotNow,
          callsAfterNotNow,
          offeredAgain,
          afterUse,
          noMessageAfterDontAsk: [
            (await offers()).length > 0,
            callsNow().length === callsBeforeFourth,
            buttonsFourth,
          ],
          remoteName: (await windowState(name)).remoteName,
        },
        {
          offeredFirst: [[OFFER], OFFER_BUTTONS],
          missingButtons: coreButtons(['License', 'Cancel', 'Install']),
          userAfterNotNow: undefined,
          callsAfterNotNow: ['--version'],
          offeredAgain: [[OFFER], OFFER_BUTTONS],
          afterUse: {
            user: 'podman',
            folderSettings: false,
            logged: 1,
            checked: [true, true],
          },
          noMessageAfterDontAsk: [
            false,
            true,
            coreButtons(['License', 'Cancel', 'Install']),
          ],
          remoteName: null,
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      rmSync(podman, {force: true});
      rmSync(calls, {force: true});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
  it('F-0202 AC-62 (c5622-podman-nodaemon): with dockerPath set to a bare podman that cannot reach its daemon, Reopen in Container shows the dialog of Docker’s error, and no offer of Podman, since Podman is in use', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    putDockerBack();
    const podman = scriptProgram(
      variable('HARNESS_PATH_EXTRA'),
      'podman',
      `echo 'Error: unable to connect to Podman socket' >&2
exit 1`,
    );
    await setUserSetting('dev.containers.dockerPath', 'podman');
    const folder = devContainerFolder('c5622-podman-nodaemon', {
      name: 'c5622-podman-nodaemon',
    });
    const name = await openFolderWindow(folder);
    try {
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await waitForDialog(name);
      await answerDialog(name, 'Trust Folder & Continue');
      await waitFor(
        `the dialog of Docker’s error in ${name}`,
        async () => (await dialogOf(name))?.message === ENGINE_ERROR,
        60_000,
      );
      const dialog = await waitForDialog(name);
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons],
      };
      const offered = (await notificationCentre(name)).filter(each =>
        each.startsWith(OFFER_START),
      );
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          shown,
          offered,
          remoteName: (await windowState(name)).remoteName,
        },
        {shown: ENGINE_DIALOG, offered: [], remoteName: null},
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      rmSync(podman, {force: true});
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
