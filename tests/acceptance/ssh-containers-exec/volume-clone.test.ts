/**
 * @fileoverview The reopen commands of a dev container window that Clone Repository in Container Volume opened from a
 * window on an SSH host that is also an engine (card #5514, F-0406 AC-35): the folder lives only in a volume of the
 * host, so Reopen Folder in SSH is listed and Reopen Folder Locally is not, and running the first is refused with a
 * notice that has no buttons and no source, the window staying as it was.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepository,
  startServedRepository,
} from '../windows/broken-repository.ts';
import {VIEW, rowsWhen} from '../windows/dev-containers-view.ts';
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
import {startCloneIn} from '../windows/clone-start.ts';
import {
  notificationButtons,
  notificationCentre,
  notificationSources,
  paletteRows,
  rowContextMenu,
  statusItem,
  windowTitle,
} from '../windows/renderer.ts';
import {
  hostLines,
  ORIGIN,
  originWindow,
  removeHostClone,
  reopenEntries,
  wholeIndicatorMenu,
} from './host-clone.ts';

/** The repository the row serves, whose configuration builds on the run's own image. */
const REPOSITORY = 'c5514-ssh-clone';
const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** How long the clone, the build and the reload may take. */
const CLONE_MILLISECONDS = 900_000;

describe('The reopen commands of a volume clone made from a window on an SSH host (card #5514)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;
  let served: ServedRepository | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    served = await startServedRepository('ssh-volume-clone', REPOSITORY, {
      '.devcontainer/devcontainer.json': JSON.stringify({
        name: 'Ssh Volume Clone',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
      'README.md': 'cloned on the SSH host\n',
    });
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await served?.stop();
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  it('F-0406 AC-35 (c5514-ssh-clone): in the window of a volume clone made from an SSH window, the palette, the remote indicator menu and the row menu list Reopen Folder in SSH and not Reopen Folder Locally, and running Reopen Folder in SSH shows S010 with no buttons and no source and changes nothing', async () => {
    const url = served?.url ?? '';
    await originWindow(engineHost());
    try {
      await startCloneIn(ORIGIN, url);
      await connectedToContainer(REPOSITORY, CLONE_MILLISECONDS);
      await inWindow(REPOSITORY, 'workbench.view.remote');
      // The row is the clone's folder, which the repository's address names with its `.git`.
      const rows = await rowsWhen(REPOSITORY, shown =>
        shown.some(each => each.label.startsWith(REPOSITORY)),
      );
      const ownRow =
        rows.find(each => each.label.startsWith(REPOSITORY))?.label ??
        REPOSITORY;
      const palette = reopenEntries(
        await paletteRows(REPOSITORY, 'Reopen Folder'),
        'Dev Containers: ',
      );
      const everyIndicatorEntry = await wholeIndicatorMenu(REPOSITORY);
      const indicator = reopenEntries(everyIndicatorEntry, '');
      const everyRowEntry = await rowContextMenu(REPOSITORY, VIEW, ownRow);
      const rowMenu = reopenEntries(everyRowEntry, '');
      async function state(): Promise<unknown[]> {
        const hostItem = await statusItem(REPOSITORY, 'status.host');
        return [
          await windowTitle(REPOSITORY),
          [hostItem.text, hostItem.ariaLabel],
          await hostLines(
            engineHost(),
            'ps',
            '-q',
            '--filter',
            `label=vsch.local.repository=${url}`,
          ),
          openWindowNames(),
        ];
      }
      const before = await state();
      void inWindow(REPOSITORY, 'remote-containers.reopenInSSH').catch(
        () => undefined,
      );
      const text = "'Reopen in SSH' not possible in current context.";
      try {
        await waitFor(
          'the notice of Reopen in SSH',
          async () =>
            (await notificationCentre(REPOSITORY)).some(each =>
              each.includes(text),
            ),
          30_000,
        );
      } catch (caught) {
        throw new Error(
          `${caught instanceof Error ? caught.message : String(caught)}; the notifications are ${JSON.stringify(await notificationCentre(REPOSITORY))}, the window is ${JSON.stringify((await windowState(REPOSITORY)).remoteName)}, and the reads before the command were ${JSON.stringify({palette, indicator, rowMenu})}`,
          {cause: caught},
        );
      }
      await new Promise(resolve => setTimeout(resolve, 10_000));
      try {
        deepStrictEqual(
          {
            palette,
            indicator,
            rowMenu,
            notices: (await notificationCentre(REPOSITORY)).filter(each =>
              each.includes('not possible in current context'),
            ),
            buttons: await notificationButtons(REPOSITORY, text),
            sources: await notificationSources(REPOSITORY, text),
            after: await state(),
          },
          {
            palette: ['Dev Containers: Reopen Folder in SSH'],
            indicator: ['Reopen Folder in SSH'],
            rowMenu: ['Reopen Folder in SSH'],
            notices: [text],
            buttons: [],
            sources: [],
            after: before,
          },
        );
      } catch (error) {
        throw new Error(
          `${String(error)}; every entry of the remote indicator's menu: ${JSON.stringify(everyIndicatorEntry)}, of the row's menu: ${JSON.stringify(everyRowEntry)}`,
          {cause: error},
        );
      }
    } finally {
      await closeWindow(REPOSITORY).catch(() => undefined);
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(engineHost(), url);
    }
  });
});
