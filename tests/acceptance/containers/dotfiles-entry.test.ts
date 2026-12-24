/**
 * @fileoverview F-1007 AC-33, the ways of creating a container other than Reopen in Container (card #5941): Open Folder
 * in Container and a Docker Compose configuration each run the dotfiles block in full, with the clone and the marker in
 * the remote user's home.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  composeFolder,
  openedCompose,
  removeComposeContainers,
  runLabels,
} from '../windows/compose-support.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {answerFolderDialog} from '../windows/renderer.ts';
import {
  clearSettings,
  endedSince,
  fileIn,
  imageWith,
  installsIn,
  logMark,
  MARKER,
  mentions,
  REPOSITORIES,
  setting,
} from './dotfiles-support.ts';

/** What the block did in the container `containerId`, as the log since `mark` and the container show it. */
async function blockIn(
  containerId: string,
  log: readonly string[],
): Promise<{cloned: boolean; marker: boolean; installs: number}> {
  // The block runs in the background of the connection, so the log's end of the lifecycle commands can come before its end.
  await waitFor(
    'the dotfiles marker',
    async () => (await fileIn(containerId, `/root/${MARKER}`)) !== undefined,
    120_000,
  ).catch(() => undefined);
  return {
    cloned: mentions(log, "Cloning into '/root/dotfiles'"),
    marker: (await fileIn(containerId, `/root/${MARKER}`)) !== undefined,
    installs: await installsIn(containerId),
  };
}

/** The block in full: cloned, the marker written, the install script run once. */
const FULL = {cloned: true, marker: true, installs: 1};

describe('the dotfiles block on the other ways of creating a container (card #5941, F-1007 AC-33)', function () {
  this.timeout(1_800_000);
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-entry', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
    await removeComposeContainers();
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-33 (c5941-open-folder): Open Folder in Container runs the whole block, with the clone and the marker in the remote user’s home', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const folder = devContainerFolder('c5941-open-folder', {image});
    const plain = path.join(variable('HARNESS_RUN_FOLDER'), 'c5941-plain');
    mkdirSync(plain, {recursive: true});
    const home = await openFolderWindow(plain);
    const mark = logMark();
    try {
      await startInWindow(home, 'remote-containers.openFolder');
      await answerFolderDialog(home, folder);
      const opened = path.basename(folder);
      await connectedToContainer(opened);
      const log = await endedSince(mark);
      const [containerId = ''] = await devContainersOf(folder);
      deepStrictEqual(await blockIn(containerId, log), FULL);
      await closeWindow(opened);
    } finally {
      await closeWindow(home).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-1007 AC-33 (c5941-compose): a Docker Compose configuration runs the whole block, with the clone and the marker in the remote user’s home', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const name = 'c5941-compose';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: [
        'services:',
        '  app:',
        `    image: ${image}`,
        '    command: sleep infinity',
        // A project's own network does not reach the daemon's address; the default bridge does.
        '    network_mode: bridge',
        '    volumes:',
        `      - "..:/workspaces/${name}"`,
        '    labels:',
        runLabels(),
        '',
      ].join('\n'),
    });
    const mark = logMark();
    const opened = await openedCompose(folder);
    try {
      const log = await endedSince(mark);
      deepStrictEqual(await blockIn(opened.containerId, log), FULL);
    } finally {
      await closeWindow(opened.name);
    }
  });
});
