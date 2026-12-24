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
  ownEngineDocker,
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
  windowState,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  paletteRows,
  quickPickFacts,
  rowContextMenu,
  statusItem,
  statusItemText,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {VIEW, rowsWhen} from '../windows/dev-containers-view.ts';
import {
  freeVscodeVolume,
  localVolumeCreation,
  vscodeMountOf,
  vscodeVolumeOn,
} from '../windows/vscode-volume.ts';
import {hostLines, reopenEntries, wholeIndicatorMenu} from './host-clone.ts';

const execFileAsync = promisify(execFile);

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The window of the first row, and the folder of the host it opens. */
const NAME = 'c5613-reopen-ssh';

/** The start of the notification a window on a folder with a configuration shows when it is not in the container. */
const LISTINGS = 'c5614-ssh-listings';
const UNREACHABLE = 'c5614-ssh-unreachable';
const KEEP_RUNNING = 'c5614-ssh-keep-running';
const SSH_TAIL = 'c5812-ssh-tail';
const SSH_TAIL_NONAME = 'c5812-ssh-noname';
const SSH_MENU = 'c5812-ssh-menu';
const OTHER_DAEMON = 'c6091-remote-ssh-daemon';
const CONTAINER_NAME = 'Reopen In Ssh';

/** A configuration name short enough that core's 40-character cut of the indicator leaves the tail whole. */
const SHORT_NAME = 'Ssh Tail';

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
   * Opens window `name` on the folder of the host with `extra` added to its configuration, then reopens it in the container
   * and waits for the container.
   */
  async function containerWindow(
    name: string,
    extra: Record<string, unknown>,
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
    };
    for (const [file, content] of Object.entries(files)) {
      await engineHost().inHost(
        'sh',
        '-c',
        `printf '%s' '${content}' > ${file}`,
      );
    }
    await engineHost().open(name);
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

  /** The states the host's engine gives the containers of window `name`'s folder. */
  function statesOf(name: string): Promise<string[]> {
    return hostLines(
      engineHost(),
      'ps',
      '-a',
      '--filter',
      `label=devcontainer.local_folder=${folderOf(name)}`,
      '--format',
      '{{.State}}',
    );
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

  /**
   * Opens window `name` as a container window with `extra` in its configuration, and reads what it shows once its
   * indicator says `tail`: the indicator's text, aria-label and hover, and the window's title.
   */
  async function identityOf(
    name: string,
    extra: Record<string, unknown>,
    tail: string,
  ) {
    await containerWindow(name, extra);
    const text = await statusItemText(name, 'status.host', tail, 60_000);
    const indicator = await statusItem(name, 'status.host');
    return {
      text,
      ariaLabel: indicator.ariaLabel,
      hover: indicator.hover,
      title: withoutAdministratorMark(await windowTitle(name)),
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

  it("F-0406 AC-19 (c5614-ssh-unreachable): with the SSH host unreachable the command reloads the window into the SSH window shape, with no notice of ours and no dialog, and the window settles on core's Disconnected from SSH status", async () => {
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
      await execFileAsync('docker', ['unpause', engineHost().engine.container]);
      await waitFor(
        'the host’s container to be Exited',
        async () =>
          (await statesOf(UNREACHABLE)).every(each => each === 'exited'),
        30_000,
      );
    } finally {
      await execFileAsync('docker', [
        'unpause',
        engineHost().engine.container,
      ]).catch(() => undefined);
      await clearAway(UNREACHABLE);
    }
  });

  it('F-0406 AC-37 (c5614-ssh-none): with shutdownAction none the command reloads the window into the SSH window as in AC-4', async () => {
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
      const title = withoutAdministratorMark(await windowTitle(KEEP_RUNNING));
      await new Promise(resolve => setTimeout(resolve, 40_000));
      deepStrictEqual(
        [title, await statesOf(KEEP_RUNNING)],
        [`[${KEEP_RUNNING} [SSH: ${engineHost().alias}]]`, ['running']],
      );
    } finally {
      await clearAway(KEEP_RUNNING);
    }
  });

  it('F-0504 AC-19 (c5812-ssh-tail): a container window opened from an SSH window shows "Dev Container: <name> @ <alias>" in the title, the indicator’s text, its aria-label and its hover', async () => {
    const tail = `Dev Container: ${SHORT_NAME} @ ${engineHost().alias}`;
    try {
      deepStrictEqual(await identityOf(SSH_TAIL, {name: SHORT_NAME}, tail), {
        text: tail,
        ariaLabel: `remote  ${tail}`,
        hover: `Editing on ${tail}`,
        title: `[${SSH_TAIL} [${tail}]]`,
      });
    } finally {
      await clearAway(SSH_TAIL);
    }
  });

  it('F-0504 AC-19 (c5812-ssh-noname): with no name in the configuration the four read "Dev Container @ <alias>"', async () => {
    const tail = `Dev Container @ ${engineHost().alias}`;
    try {
      deepStrictEqual(
        await identityOf(SSH_TAIL_NONAME, {name: undefined}, tail),
        {
          text: tail,
          ariaLabel: `remote  ${tail}`,
          hover: `Editing on ${tail}`,
          title: `[${SSH_TAIL_NONAME} [${tail}]]`,
        },
      );
    } finally {
      await clearAway(SSH_TAIL_NONAME);
    }
  });

  // The Install section and the total are core's ([oss] src/vs/workbench/contrib/remote/browser/remoteIndicator.ts:745-763, Editor limitation #5811); the row reads our group.
  it('F-0504 AC-20 (c5812-ssh-menu): the remote indicator menu of that window lists our group as a local-origin window does, with Reopen Folder in SSH in place of Reopen Folder Locally, and Close Remote Connection last', async () => {
    await containerWindow(SSH_MENU, {});
    try {
      const every = await wholeIndicatorMenu(SSH_MENU);
      const first = every.indexOf('Open Container Configuration File');
      const last = every.indexOf('Reopen Folder in SSH');
      try {
        deepStrictEqual(
          {
            group: every.slice(first, last + 1),
            locally: every.includes('Reopen Folder Locally'),
            closing: every.at(-1),
          },
          {
            group: [
              'Open Container Configuration File',
              'New Dev Container...',
              'Attach to Running Container...',
              'Configure Container Features...',
              'Rebuild Container',
              'Reopen Folder in SSH',
            ],
            locally: false,
            closing: 'Close Remote Connection',
          },
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; every entry of the remote indicator's menu: ${JSON.stringify(every)}`,
          {cause: error},
        );
      }
    } finally {
      await clearAway(SSH_MENU);
    }
  });

  it('F-0419 AC-38 (c6091-remote-ssh-daemon): a dev container made from a window on the SSH host with the cache volume at its default, and the volume it mounts at /vscode, are on the host’s engine, and this machine’s engine gets no container and no new vscode volume', async () => {
    function hostDocker(...argv: string[]): Promise<string> {
      return engineHost().inHost('docker', ...argv);
    }
    // The run's own containers that mount a vscode volume, and the volume, go first on both engines, so that what the row reads
    // afterwards was created by it; the comparison holds that this succeeded.
    await freeVscodeVolume(
      ownEngineDocker,
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    );
    await freeVscodeVolume(hostDocker);
    const localBefore = await localVolumeCreation();
    const hostBefore = (await vscodeVolumeOn(hostDocker))
      ? 'present'
      : 'absent';
    await containerWindow(OTHER_DAEMON, {});
    try {
      deepStrictEqual(
        {
          before: {local: localBefore, host: hostBefore},
          hostMount: await vscodeMountOf(hostDocker, folderOf(OTHER_DAEMON)),
          hostVolume: await vscodeVolumeOn(hostDocker),
          localSame: (await localVolumeCreation()) === localBefore,
          localContainer:
            (await ownEngineDocker(
              'ps',
              '-aq',
              '--filter',
              `label=devcontainer.local_folder=${folderOf(OTHER_DAEMON)}`,
            )) !== '',
        },
        {
          before: {local: 'absent', host: 'absent'},
          hostMount: 'vscode-x',
          hostVolume: true,
          localSame: true,
          localContainer: false,
        },
      );
    } finally {
      await clearAway(OTHER_DAEMON);
    }
  });
});
