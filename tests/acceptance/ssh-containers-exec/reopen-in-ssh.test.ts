/**
 * @fileoverview Reopen Folder in SSH in the window of a container that a window on an SSH host opened (card #5613,
 * F-0406 AC-4): the palette and the remote indicator menu list it and not Reopen Folder Locally, and running it reloads
 * the same window into the plain SSH window of the folder, with the reopen notification back and no trust dialog.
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
  closeWindow,
  connectedToContainer,
  inWindow,
  openWindowNames,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  paletteRows,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {reopenEntries, wholeIndicatorMenu} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The window, and the folder of the host it opens. */
const NAME = 'c5613-reopen-ssh';
const FOLDER = `/home/engine/${NAME}`;

/** The start of the notification a window on a folder with a configuration shows when it is not in the container. */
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

  it('F-0406 AC-4 (c5613-reopen-in-ssh): in a container window reached from an SSH window the palette and the remote indicator menu list Reopen Folder in SSH and not Reopen Folder Locally, and running it reloads the same window into the SSH window of the folder, with the reopen notification back and no trust dialog', async () => {
    const run = variable('HARNESS_RUN_ID');
    await engineHost().inHost('rm', '-rf', FOLDER);
    await engineHost().inHost('mkdir', '-p', `${FOLDER}/.devcontainer`);
    const configuration = JSON.stringify({
      name: 'Reopen In Ssh',
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
    });
    await engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '${configuration}' > ${FOLDER}/.devcontainer/devcontainer.json`,
    );
    await engineHost().open(NAME);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(NAME, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      await inWindow(NAME, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
      await connectedToContainer(NAME, 900_000);
      const palette = reopenEntries(
        await paletteRows(NAME, 'Reopen Folder'),
        'Dev Containers: ',
      );
      const everyIndicatorEntry = await wholeIndicatorMenu(NAME);
      const indicator = reopenEntries(everyIndicatorEntry, '');
      const windows = openWindowNames();
      void inWindow(NAME, 'remote-containers.reopenInSSH').catch(
        () => undefined,
      );
      await waitFor(
        'the window to be the SSH window of the folder',
        async () =>
          (await windowState(NAME).catch(() => undefined))?.remoteName ===
          'ssh-remote',
        300_000,
      );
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
      // The container is stopped by the window leaving it, as for Reopen Folder Locally: the run's label finds none running.
      await waitFor(
        'the container to stop',
        async () =>
          (
            await engineHost().inHost(
              'docker',
              'ps',
              '-q',
              '--filter',
              `label=remote-oss.acceptance.run=${run}`,
            )
          ).trim() === '',
        120_000,
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await engineHost()
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=remote-oss.acceptance.run=${run}); rm -rf ${FOLDER}`,
        )
        .catch(() => undefined);
    }
  });
});
