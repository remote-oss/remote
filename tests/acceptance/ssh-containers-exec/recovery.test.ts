/**
 * @fileoverview A failed build from a window on an SSH host that is also an engine, with no Docker on this machine
 * (card #5025, F-1302 AC-27): the failure dialog offers to edit the configuration on the SSH host, never a Recovery
 * Container, and that button reopens the folder on the host, through the authority the window had, with the configuration
 * and the build's log open.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  ownEngineDocker,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  activeEditorOf,
  closeWindow,
  containerConnectionHeld,
  inWindow,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  editorGroups,
  notifications,
  pressEscape,
  primaryButtonOf,
  quickPickRows,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';

/** The host folder whose build fails. */
const FOLDER = 'c5025-ssh-edit';
/** The host folder of the disconnected-state row. */
const DISCONNECTED_FOLDER = 'c6022-ssh-disconnected';
const CONFIGURATION = `/home/engine/${FOLDER}/.devcontainer/devcontainer.json`;
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;
/** How long the failed build may take to show its dialog. */
const DIALOG_MILLISECONDS = 300_000;
/** How long the reopen on the host may take to show the configuration and the log. */
const EDIT_MILLISECONDS = 120_000;

/** Makes the SSH host that is also an engine before the rows of the `describe` it is called in, and removes it after them; the host, once it exists. */
function engineHostOfDescribe(): () => SshEngineHost {
  let host: SshEngineHost | undefined;
  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });
  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });
  return () => {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  };
}

/** Writes the host folder `folder` whose configuration, named `name`, makes the build fail on an option the engine refuses. */
function plantFailingFolder(
  engineHost: SshEngineHost,
  folder: string,
  name: string,
): Promise<unknown> {
  return engineHost.inHost(
    'sh',
    '-c',
    `mkdir -p /home/engine/${folder}/.devcontainer && printf '%s' '${JSON.stringify(
      {
        name,
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: [...runLabelArguments(), '--no-such-flag'],
      },
    )}' > /home/engine/${folder}/.devcontainer/devcontainer.json`,
  );
}

/** Waits until the window `folder` on the host reads its folder: the server's download and install come first. */
function windowReadsFolder(folder: string): Promise<void> {
  return waitFor(
    'the window to read its folder',
    () =>
      inWindow(folder, 'acceptance.agent.statFolder').then(
        () => true,
        () => false,
      ),
    WINDOW_READS_FOLDER_MILLISECONDS,
  );
}

