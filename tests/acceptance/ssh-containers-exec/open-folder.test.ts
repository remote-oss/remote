/**
 * @fileoverview Open Folder in Container from a window on an SSH host that is also an engine, with no Docker on this
 * machine (card #5025, F-1302 AC-10): on the window's own empty folder the template pick comes first, with no choice of
 * where the configuration goes, and the container is built and started by the host's engine, the window reloading in
 * place into it.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  takeFeatureScreen,
  takeOptionScreen,
} from '../windows/authoring-support.ts';
import {
  editorEngine,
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
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  acceptQuickPick,
  answerFolderDialog,
  detailedQuickPickRows,
  quickPickFacts,
  typeInQuickPick,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {runTemplatesReady} from '../windows/run-templates.ts';

/** The empty host folder the window opens and the command confirms. */
const FOLDER = 'c5025-ssh-open';
const HOST_FOLDER = `/home/engine/${FOLDER}`;
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the window on the host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;
/** How long the template pick may take to show: the catalogue is read first. */
const PICK_MILLISECONDS = 180_000;
/** How long the build, the start and the reload may take. */
const CONNECT_MILLISECONDS = 600_000;

describe('Open Folder in Container from a window on an SSH host, with no Docker on this machine (card #5025)', function () {
  this.timeout(1_200_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    await runTemplatesReady();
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

  it('F-1302 AC-10 (c5025-ssh-open): Open Folder in Container on the window’s own empty folder shows the template pick with no location pick, and the template’s container is built and started by the host’s engine, the window reloading in place into it', async () => {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    const engineHost: SshEngineHost = host;
    /** The ids of the host's containers made for the folder. */
    async function folderContainers(...status: string[]): Promise<number> {
      return (
        await engineHost.inHost(
          'docker',
          'ps',
          '-q',
          ...status,
          '--filter',
          `label=devcontainer.local_folder=${HOST_FOLDER}`,
        )
      )
        .split('\n')
        .filter(line => line !== '').length;
    }
    await engineHost.inHost('rm', '-rf', HOST_FOLDER);
    await engineHost.inHost('mkdir', '-p', HOST_FOLDER);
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
      await startInWindow(FOLDER, 'remote-containers.openFolder');
      await answerFolderDialog(FOLDER, HOST_FOLDER);
      await waitForQuickPick(FOLDER, PICK_MILLISECONDS);
      const firstPick = (await quickPickFacts(FOLDER))?.placeholder;
      await typeInQuickPick(
        FOLDER,
        `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/custom/mini`,
      );
      await waitFor(
        'the custom row',
        async () =>
          (await detailedQuickPickRows(FOLDER)).some(each =>
            each.label.startsWith("Use '"),
          ),
        10_000,
      );
      await acceptQuickPick(FOLDER);
      await takeOptionScreen(FOLDER, 'Greeting:');
      await takeFeatureScreen(FOLDER);
      await connectedToContainer(FOLDER, CONNECT_MILLISECONDS);
      const state = await windowState(FOLDER);
      deepStrictEqual(
        {
          firstPick,
          remoteName: state.remoteName,
          title: await windowTitle(FOLDER),
          configuration: await engineHost
            .inHost(
              'test',
              '-f',
              `${HOST_FOLDER}/.devcontainer/devcontainer.json`,
            )
            .then(
              () => true,
              () => false,
            ),
          running: await folderContainers(),
          editor: await editorEngine(),
        },
        {
          firstPick:
            'Select a container configuration template or enter a custom template id',
          remoteName: 'dev-container',
          title: `[${FOLDER} [Dev Container: Mini @ ${engineHost.alias}]]`,
          configuration: true,
          running: 1,
          editor: {dockerHost: null, dockerPrograms: []},
        },
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
      await engineHost
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=devcontainer.local_folder=${HOST_FOLDER})`,
        )
        .catch(() => undefined);
    }
  });
});
