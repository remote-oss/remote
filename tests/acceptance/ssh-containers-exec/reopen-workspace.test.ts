/**
 * @fileoverview Reopen in Container in a Remote - SSH window of a saved workspace, and the way back (card #5690,
 * F-0401 AC-16, F-0406 AC-31): the palette and the remote indicator menu list the command, running it reconnects the
 * same window to a container of the host's own engine, and Reopen Folder in SSH from it reloads the same window as the
 * workspace over SSH, with the workspace variant of the reopen notification.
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
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {
  notificationCentre,
  paletteRows,
  quickPickFacts,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {wholeIndicatorMenu} from './host-clone.ts';

const execFileAsync = promisify(execFile);

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The windows of the two rows, each named by the host folder of its workspace. */
const REOPEN = 'c5690-ssh-workspace-reopen';
const BACK = 'c5690-ssh-workspace-part';

/** The entries the palette and the remote indicator menu list for the command. */
const PALETTE_ENTRY = 'Dev Containers: Reopen in Container';
const INDICATOR_ENTRY = 'Reopen in Container';

/** The start of the notification a workspace window shows when it is not in the container. */
const REOPEN_NOTIFICATION_WORKSPACE =
  'Workspace contains a Dev Container configuration file.';

describe('Reopen in Container in a Remote - SSH window of a saved workspace (card #5690)', function () {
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
   * Opens window `name` on the saved workspace of two roots that the host folder of that name holds beside its
   * configuration, and waits until it reads its folder.
   */
  async function workspaceWindow(name: string): Promise<void> {
    const folder = folderOf(name);
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    await engineHost().inHost('mkdir', '-p', `${folder}/second`);
    const files = {
      [`${folder}/.devcontainer/devcontainer.json`]: JSON.stringify({
        name: 'Reopen Workspace In Ssh',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
      [`${folder}/w.code-workspace`]:
        '{"folders":[{"path":"."},{"path":"second"}]}',
    };
    for (const [file, content] of Object.entries(files)) {
      await engineHost().inHost(
        'sh',
        '-c',
        `printf '%s' '${content}' > ${file}`,
      );
    }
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
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(name, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      240_000,
    );
  }

  /** Runs Reopen in Container in window `name` and waits for the container. */
  async function reopenInContainer(name: string): Promise<void> {
    await startInWindow(name, 'remote-containers.reopenInContainer');
    try {
      await connectedToContainer(name, 900_000);
    } catch (error) {
      throw new Error(
        `${String(error)}; the window shows the quick pick ${JSON.stringify(await quickPickFacts(name).catch(() => undefined))}, the notifications ${JSON.stringify(await notificationCentre(name).catch(() => []))} and the state ${JSON.stringify(await windowState(name).catch(() => undefined))}`,
        {cause: error},
      );
    }
  }

  /** How many containers of the local engine, running or not, carry `label`: the host's own container does, so the row counts the change. */
  async function localContainers(label: string): Promise<number> {
    const {stdout} = await execFileAsync('docker', [
      'ps',
      '-aq',
      '--filter',
      `label=${label}`,
    ]);
    return stdout.split('\n').filter(each => each !== '').length;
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

  it('F-0401 AC-16 (c5690-ssh-workspace-reopen): in a Remote - SSH window of a saved workspace the palette and the remote indicator menu list Reopen in Container, and running it reconnects the same window to a container of the host’s engine, with the workspace and the host named in the title', async () => {
    await workspaceWindow(REOPEN);
    try {
      const palette = await paletteRows(REOPEN, 'Reopen in Container');
      const everyIndicatorEntry = await wholeIndicatorMenu(REOPEN);
      const label = `remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`;
      const localBefore = await localContainers(label);
      await reopenInContainer(REOPEN);
      const title = withoutAdministratorMark(await windowTitle(REOPEN));
      try {
        deepStrictEqual(
          {
            palette: palette.filter(each => each === PALETTE_ENTRY),
            indicator: everyIndicatorEntry.filter(
              each => each === INDICATOR_ENTRY,
            ),
            hostContainers: (
              await engineHost().inHost(
                'docker',
                'ps',
                '-q',
                '--filter',
                `label=${label}`,
              )
            )
              .split('\n')
              .filter(each => each !== '').length,
            localContainersAdded: (await localContainers(label)) - localBefore,
            workspaceInTitle: title.includes('(Workspace)'),
            hostInTitle: title.includes(engineHost().alias),
          },
          {
            palette: [PALETTE_ENTRY],
            indicator: [INDICATOR_ENTRY],
            hostContainers: 1,
            localContainersAdded: 0,
            workspaceInTitle: true,
            hostInTitle: true,
          },
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; the title is ${JSON.stringify(title)} and every entry of the remote indicator's menu: ${JSON.stringify(everyIndicatorEntry)}`,
          {cause: error},
        );
      }
    } finally {
      await clearAway(REOPEN);
    }
  });

  it('F-0406 AC-31 (c5690-ssh-workspace-part): from the container window of a workspace opened over SSH, Reopen Folder in SSH reloads the same window as the workspace over SSH with the workspace file open and the workspace variant of the reopen notification', async () => {
    await workspaceWindow(BACK);
    try {
      await reopenInContainer(BACK);
      void inWindow(BACK, 'remote-containers.reopenInSSH').catch(
        () => undefined,
      );
      await waitFor(
        'the window to be the SSH window of the workspace',
        async () =>
          (await windowState(BACK).catch(() => undefined))?.remoteName ===
          'ssh-remote',
        300_000,
      );
      try {
        await waitFor(
          'the workspace variant of the reopen notification',
          async () =>
            (await notificationCentre(BACK).catch(() => [])).some(each =>
              each.startsWith(REOPEN_NOTIFICATION_WORKSPACE),
            ),
          120_000,
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; the notifications are ${JSON.stringify(await notificationCentre(BACK).catch(() => []))}, the title is ${JSON.stringify(await windowTitle(BACK).catch(() => undefined))} and the state ${JSON.stringify(await windowState(BACK).catch(() => undefined))}`,
          {cause: error},
        );
      }
      deepStrictEqual(
        {
          title: withoutAdministratorMark(await windowTitle(BACK)),
          workspaceFile: (await windowState(BACK)).workspaceFile,
        },
        {
          title: `[w (Workspace) [SSH: ${engineHost().alias}]]`,
          workspaceFile: `vscode-remote://ssh-remote%2B${engineHost().alias}${folderOf(BACK)}/w.code-workspace`,
        },
      );
    } finally {
      await clearAway(BACK);
    }
  });
});