describe('A failed build from a window on an SSH host, with no Docker on this machine (card #5025)', function () {
  this.timeout(1_200_000);
  const hostOf = engineHostOfDescribe();

  it('F-1302 AC-27 (c5025-ssh-edit): the failure dialog offers Edit devcontainer.json in SSH, More Actions... and Retry, and Edit reopens the folder on the host with the configuration and the build’s log, with no dialog or notification', async () => {
    const engineHost = hostOf();
    await plantFailingFolder(engineHost, FOLDER, 'Ssh Edit');
    await engineHost.open(FOLDER);
    try {
      await windowReadsFolder(FOLDER);
      const opened = (await windowState(FOLDER)).remoteAuthority;
      await reopenStarted(FOLDER);
      const dialog = await waitForDialog(FOLDER, DIALOG_MILLISECONDS);
      const primary = await primaryButtonOf(FOLDER);
      await answerDialog(FOLDER, 'Edit devcontainer.json in SSH');
      await waitFor(
        `window ${FOLDER} to show the configuration`,
        async () => (await activeEditorOf(FOLDER)) === CONFIGURATION,
        EDIT_MILLISECONDS,
      );
      const authority = (await windowState(FOLDER)).remoteAuthority;
      // A value, not a throw: the one comparison then shows the authority even when the log never comes beside it.
      const beside = await waitFor(
        `window ${FOLDER} to show the configuration beside the build’s log`,
        async () => (await editorGroups(FOLDER)).length === 2,
        EDIT_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      );
      const state = await windowState(FOLDER);
      const [first = [], second = []] = await editorGroups(FOLDER);
      deepStrictEqual(
        {
          authority,
          beside,
          buttons: dialog.buttons,
          primary,
          remoteName: state.remoteName,
          title: withoutAdministratorMark(await windowTitle(FOLDER)),
          first: first.map(entry => entry.label),
          second: second.map(entry =>
            entry.label.startsWith('dev-containers-attempt-'),
          ),
          dialog: await dialogOf(FOLDER),
          shown: await notifications(FOLDER),
        },
        {
          authority: opened,
          beside: true,
          buttons: coreButtons([
            'Edit devcontainer.json in SSH',
            'More Actions...',
            'Retry',
          ]),
          primary: 'Retry',
          remoteName: 'ssh-remote',
          title: `[${FOLDER} [SSH: ${engineHost.alias}]]`,
          first: ['devcontainer'],
          second: [true],
          dialog: undefined,
          shown: [],
        },
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
      await engineHost
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=/home/engine/${FOLDER})`,
        )
        .catch(() => undefined);
    }
  });
  it('F-0410 AC-20 (c6022-ssh-disconnected): a failed build in an SSH window reads Edit devcontainer.json in SSH in its dialog and its More Actions... pick, the disconnected title drops the SSH bracket, and the remote menu offers Reopen Folder in SSH with the two Remote - SSH items and no Reopen Folder Locally', async () => {
    const engineHost = hostOf();
    await plantFailingFolder(
      engineHost,
      DISCONNECTED_FOLDER,
      'Ssh Disconnected',
    );
    await engineHost.open(DISCONNECTED_FOLDER);
    try {
      await windowReadsFolder(DISCONNECTED_FOLDER);
      await reopenStarted(DISCONNECTED_FOLDER);
      const dialog = await waitForDialog(
        DISCONNECTED_FOLDER,
        DIALOG_MILLISECONDS,
      );
      await answerDialog(DISCONNECTED_FOLDER, 'More Actions...');
      await waitForQuickPick(DISCONNECTED_FOLDER, 30_000);
      const pick = (await quickPickRows(DISCONNECTED_FOLDER)).map(
        entry => entry.label,
      );
      await pressEscape(DISCONNECTED_FOLDER);
      const title = withoutAdministratorMark(
        await windowTitle(DISCONNECTED_FOLDER),
      );
      inWindow(DISCONNECTED_FOLDER, 'workbench.action.remote.showMenu').catch(
        () => undefined,
      );
      await waitForQuickPick(DISCONNECTED_FOLDER, 30_000);
      const menu = (await quickPickRows(DISCONNECTED_FOLDER)).map(
        entry => entry.label,
      );
      await pressEscape(DISCONNECTED_FOLDER);
      deepStrictEqual(
        {
          buttons: dialog.buttons,
          editInSsh: pick.includes('Edit devcontainer.json in SSH'),
          editLocally: pick.includes('Edit devcontainer.json Locally'),
          title,
          reopenInSsh: menu.includes('Reopen Folder in SSH'),
          reopenLocally: menu.includes('Reopen Folder Locally'),
          connect: menu.includes('Connect to Host...'),
          connectCurrent: menu.includes('Connect Current Window to Host...'),
          wholeMenu: menu,
          wholePick: pick,
        },
        {
          buttons: coreButtons([
            'Edit devcontainer.json in SSH',
            'More Actions...',
            'Retry',
          ]),
          editInSsh: true,
          editLocally: false,
          title: `[${DISCONNECTED_FOLDER} [Dev Container]]`,
          reopenInSsh: true,
          reopenLocally: false,
          connect: true,
          connectCurrent: true,
          wholeMenu: [],
          wholePick: [],
        },
      );
    } finally {
      await closeWindow(DISCONNECTED_FOLDER).catch(() => undefined);
      await engineHost
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=/home/engine/${DISCONNECTED_FOLDER})`,
        )
        .catch(() => undefined);
    }
  });
});

/** The host folder whose window is reloaded with the host's daemon down. */
const DOWN_FOLDER = 'c5633-ssh-down';
const DOWN_CONFIGURATION = `/home/engine/${DOWN_FOLDER}/.devcontainer/devcontainer.json`;
/** How long the host's daemon may take to stop answering, or to answer again. */
const DAEMON_MILLISECONDS = 30_000;
/** How long the reloaded window may take to show the dialog of the failed resolve. */
const RESOLVE_DIALOG_MILLISECONDS = 120_000;
/** The socket the host's `docker` reaches its daemon by, and where it is put while the daemon does not answer. */
const SOCKET = '/var/run/docker.sock';
const SOCKET_AWAY = `${SOCKET}.off`;

