/**
 * @fileoverview The dotfiles block through a rebuild, an attach and the two forms of the repository setting (card
 * #5713, F-1007): a rebuilt container runs the whole block again with a marker of its own, an attach does nothing of
 * it, and `<owner>/<repo>` clones the same repository as the full HTTPS URL, with that URL in the clone's configuration.
 */

import {deepStrictEqual} from 'node:assert';
import {folderOf} from '../windows/connected-windows.ts';
import {
  attachedWindow,
  docker,
  listingOnly,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLogSince,
  devContainersOf,
  editorProduct,
  reloadingCommand,
  windowNames,
} from '../windows/harness.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  clearSettings,
  dotfilesWindows,
  endedSince,
  fileIn,
  imageWith,
  logMark,
  MARKER,
  mentions,
  ORDER_FILE,
  REPOSITORIES,
  runIn,
  setting,
  SHORTHAND_REPOSITORY,
} from './dotfiles-support.ts';

/** The `install` lines of the order file of `containerId`: how many times the install script ran in that container. */
async function installsIn(containerId: string): Promise<number> {
  return ((await fileIn(containerId, ORDER_FILE)) ?? '')
    .split('\n')
    .filter(line => line === 'install').length;
}

describe('the dotfiles block through a rebuild, an attach and the repository forms (card #5713, F-1007)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';
  let redirected = '';

  before(async () => {
    served = await startServedRepositories('c1007-lifecycle', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
    // GitHub's address, for a container that has the daemon's: the clone's own configuration keeps the address it was given.
    const base = served
      .urlOf(SHORTHAND_REPOSITORY)
      .slice(0, -`${SHORTHAND_REPOSITORY}.git`.length);
    redirected = await imageWith('git-redirected', [
      'RUN apk add --no-cache git',
      `RUN git config --system url."${base}".insteadOf https://github.com/`,
    ]);
  });

  afterEach(async () => {
    await clearSettings();
    await setUserSetting('dev.containers.dockerPath', undefined);
    await removeGroup('c1007-dotfiles');
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-3 (c5713-rebuild): Rebuild Container and Rebuild Without Cache each make a new container that clones, installs and writes its own marker again', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const name = 'c5713-rebuild';
    const first = await windows.connected(name, {image, name: 'Dotfiles'});
    const seen = [first.containerId];
    const rebuilds: unknown[] = [
      {
        cloned: mentions(first.log, "Cloning into '/root/dotfiles'"),
        installs: await installsIn(first.containerId),
        marker:
          (await fileIn(first.containerId, `/root/${MARKER}`)) !== undefined,
      },
    ];
    for (const command of [
      'remote-containers.rebuildContainer',
      'remote-containers.rebuildContainerNoCache',
    ]) {
      const mark = logMark();
      await reloadingCommand(first.window, command);
      await connectedToContainer(first.window);
      const log = await endedSince(mark);
      const [rebuilt = ''] = await devContainersOf(folderOf(name));
      rebuilds.push({
        cloned: mentions(log, "Cloning into '/root/dotfiles'"),
        installs: await installsIn(rebuilt),
        marker: (await fileIn(rebuilt, `/root/${MARKER}`)) !== undefined,
        newContainer: !seen.includes(rebuilt),
      });
      seen.push(rebuilt);
    }
    const done = {cloned: true, installs: 1, marker: true};
    deepStrictEqual(rebuilds, [
      done,
      {...done, newContainer: true},
      {...done, newContainer: true},
    ]);
  });

  it('F-1007 AC-4 (c5713-attach): attaching to a running container with no marker does no dotfiles activity: no clone, no marker, no log line about the block', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const name = 'c5713-attach';
    await docker('rm', '-f', name).catch(() => undefined);
    const containerId = await started(name, 'c1007-dotfiles', image);
    // The attached window reads no user value of the setting, so the container's own machine settings name the repository
    // too: the file the connection reads before its background commands.
    const file = `/root/${editorProduct().serverDataFolderName}/data/Machine/settings.json`;
    await runIn(
      containerId,
      `mkdir -p "$(dirname ${file})" && printf '{"dotfiles.repository": "${served.urlOf('basic')}"}' > ${file}`,
    );
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(name, 'c1007-dotfiles'),
    );
    const mark = logMark();
    const before = windowNames();
    const window = await attachedWindow(name, before);
    try {
      // The block, if it ran, would run in the connection's background commands: give them their time.
      await new Promise(resolve => setTimeout(resolve, 20_000));
      const log = containersLogSince(mark);
      deepStrictEqual(
        {
          cloned: mentions(log, 'Cloning into'),
          blockLines: log.filter(line => /dotfiles/iu.test(line)),
          folder: await runIn(
            containerId,
            '[ -e /root/dotfiles ] && echo present || echo absent',
          ),
          marker: await fileIn(containerId, `/root/${MARKER}`),
        },
        {cloned: false, blockLines: [], folder: 'absent', marker: undefined},
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-1007 AC-11 (c5713-shorthand): <owner>/<repo> and the full HTTPS URL clone the same repository, and each clone names the full HTTPS URL', async () => {
    const full = `https://github.com/${SHORTHAND_REPOSITORY}.git`;
    const reads: unknown[] = [];
    for (const [name, repository] of [
      ['c5713-shorthand', SHORTHAND_REPOSITORY],
      ['c5713-full-url', full],
    ] as const) {
      await setting('dotfiles.repository', repository);
      const {window, containerId, log} = await windows.connected(name, {
        image: redirected,
        name: 'Dotfiles',
      });
      reads.push({
        cloned: mentions(log, "Cloning into '/root/dotfiles'"),
        url: await runIn(
          containerId,
          'git -C /root/dotfiles config --get remote.origin.url',
        ),
        files: await fileIn(containerId, '/root/dotfiles/.vimrc'),
      });
      await windows.closeNow(window);
    }
    const same = {cloned: true, url: full, files: 'basic vimrc\n'};
    deepStrictEqual(reads, [same, same]);
  });
});
