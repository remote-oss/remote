/**
 * @fileoverview Reopen Folder in SSH in the window of a container that a window on an SSH host opened (cards #5613 and
 * #5614, F-0406 AC-4, AC-15, AC-19, AC-37): the palette, the remote indicator menu and the active row's menu list it
 * and not Reopen Folder Locally, and running it reloads the same window into the plain SSH window of the folder, with
 * the reopen notification back and no trust dialog; with the host unreachable the window settles on core's
 * Disconnected status, and a configuration that keeps its container running changes nothing of the reload.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  inWindow,
  openWindowNames,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  paletteRows,
  quickPickFacts,
  rowContextMenu,
  statusItemText,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {VIEW, rowsWhen} from '../windows/dev-containers-view.ts';
import {reopenEntries, wholeIndicatorMenu} from './host-clone.ts';

const execFileAsync = promisify(execFile);

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The window of the first row, and the folder of the host it opens. */
const NAME = 'c5613-reopen-ssh';

/** The start of the notification a window on a folder with a configuration shows when it is not in the container. */
const LISTINGS = 'c5614-ssh-listings';
const UNREACHABLE = 'c5614-ssh-unreachable';
const WORKSPACE = 'c5614-ssh-workspace';
const KEEP_RUNNING = 'c5614-ssh-keep-running';
const CONTAINER_NAME = 'Reopen In Ssh';

/** The start of the notification a workspace window shows when it is not in the container. */
const REOPEN_NOTIFICATION_WORKSPACE =
  'Workspace contains a Dev Container configuration file.';

const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