describe('A dev container window opened from SSH whose host daemon no longer answers (card #5633)', function () {
  this.timeout(1_200_000);
  const hostOf = engineHostOfDescribe();

  it('F-0202 AC-63 (c5633-ssh-down): a reload with the host’s daemon not answering shows the dialog with Edit devcontainer.json in SSH, its More Actions... pick and the indicator name the host, and Edit reopens the folder on the host with the configuration and the failed attempt’s log', async () => {
    const engineHost = hostOf();
    const {container} = engineHost.engine;
    /** Whether the host's `docker` reaches its daemon. */
    function answers(): Promise<boolean> {
      return ownEngineDocker('exec', container, 'docker', 'version').then(
        () => true,
        () => false,
      );
    }
    await engineHost.inHost(
      'sh',
      '-c',
      `mkdir -p /home/engine/${DOWN_FOLDER}/.devcontainer && printf '%s' '${JSON.stringify(
        {
          name: 'Ssh Down',
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: [...runLabelArguments()],
        },
      )}' > ${DOWN_CONFIGURATION}`,
    );
    await engineHost.open(DOWN_FOLDER);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(DOWN_FOLDER, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        WINDOW_READS_FOLDER_MILLISECONDS,
      );
      await reopenStarted(DOWN_FOLDER);
      await waitFor(
        `window ${DOWN_FOLDER} to connect to its container`,
        () => containerConnectionHeld(DOWN_FOLDER),
        300_000,
      );
      const connected = withoutAdministratorMark(
        await windowTitle(DOWN_FOLDER),
      );
      // The daemon stays up and its socket goes: the host's docker then says what it says of a daemon that is not running,
      // and sshd and the window's connection stay. (Killing dockerd ends the host's container, which has no other init.)
      await ownEngineDocker('exec', container, 'mv', SOCKET, SOCKET_AWAY);
      await waitFor(
        'the host’s daemon to stop answering',
        async () => !(await answers()),
        DAEMON_MILLISECONDS,
      );
      void inWindow(DOWN_FOLDER, 'workbench.action.reloadWindow').catch(
        () => undefined,
      );
      const dialog = await waitForDialog(
        DOWN_FOLDER,
        RESOLVE_DIALOG_MILLISECONDS,
      );
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: dialog.buttons,
        primary: await primaryButtonOf(DOWN_FOLDER),
        indicator: (await statusItem(DOWN_FOLDER, 'status.host')).text,
      };
      await answerDialog(DOWN_FOLDER, 'More Actions...');
      const pick = await waitForQuickPick(DOWN_FOLDER, 30_000);
      const indicatorAfterMore = (await statusItem(DOWN_FOLDER, 'status.host'))
        .text;
      await chooseQuickPickRow(DOWN_FOLDER, 'Edit devcontainer.json in SSH');
      await waitFor(
        `window ${DOWN_FOLDER} to show the configuration`,
        async () => (await activeEditorOf(DOWN_FOLDER)) === DOWN_CONFIGURATION,
        EDIT_MILLISECONDS,
      );
      // A value, not a throw: the one comparison then shows the groups even when the log never comes beside it.
      const beside = await waitFor(
        `window ${DOWN_FOLDER} to show the configuration beside the attempt’s log`,
        async () => (await editorGroups(DOWN_FOLDER)).length === 2,
        EDIT_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      );
      const [first = [], second = []] = await editorGroups(DOWN_FOLDER);
      deepStrictEqual(
        {
          connected,
          shown,
          placeholder: pick.placeholder,
          items: pick.items,
          indicatorAfterMore,
          remoteName: (await windowState(DOWN_FOLDER)).remoteName,
          title: withoutAdministratorMark(await windowTitle(DOWN_FOLDER)),
          beside,
          first: first.map(entry => entry.label),
          second: second.map(entry =>
            entry.label.startsWith('dev-containers-attempt-'),
          ),
        },
        {
          connected: `[${DOWN_FOLDER} [Dev Container: Ssh Down @ ${engineHost.alias}]]`,
          shown: {
            message: '',
            details:
              'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.',
            buttons: coreButtons([
              'Edit devcontainer.json in SSH',
              'More Actions...',
              'Retry',
            ]),
            primary: 'Retry',
            indicator: 'Opening Remote...',
          },
          placeholder: 'Pick an action to help resolve the problem.',
          items: [
            'Reload Window',
            'Edit devcontainer.json in SSH',
            'Open Recent...',
            'Open Documentation',
          ],
          indicatorAfterMore: `Disconnected from Dev Container: Ssh Down @ ${engineHost.alias}`,
          remoteName: 'ssh-remote',
          title: `[${DOWN_FOLDER} [SSH: ${engineHost.alias}]]`,
          beside: true,
          first: ['devcontainer'],
          second: [true],
        },
      );
    } finally {
      await ownEngineDocker('exec', container, 'mv', SOCKET_AWAY, SOCKET).catch(
        () => undefined,
      );
      await waitFor(
        'the host’s daemon to answer again',
        answers,
        DAEMON_MILLISECONDS,
      ).catch(() => undefined);
      await closeWindow(DOWN_FOLDER).catch(() => undefined);
      await engineHost
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=/home/engine/${DOWN_FOLDER})`,
        )
        .catch(() => undefined);
    }
  });
});
