/**
 * @fileoverview The dotfiles block of a fresh container (card #5713, F-1007): the three `dotfiles.*` settings of the
 * user reach the dev container CLI's own step, which clones the repository served from a `git daemon` container of the
 * run, discovers and runs its install script or links its dotfiles, and writes its marker. The rows read the
 * container's files and the Dev Containers log, and the windows for the notices the block must not raise.
 */

import {deepStrictEqual} from 'node:assert';
import {reloaded} from '../windows/connected-windows.ts';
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
  dotfilesLines,
  mentions,
  NO_NOTICES,
  noticesOf,
  ORDER_FILE,
  REPOSITORIES,
  runIn,
  stopContainer,
  setting,
} from './dotfiles-support.ts';

/** The lines of `order`, the steps that ran in the container in the order they ran. */
async function orderIn(containerId: string): Promise<string[]> {
  return ((await fileIn(containerId, ORDER_FILE)) ?? '')
    .split('\n')
    .filter(line => line !== '');
}

describe('the dotfiles block of a fresh container (card #5713, F-1007)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-dotfiles', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
  });

  afterEach(clearSettings);

  after(async () => {
    await served.stop();
  });

  /** Connects a container of `name` on the image with `git`, with `configuration` over it, after the repository `repository` is set. */
  async function connected(
    name: string,
    repository: string,
    configuration: Readonly<Record<string, unknown>> = {},
  ): ReturnType<typeof windows.connected> {
    await setting('dotfiles.repository', served.urlOf(repository));
    return windows.connected(name, {image, name: 'Dotfiles', ...configuration});
  }

  it('F-1007 AC-1, AC-2, AC-21, AC-29, AC-34 (c5713-block): a fresh container clones the repository into ~/dotfiles after postCreateCommand, runs its install script, and writes the marker; the second block reports the marker before postStartCommand, and a reload, and a stopped container that is reopened, clone and install nothing again', async () => {
    const configuration = {
      postCreateCommand: `echo postCreate >> ${ORDER_FILE}; echo c1007-postcreate-output`,
      postStartCommand: `echo postStart >> ${ORDER_FILE}; echo c1007-poststart-output`,
      postAttachCommand: `echo postAttach >> ${ORDER_FILE}`,
    };
    const {window, containerId, log} = await connected(
      'c5713-block',
      'basic',
      configuration,
    );
    const markerAt = log.findIndex(line =>
      line.includes('dotfiles marker found'),
    );
    const postCreateAt = log.findIndex(line =>
      line.includes('c1007-postcreate-output'),
    );
    const first = {
      order: await orderIn(containerId),
      postCreateBeforeClone:
        postCreateAt >= 0 &&
        postCreateAt <
          log.findIndex(line => line.includes("Cloning into '/root/dotfiles'")),
      cloned: mentions(log, "Cloning into '/root/dotfiles'"),
      directory: mentions(log, 'Setting current directory to /root/dotfiles'),
      output: mentions(log, 'c1007 install in /root/dotfiles as root'),
      markerFirst:
        markerAt >= 0 &&
        markerAt <
          log.findIndex(line => line.includes('c1007-poststart-output')),
      marker: (await fileIn(containerId, `/root/${MARKER}`)) !== undefined,
      notices: await noticesOf(window),
    };
    const mark = logMark();
    await reloaded(window);
    const second = await endedSince(mark);
    const afterReload = await orderIn(containerId);
    await windows.closeNow(window);
    await stopContainer(containerId);
    const reopened = await connected('c5713-block', 'basic', configuration);
    deepStrictEqual(
      [
        first,
        mentions(second, 'Cloning into'),
        afterReload,
        [
          mentions(reopened.log, 'Cloning into'),
          mentions(reopened.log, 'dotfiles marker found'),
          (await orderIn(reopened.containerId)).filter(
            step => step === 'install',
          ),
        ],
      ],
      [
        {
          order: ['postCreate', 'install', 'postStart', 'postAttach'],
          postCreateBeforeClone: true,
          cloned: true,
          directory: true,
          output: true,
          markerFirst: true,
          marker: true,
          notices: NO_NOTICES,
        },
        false,
        ['postCreate', 'install', 'postStart', 'postAttach', 'postAttach'],
        [false, true, ['install']],
      ],
    );
  });

  it('F-1007 AC-5 (c5713-links): with no install command, each top-level dotfile is linked into the home folder, replacing a file there, and files that are not dotfiles and folders are not', async () => {
    const withVimrc = await imageWith('git-vimrc', [
      'RUN apk add --no-cache git',
      'RUN echo old > /root/.vimrc',
    ]);
    const {containerId, log} = await connected('c5713-links', 'links', {
      image: withVimrc,
    });
    deepStrictEqual(
      [
        await runIn(
          containerId,
          'readlink /root/.aliases; readlink /root/.vimrc; [ -e /root/notes.txt ] && echo notes; [ -e /root/folder ] && echo folder; true',
        ),
        mentions(log, 'Linking dotfiles'),
      ],
      ['/root/dotfiles/.aliases\n/root/dotfiles/.vimrc', true],
    );
  });

  it('F-1007 AC-6 (c5713-nonexec): an install script without the executable bit is made executable and runs, and the log says so before it runs', async () => {
    const {log} = await connected('c5713-nonexec', 'nonexec');
    deepStrictEqual(
      [
        mentions(log, 'Setting ~/dotfiles/install.sh as executable'),
        log.findIndex(line => line.includes('as executable')) <
          log.findIndex(line => line.includes('c1007 nonexec ran')),
      ],
      [true, true],
      dotfilesLines(log),
    );
  });

  it('F-1007 AC-7 (c5713-names): of bootstrap, setup.sh and setup only bootstrap runs, and a repository with only script/bootstrap runs that', async () => {
    const names = await connected('c5713-names', 'names');
    const namesOrder = await orderIn(names.containerId);
    await windows.closeNow(names.window);
    const scripted = await connected('c5713-script-only', 'script-only');
    deepStrictEqual(
      [namesOrder, await orderIn(scripted.containerId)],
      [['bootstrap'], ['script/bootstrap']],
    );
  });

  it('F-1007 AC-8 (c5713-empty): an empty repository connects, the log ends the block saying no dotfiles were found, and the marker is written', async () => {
    const {window, containerId, log} = await connected('c5713-empty', 'empty');
    deepStrictEqual(
      [
        mentions(log, 'No dotfiles found'),
        (await fileIn(containerId, `/root/${MARKER}`)) !== undefined,
        await noticesOf(window),
      ],
      [true, true, NO_NOTICES],
    );
  });

  it('F-1007 AC-9 (c5713-target): with a target path the clone and the script’s working directory follow it, the marker stays, no ~/dotfiles is made and missing parents are created', async () => {
    await setting('dotfiles.targetPath', '~/nested/dots');
    const {containerId, log} = await connected('c5713-target', 'basic');
    deepStrictEqual(
      [
        await runIn(
          containerId,
          '[ -d /root/nested/dots/.git ] && echo cloned; [ -e /root/dotfiles ] && echo default; [ -e /root/.devcontainer/.dotfilesMarker ] && echo marker; true',
        ),
        mentions(log, 'c1007 install in /root/nested/dots as root'),
      ],
      ['cloned\nmarker', true],
    );
  });

  it('F-1007 AC-41 (c5713-target-literal): a target path with a semicolon, a dollar sign, a space or a backquote is one folder name: only a leading ~/ is expanded and nothing of it runs', async () => {
    await setting('dotfiles.targetPath', '~/dot;touch ~/x $HOME');
    const named = await connected('c5713-target-literal', 'basic');
    const first = await runIn(
      named.containerId,
      "[ -d '/root/dot;touch ~/x $HOME/.git' ] && echo cloned; [ -e /root/x ] && echo ran; true",
    );
    await windows.closeNow(named.window);
    await setting('dotfiles.targetPath', '~/dot`touch ~/y`');
    const quoted = await connected('c5713-target-backquote', 'basic');
    deepStrictEqual(
      [
        first,
        await runIn(
          quoted.containerId,
          "[ -d '/root/dot`touch ~/y`/.git' ] && echo cloned; [ -e /root/y ] && echo ran; true",
        ),
      ],
      ['cloned', 'cloned'],
    );
  });

  it('F-1007 AC-10 (c5713-explicit): with dotfiles.installCommand set, that command runs and the discovered install.sh does not', async () => {
    await setting('dotfiles.installCommand', 'make-setup');
    const {containerId, log} = await connected('c5713-explicit', 'explicit');
    deepStrictEqual(
      [
        await orderIn(containerId),
        mentions(log, 'Setting current directory to ~/dotfiles'),
        mentions(log, 'Setting current directory to /root/dotfiles'),
      ],
      [['make-setup'], true, false],
    );
  });

  it('F-1007 AC-12 (c5713-remote-env): a remoteEnv entry is in the install script’s environment, and wins over the same name in containerEnv', async () => {
    const {containerId} = await connected('c5713-remote-env', 'environment', {
      remoteEnv: {C1007_VARIABLE: 'from remoteEnv'},
      containerEnv: {C1007_VARIABLE: 'from containerEnv'},
    });
    deepStrictEqual(
      await runIn(containerId, 'grep C1007_VARIABLE /root/c1007-environment'),
      'C1007_VARIABLE=from remoteEnv',
    );
  });

  it('F-1007 AC-38, AC-40 (c5713-off): an empty repository or one of a single space writes no marker and logs nothing of the block; an empty install command, and an empty target path, each count as unset', async () => {
    await setting('dotfiles.repository', '');
    const empty = await windows.connected('c5713-off-empty', {image});
    const emptyMade = await runIn(
      empty.containerId,
      '[ -e /root/.devcontainer/.dotfilesMarker ] && echo made; true',
    );
    await windows.closeNow(empty.window);
    await setting('dotfiles.repository', ' ');
    const space = await windows.connected('c5713-off-space', {image});
    const spaceMade = await runIn(
      space.containerId,
      '[ -e /root/.devcontainer/.dotfilesMarker ] && echo made; true',
    );
    await windows.closeNow(space.window);
    await setting('dotfiles.installCommand', '');
    const noCommand = await connected('c5713-off-command', 'basic');
    const commandOrder = await orderIn(noCommand.containerId);
    await windows.closeNow(noCommand.window);
    await setting('dotfiles.installCommand', undefined);
    await setting('dotfiles.targetPath', '');
    const noPath = await connected('c5713-off-path', 'basic');
    deepStrictEqual(
      [
        [empty, space].map(each => [
          mentions(each.log, 'dotfiles'),
          mentions(each.log, 'Cloning into'),
        ]),
        [emptyMade, spaceMade],
        [
          commandOrder,
          mentions(noCommand.log, "Cloning into '/root/dotfiles'"),
        ],
        [
          await orderIn(noPath.containerId),
          mentions(noPath.log, "Cloning into '/root/dotfiles'"),
        ],
      ],
      [
        [
          [false, false],
          [false, false],
        ],
        ['', ''],
        [['install'], true],
        [['install'], true],
      ],
    );
  });
});
