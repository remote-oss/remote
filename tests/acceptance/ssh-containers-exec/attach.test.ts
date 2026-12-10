/**
 * @fileoverview Attach to Running Container... in a window on an SSH host that is also an engine (card #5040, F-0601
 * AC-25 and AC-69 case (c)): the picker lists the host's own running containers, the new window opens on the nested
 * authority `attached-container+<hex>@ssh-remote+<host>` and connects through the host's exec server, and a container
 * stopped after the picker showed gives the dialog that names the host.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch. The host is a
 * Linux container of the job's own engine.
 */

import {deepStrictEqual} from 'node:assert';
import {
  editorEngine,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {attachedAfter} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {shownLabel} from '../windows/platform-forms.ts';
import {
  closeWindow,
  openWindowNames,
  readUserSettings,
  runLabelArguments,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  allQuickPickRows,
  answerDialog,
  answerDialogAt,
  dialogReadingAt,
  pageAddresses,
  chooseQuickPickRow,
  statusItemText,
  windowTitle,
  waitForDialog,
  waitForDialogElsewhere,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.attachToRunningContainer';
const ATTACH = 'c0601-ssh-attach';
const STOPPED = 'c0601-ssh-stopped-part';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
/** The `Host` name the harness gives the SSH engine host. */
const HOST = 'engine-host';
/** The title form the launch gives the windows, which the row sets for itself and puts back. */
const TITLE_SETTING = 'window.title';

/** What the launch's user settings hold under `key`, or nothing when it holds none. */
function launchSetting(key: string): unknown {
  const text = readUserSettings();
  return text === undefined
    ? undefined
    : (JSON.parse(text) as Record<string, unknown>)[key];
}

describe('Attach to Running Container... in a window on an SSH host that is also an engine (card #5040)', function () {
  this.timeout(900_000);
  let host: SshEngineHost | undefined;
  /** The values the launch gave the two settings the file sets, which its `after` puts back for the files that follow. */
  let launchTemplate: unknown;
  let launchTitle: unknown;

  before(async () => {
    launchTemplate = launchSetting(SERVER_TEMPLATE);
    launchTitle = launchSetting(TITLE_SETTING);
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
    // The title form of the explorer launches: the remote name, which core makes the label, follows the root name.
    await setUserSetting(TITLE_SETTING, '[${rootName}]${remoteName}');
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, launchTemplate);
    await setUserSetting(TITLE_SETTING, launchTitle);
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /** Runs a container `name` on the host that does nothing, labelled so the run's clean-up removes it. */
  async function runOnHost(name: string): Promise<void> {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    await engineHost().holdsDevContainerImage();
    await engineHost().inHost(
      'docker',
      'run',
      '-d',
      '--name',
      name,
      ...runLabelArguments(),
      image,
      'sleep',
      'infinity',
    );
  }

  /** Opens the picker in window `window`, accepts the warning when it comes, and gives the picker's rows. */
  async function pickerRows(
    window: string,
    name: string,
  ): Promise<Array<{label: string; description: string}>> {
    await startInWindow(window, COMMAND);
    await waitForDialog(window, 60_000).then(
      () => answerDialog(window, 'Got It'),
      () => undefined,
    );
    await waitForQuickPick(window, 120_000);
    await waitFor(
      `the picker to list /${name}`,
      async () =>
        (await allQuickPickRows(window)).some(
          entry => entry.label === `/${name}`,
        ),
      120_000,
    );
    return (await allQuickPickRows(window)).map(entry => ({
      label: entry.label,
      description: entry.description,
    }));
  }

  it('F-0601 AC-25 (c0601-ssh-attach): a container of the host picked in an SSH window opens a new window on the nested authority over the host’s engine, labelled with the host, the SSH window left as it was, and the editor having no engine of its own', async () => {
    const name = runScopedName(ATTACH);
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    await runOnHost(name);
    await engineHost().open(ATTACH);
    let attached = '';
    try {
      const before = openWindowNames();
      const sshBefore = await windowState(ATTACH);
      let rows: Array<{label: string; description: string}> = [];
      // The window is told by its name and its fresh page: it has no folder.
      attached = await attachedAfter(async () => {
        rows = await pickerRows(ATTACH, name);
        await chooseQuickPickRow(ATTACH, `/${name}`);
      }, before);
      const state = await windowState(attached);
      const label = `Container ${image} (${name}) @ ${HOST}`;
      // Core updates the remote indicator a moment after the window connects: it is waited for. The indicator is cut at 40 characters, before the host, so the title (the full label) is read too.
      const indicator = await statusItemText(
        attached,
        'status.host',
        shownLabel(label),
        60_000,
      );
      let title = await windowTitle(attached);
      for (let wait = 0; wait < 100 && !title.includes(label); wait += 1) {
        await new Promise(resolve => setTimeout(resolve, 300));
        title = await windowTitle(attached);
      }
      const sshAfter = await windowState(ATTACH);
      deepStrictEqual(
        {
          pickerRow: rows
            .find(entry => entry.label === `/${name}`)
            ?.description.startsWith(`${image} `),
          remoteName: state.remoteName,
          titled: title.includes(label) ? true : title,
          indicator,
          sshWindow: {
            open: openWindowNames().includes(ATTACH),
            remoteName: sshAfter.remoteName,
            folders: sshAfter.folders,
          },
          editor: await editorEngine(),
        },
        {
          pickerRow: true,
          remoteName: 'attached-container',
          titled: true,
          indicator: shownLabel(label),
          sshWindow: {
            open: true,
            remoteName: sshBefore.remoteName,
            folders: sshBefore.folders,
          },
          editor: {dockerHost: null, dockerPrograms: []},
        },
      );
    } finally {
      if (attached !== '') {
        await closeWindow(attached).catch(() => undefined);
      }
      await closeWindow(ATTACH).catch(() => undefined);
      await engineHost()
        .inHost('docker', 'rm', '-f', name)
        .catch(() => undefined);
    }
  });

  it('F-0601 AC-69 (c0601-ssh-stopped-part): in case (c), a container of the host stopped after the picker showed, then picked, gives the dialog whose detail names the host', async () => {
    const name = runScopedName(STOPPED);
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    await runOnHost(name);
    await engineHost().open(STOPPED);
    let attached = '';
    try {
      const earlierPages = await pageAddresses();
      const before = openWindowNames();
      await pickerRows(STOPPED, name);
      await engineHost().inHost('docker', 'stop', '-t', '0', name);
      await chooseQuickPickRow(STOPPED, `/${name}`);
      // A window that fails to attach has no agent to name it by: its dialog is read at the page the wait finds.
      const shown = await waitForDialogElsewhere(
        STOPPED,
        240_000,
        earlierPages,
      );
      attached = openWindowNames().find(each => !before.includes(each)) ?? '';
      const reading = await dialogReadingAt(shown.address);
      await answerDialogAt(shown.address, 'Close Remote');
      deepStrictEqual(
        [reading?.message, reading?.details].join(' ').trim(),
        `Cannot attach to the container ${image} (${name}) @ ${HOST}, it is not running.`,
      );
    } finally {
      if (attached !== '') {
        await closeWindow(attached).catch(() => undefined);
      }
      await closeWindow(STOPPED).catch(() => undefined);
      await engineHost()
        .inHost('docker', 'rm', '-f', name)
        .catch(() => undefined);
    }
  });
});
