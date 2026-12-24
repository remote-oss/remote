/**
 * @fileoverview F-1007 AC-33, the two ways of creating a container in a volume (card #5941): Clone Repository in
 * Container Volume and New Dev Container each run the dotfiles block in full, with the clone and the marker in the remote
 * user's home.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepositories,
  startServedRepositories,
  startServedRepository,
} from '../windows/broken-repository.ts';
import {closeStrayWindows} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  startInWindow,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';
import {
  chooseQuickPickRow,
  quickPickOf,
  typeInQuickPick,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  clearSettings,
  endedSince,
  imageWith,
  installsIn,
  logMark,
  mentions,
  REPOSITORIES,
  runIn,
  setting,
} from '../containers/dotfiles-support.ts';
import {
  containersWith,
  reloadedName,
  removeContainers,
  removeVolume,
} from './volume-docker.ts';
import {clonedVolumes, removeClone, startClone} from './volume-clones.ts';

/** The volume the New Dev Container row makes. */
const NEW_VOLUME = 'c5941-new';

/** The marker files under the homes of the container `containerId`, as the paths the block wrote them at. */
async function markersIn(containerId: string): Promise<string[]> {
  const found = await runIn(
    containerId,
    'ls -d /root/.devcontainer/.dotfilesMarker /home/*/.devcontainer/.dotfilesMarker 2>/dev/null; true',
  );
  return found.split('\n').filter(line => line !== '');
}

/** What the block did in the container `containerId`: where it cloned, the markers it wrote and the installs it ran. */
async function blockIn(
  containerId: string,
  log: readonly string[],
): Promise<{cloned: boolean; markers: number; installs: number}> {
  await waitFor(
    'the dotfiles marker',
    async () => (await markersIn(containerId)).length > 0,
    120_000,
  ).catch(() => undefined);
  return {
    cloned: mentions(log, "dotfiles'..."),
    markers: (await markersIn(containerId)).length,
    installs: await installsIn(containerId),
  };
}

/** The block in full: cloned, one marker written, the install script run once. */
const FULL = {cloned: true, markers: 1, installs: 1};

describe('the dotfiles block on the volume entry points (card #5941, F-1007 AC-33)', function () {
  this.timeout(1_800_000);
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-volume', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
  });

  beforeEach(async () => {
    await closeStrayWindows();
    await removeContainers(NEW_VOLUME);
    await removeVolume(NEW_VOLUME);
  });

  afterEach(async () => {
    await clearSettings();
  });

  after(async () => {
    await removeContainers(NEW_VOLUME);
    await removeVolume(NEW_VOLUME);
    await served.stop();
  });

  it('F-1007 AC-33 (c5941-clone-volume): Clone Repository in Container Volume runs the whole block, with the clone and the marker in the remote user’s home', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const name = 'c5941-clone';
    const repository = await startServedRepository(name, name, {
      '.devcontainer/devcontainer.json': `${JSON.stringify({image})}\n`,
    });
    try {
      await removeClone(repository.url);
      const mark = logMark();
      await startClone(repository.url);
      await connectedToContainer(name, 900_000);
      const volume = String(
        (await clonedVolumes(repository.url))[0]?.split(' ')[0],
      );
      const [containerId = ''] = await containersWith(
        `vsch.local.repository.volume=${volume}`,
      );
      const log = await endedSince(mark);
      const seen = await blockIn(containerId, log);
      await closeWindow(name);
      deepStrictEqual(seen, FULL);
    } finally {
      await removeClone(repository.url);
      await repository.stop();
    }
  });

  it('F-1007 AC-33 (c5941-new-dev-container): New Dev Container runs the whole block, with the clone and the marker in the remote user’s home', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const window = await emptyLocalWindow();
    await startInWindow(window, 'remote-containers.createDevContainer');
    await waitForQuickPick(window, 180_000);
    await chooseQuickPickRow(window, 'Alpine');
    await waitFor(
      'the name step',
      async () =>
        (await quickPickOf(window))?.placeholder === 'Dev container name',
      60_000,
    );
    await typeInQuickPick(window, NEW_VOLUME);
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    const mark = logMark();
    await chooseQuickPickRow(window, 'Create Dev Container');
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const [containerId = ''] = await containersWith(
      `vsch.local.repository.volume=${NEW_VOLUME}`,
    );
    const log = await endedSince(mark);
    const seen = await blockIn(containerId, log);
    await closeWindow(connected);
    deepStrictEqual(seen, FULL);
  });
});
