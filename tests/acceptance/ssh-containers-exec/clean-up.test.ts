/**
 * @fileoverview Clean Up in a dev container window whose container is on an SSH host that is also an engine (card
 * #4979): the command's first check runs on the host, with the host's Docker, so on a client with no Docker of its own
 * it lists the host's stopped dev containers and shows no Docker dialog of this machine.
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
  inWindow,
  reopenInContainer,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  allQuickPickRows,
  dialogOf,
  notifications,
  pressEscape,
  waitForOpenQuickPick,
} from '../windows/renderer.ts';

/** The host folder the window opens and reopens in its dev container. */
const FOLDER = 'c4979-clean-up';
/** The host folder the stopped dev container's label names, which Clean Up shows as its row. */
const STOPPED = 'c4979-stopped';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;

describe('Clean Up in a dev container window on an SSH host that is also an engine (card #4979)', function () {
  this.timeout(1_200_000);
  let host: SshEngineHost | undefined;
  let image = '';

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    image = variable('HARNESS_DEVCONTAINER_IMAGE');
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

  it('F-0905 AC-1, F-1302 BR-5 (c4979-clean-up-on-host-part): Clean Up Dev Containers in a dev container window on the host lists the host’s stopped dev container, with no Docker dialog of this machine', async () => {
    const engineHost = host;
    if (engineHost === undefined) {
      throw new Error('the engine host did not start');
    }
    await engineHost.inHost(
      'sh',
      '-c',
      `mkdir -p /home/engine/${FOLDER}/.devcontainer && printf '%s' '${JSON.stringify(
        {image, runArgs: runLabelArguments()},
      )}' > /home/engine/${FOLDER}/.devcontainer/devcontainer.json`,
    );
    await engineHost.inHost(
      'docker',
      'run',
      '-d',
      '--name',
      STOPPED,
      '--label',
      `devcontainer.local_folder=/home/engine/${STOPPED}`,
      ...runLabelArguments(),
      image,
      'sleep',
      '3600',
    );
    await engineHost.inHost('docker', 'stop', '-t', '0', STOPPED);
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
      await reopenInContainer(FOLDER, 900_000);
      const remoteName = (await windowState(FOLDER)).remoteName;
      await startInWindow(FOLDER, 'remote-containers.cleanUpDevContainers');
      await waitForOpenQuickPick(FOLDER, 60_000);
      const rows = (await allQuickPickRows(FOLDER)).map(each => each.label);
      const dialog = await dialogOf(FOLDER);
      const shown = await notifications(FOLDER);
      await pressEscape(FOLDER);
      deepStrictEqual(
        {remoteName, listed: rows.includes(STOPPED), dialog, shown},
        {
          remoteName: 'dev-container',
          listed: true,
          dialog: undefined,
          shown: [],
        },
        `the rows: ${JSON.stringify(rows)}`,
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
      await engineHost
        .inHost(
          'sh',
          '-c',
          `docker rm -f ${STOPPED} $(docker ps -aq --filter label=devcontainer.local_folder=/home/engine/${FOLDER})`,
        )
        .catch(() => undefined);
    }
  });
});
