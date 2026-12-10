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
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  activeEditorOf,
  closeWindow,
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
  dialogOf,
  editorGroups,
  notifications,
  primaryButtonOf,
  waitForDialog,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';

/** The host folder whose build fails. */
const FOLDER = 'c5025-ssh-edit';
const CONFIGURATION = `/home/engine/${FOLDER}/.devcontainer/devcontainer.json`;
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The start of the reopen offer, which a plain remote window shows for a folder holding a configuration (the notification's own schemes include `vscode-remote`): it is not a notice of the failed build. */
const REOPEN_OFFER = 'Folder contains a Dev Container configuration file.';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;
/** How long the failed build may take to show its dialog. */
const DIALOG_MILLISECONDS = 300_000;
/** How long the reopen on the host may take to show the configuration and the log. */
const EDIT_MILLISECONDS = 120_000;

describe('A failed build from a window on an SSH host, with no Docker on this machine (card #5025)', function () {
  this.timeout(1_200_000);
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

  it('F-1302 AC-27 (c5025-ssh-edit): the failure dialog offers Edit devcontainer.json in SSH, More Actions... and Retry, and Edit reopens the folder on the host with the configuration and the build’s log, with no dialog or notification', async () => {
    const engineHost = host;
    if (engineHost === undefined) {
      throw new Error('the engine host did not start');
    }
    await engineHost.inHost(
      'sh',
      '-c',
      `mkdir -p /home/engine/${FOLDER}/.devcontainer && printf '%s' '${JSON.stringify(
        {
          name: 'Ssh Edit',
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: [...runLabelArguments(), '--no-such-flag'],
        },
      )}' > ${CONFIGURATION}`,
    );
    await engineHost.open(FOLDER);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(FOLDER, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        WINDOW_READS_FOLDER_MILLISECONDS,
      );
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
          shown: (await notifications(FOLDER)).filter(
            text => !text.startsWith(REOPEN_OFFER),
          ),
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
});