describe('Reopen Folder in SSH from a container opened from a window on an SSH host (card #5613)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /** The host folder of window `name`. */
  function folderOf(name: string): string {
    return `/home/engine/${name}`;
  }

  /**
   * Opens window `name` on the folder of the host with `extra` added to its configuration and, for a workspace, the
   * workspace file written beside it, then reopens it in the container and waits for the container.
   */
  async function containerWindow(
    name: string,
    extra: Record<string, unknown>,
    workspace = false,
  ): Promise<void> {
    const folder = folderOf(name);
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    const files = {
      [`${folder}/.devcontainer/devcontainer.json`]: JSON.stringify({
        name: CONTAINER_NAME,
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
        ...extra,
      }),
      ...(workspace
        ? {[`${folder}/w.code-workspace`]: '{"folders":[{"path":"."}]}'}
        : {}),
    };
    for (const [file, content] of Object.entries(files)) {
      await engineHost().inHost(
        'sh',
        '-c',
        `printf '%s' '${content}' > ${file}`,
      );
    }
    if (workspace) {
      await inWindow(
        'local',
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+${engineHost().alias}${folder}/w.code-workspace`,
      );
      await waitFor(
        `window ${name} to activate its agent`,
        () => windowEvents(name).some(each => each.event === 'activated'),
        240_000,
      );
    } else {
      await engineHost().open(name);
    }
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(name, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      240_000,
    );
    await startInWindow(name, 'remote-containers.reopenInContainer');
    try {
      await connectedToContainer(name, 900_000);
    } catch (error) {
      throw new Error(
        `${String(error)}; the window shows the quick pick ${JSON.stringify(await quickPickFacts(name).catch(() => undefined))} and the notifications ${JSON.stringify(await notificationCentre(name).catch(() => []))}`,
        {cause: error},
      );
    }
  }

  /** Runs Reopen Folder in SSH in window `name` and waits for the window to be an SSH window. */
  async function reopenInSSH(name: string): Promise<void> {
    void inWindow(name, 'remote-containers.reopenInSSH').catch(() => undefined);
    await waitFor(
      'the window to be the SSH window of the folder',
      async () =>
        (await windowState(name).catch(() => undefined))?.remoteName ===
        'ssh-remote',
      300_000,
    );
  }

  /** The entries of `labels` that reopen the folder anywhere but in SSH. */
  function otherReopens(labels: string[]): string[] {
    return labels.filter(label => /Locally|in WSL|in Tunnel/.test(label));
  }

  /** Removes the containers of this run, the window and the folder of `name`. */
  async function clearAway(name: string): Promise<void> {
    await closeWindow(name).catch(() => undefined);
    await engineHost()
      .inHost(
        'sh',
        '-c',
        `docker rm -f $(docker ps -aq --filter label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}); rm -rf ${folderOf(name)}`,
      )
      .catch(() => undefined);
  }

  /** The reopen entries of the palette, the indicator menu and the active row's menu of window `name`. */
  async function listings(name: string): Promise<{
    palette: string[];
    indicator: string[];
    rowMenu: string[];
    every: string[];
  }> {
    const every = await wholeIndicatorMenu(name);
    await inWindow(name, 'workbench.view.remote');
    const rows = await rowsWhen(name, shown =>
      shown.some(each => each.label === name),
    );
    const active = rows.find(each => each.label === name);
    return {
      palette: reopenEntries(
        await paletteRows(name, 'Reopen Folder'),
        'Dev Containers: ',
      ),
      indicator: reopenEntries(every, ''),
      rowMenu: reopenEntries(
        await rowContextMenu(name, VIEW, active?.label ?? ''),
        '',
      ),
      every,
    };
  }

  it('F-0406 AC-4 (c5613-reopen-in-ssh): in a container window reached from an SSH window the palette and the remote indicator menu list Reopen Folder in SSH and not Reopen Folder Locally, and running it reloads the same window into the SSH window of the folder, with the reopen notification back and no trust dialog', async () => {
    await containerWindow(NAME, {});
    try {
      const palette = reopenEntries(
        await paletteRows(NAME, 'Reopen Folder'),
        'Dev Containers: ',
      );
      const everyIndicatorEntry = await wholeIndicatorMenu(NAME);
      const indicator = reopenEntries(everyIndicatorEntry, '');
      const windows = openWindowNames();
      await reopenInSSH(NAME);
      await waitFor(
        'the reopen notification',
        async () =>
          (await notificationCentre(NAME).catch(() => [])).some(each =>
            each.startsWith(REOPEN_NOTIFICATION),
          ),
        120_000,
      );
      try {
        deepStrictEqual(
          {
            palette,
            indicator,
            windows: openWindowNames(),
            title: withoutAdministratorMark(await windowTitle(NAME)),
            dialog: await dialogOf(NAME),
          },
          {
            palette: ['Dev Containers: Reopen Folder in SSH'],
            indicator: ['Reopen Folder in SSH'],
            windows,
            title: `[${NAME} [SSH: ${engineHost().alias}]]`,
            dialog: undefined,
          },
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; every entry of the remote indicator's menu: ${JSON.stringify(everyIndicatorEntry)}`,
          {cause: error},
        );
      }
    } finally {
      await clearAway(NAME);
    }
  });

  it("F-0406 AC-15 (c5614-ssh-listings): in a connected container-on-SSH window the palette filtered by Reopen Folder, the remote indicator menu and the active row's menu list Reopen Folder in SSH and none of Reopen Folder Locally, in WSL and in Tunnel", async () => {
    await containerWindow(LISTINGS, {});
    try {
      const shown = await listings(LISTINGS);
      try {
        deepStrictEqual(
          {
            palette: shown.palette,
            indicator: shown.indicator,
            rowMenu: shown.rowMenu,
            others: otherReopens([
              ...shown.palette,
              ...shown.indicator,
              ...shown.rowMenu,
            ]),
          },
          {
            palette: ['Dev Containers: Reopen Folder in SSH'],
            indicator: ['Reopen Folder in SSH'],
            rowMenu: ['Reopen Folder in SSH'],
            others: [],
          },
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; every entry of the remote indicator's menu: ${JSON.stringify(shown.every)}`,
          {cause: error},
        );
      }
    } finally {
      await clearAway(LISTINGS);
    }
  });

  it("F-0406 AC-19 (c5614-ssh-unreachable-part): with the SSH host unreachable the command reloads the window into the SSH window shape, with no notice of ours and no dialog, and the window settles on core's Disconnected from SSH status", async () => {
    await containerWindow(UNREACHABLE, {});
    try {
      await execFileAsync('docker', ['pause', engineHost().engine.container]);
      await reopenInSSH(UNREACHABLE);
      const status = await statusItemText(
        UNREACHABLE,
        'status.host',
        `Disconnected from SSH: ${engineHost().alias}`,
        120_000,
      );
      deepStrictEqual(
        {
          remoteName: (await windowState(UNREACHABLE).catch(() => undefined))
            ?.remoteName,
          status,
          notices: (
            await notificationCentre(UNREACHABLE).catch(() => [])
          ).filter(each => each.includes("'Reopen in SSH' not possible")),
          dialog: await dialogOf(UNREACHABLE),
        },
        {
          remoteName: 'ssh-remote',
          status: `Disconnected from SSH: ${engineHost().alias}`,
          notices: [],
          dialog: undefined,
        },
      );
    } finally {
      await execFileAsync('docker', [
        'unpause',
        engineHost().engine.container,
      ]).catch(() => undefined);
      await clearAway(UNREACHABLE);
    }
  });

  it('F-0406 AC-31 (c5614-ssh-workspace-part): from a workspace window the command reloads the same window as the workspace over SSH with the workspace file open and the workspace variant of the reopen notification', async () => {
    await containerWindow(WORKSPACE, {}, true);
    try {
      await reopenInSSH(WORKSPACE);
      try {
        await waitFor(
          'the workspace variant of the reopen notification',
          async () =>
            (await notificationCentre(WORKSPACE).catch(() => [])).some(each =>
              each.startsWith(REOPEN_NOTIFICATION_WORKSPACE),
            ),
          120_000,
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; the notifications are ${JSON.stringify(await notificationCentre(WORKSPACE).catch(() => []))}, the title is ${JSON.stringify(await windowTitle(WORKSPACE).catch(() => undefined))} and the state ${JSON.stringify(await windowState(WORKSPACE).catch(() => undefined))}`,
          {cause: error},
        );
      }
      deepStrictEqual(
        {
          title: withoutAdministratorMark(await windowTitle(WORKSPACE)),
          workspaceFile: (await windowState(WORKSPACE)).workspaceFile,
        },
        {
          title: `[w (Workspace) [SSH: ${engineHost().alias}]]`,
          workspaceFile: `vscode-remote://ssh-remote%2B${engineHost().alias}${folderOf(WORKSPACE)}/w.code-workspace`,
        },
      );
    } finally {
      await clearAway(WORKSPACE);
    }
  });

  it('F-0406 AC-37 (c5614-ssh-none-part): with shutdownAction none the command reloads the window into the SSH window as in AC-4', async () => {
    await containerWindow(KEEP_RUNNING, {shutdownAction: 'none'});
    try {
      await reopenInSSH(KEEP_RUNNING);
      await waitFor(
        'the reopen notification',
        async () =>
          (await notificationCentre(KEEP_RUNNING).catch(() => [])).some(each =>
            each.startsWith(REOPEN_NOTIFICATION),
          ),
        120_000,
      );
      deepStrictEqual(
        withoutAdministratorMark(await windowTitle(KEEP_RUNNING)),
        `[${KEEP_RUNNING} [SSH: ${engineHost().alias}]]`,
      );
    } finally {
      await clearAway(KEEP_RUNNING);
    }
  });
});
