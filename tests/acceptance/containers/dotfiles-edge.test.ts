/**
 * @fileoverview The edges of the dotfiles block (card #5713, F-1007): a setting at a scope the block ignores, a clone
 * that fails, an install command that is not there, a target that exists, the container's own machine settings, an
 * image without `git`, a remote user that is not the image's, and a script that fails. The connection succeeds and
 * raises no notice in each.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {reloaded} from '../windows/connected-windows.ts';
import {devContainerFolder, editorProduct} from '../windows/harness.ts';
import {
  clearSettings,
  dotfilesWindows,
  endedSince,
  fileIn,
  imageWith,
  logMark,
  loggedSince,
  MARKER,
  dotfilesLines,
  mentions,
  NO_NOTICES,
  noticesOf,
  REPOSITORIES,
  runIn,
  setting,
} from './dotfiles-support.ts';

describe('the edges of the dotfiles block (card #5713, F-1007)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-edges', REPOSITORIES);
    image = await imageWith('git', ['RUN apk add --no-cache git']);
  });

  afterEach(clearSettings);

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-13 (c5713-workspace): dotfiles.repository set only in the folder’s settings is read as unset: no dotfiles line in the log, no marker and no target folder', async () => {
    const folder = devContainerFolder('c5713-workspace');
    mkdirSync(path.join(folder, '.vscode'), {recursive: true});
    writeFileSync(
      path.join(folder, '.vscode', 'settings.json'),
      JSON.stringify({'dotfiles.repository': served.urlOf('basic')}),
    );
    const {containerId, log} = await windows.connected('c5713-workspace', {
      image,
    });
    deepStrictEqual(
      [
        mentions(log, 'dotfiles'),
        await runIn(
          containerId,
          '[ -e /root/.devcontainer/.dotfilesMarker ] && echo marker; [ -e /root/dotfiles ] && echo target; true',
        ),
      ],
      [false, ''],
    );
  });

  it('F-1007 AC-14 (c5713-unreachable): a repository that cannot be cloned connects with no notice, leaves no target and a marker, and a later connection does not try again', async () => {
    await setting('dotfiles.repository', served.urlOf('missing'));
    const {window, containerId, log} = await windows.connected(
      'c5713-unreachable',
      {image},
    );
    const first = [
      mentions(log, "Cloning into '/root/dotfiles'"),
      await noticesOf(window),
      await runIn(
        containerId,
        '[ -e /root/dotfiles ] && echo target; [ -e /root/.devcontainer/.dotfilesMarker ] && echo marker; true',
      ),
    ];
    const mark = logMark();
    await reloaded(window);
    deepStrictEqual(
      [first, mentions(await endedSince(mark), 'Cloning into')],
      [[true, NO_NOTICES, 'marker'], false],
    );
  });

  it('F-1007 AC-15 (c5713-no-command): an install command that names no file connects silently, keeps the clone, and the log conveys that it could not be located and a non-zero exit code', async () => {
    await setting('dotfiles.repository', served.urlOf('explicit'));
    await setting('dotfiles.installCommand', 'nothere');
    const mark = logMark();
    const {window, containerId} = await windows.connected('c5713-no-command', {
      image,
    });
    const log = await loggedSince(mark, 'Exit code 126');
    deepStrictEqual(
      [
        mentions(log, 'Could not locate nothere'),
        mentions(log, 'Exit code 126'),
        await noticesOf(window),
        await runIn(
          containerId,
          '[ -d /root/dotfiles/.git ] && echo clone; true',
        ),
      ],
      [true, true, NO_NOTICES, 'clone'],
      dotfilesLines(log),
    );
  });

  it('F-1007 AC-16 (c5713-existing): a target path that exists before the block runs is not cloned over, and the install script is found in what is there', async () => {
    const existing = await imageWith('git-existing', [
      'RUN apk add --no-cache git',
      "RUN mkdir /root/dotfiles && printf '#!/bin/sh\\necho present > /root/c1007-existing\\n' > /root/dotfiles/install.sh && chmod +x /root/dotfiles/install.sh",
    ]);
    await setting('dotfiles.repository', served.urlOf('basic'));
    const {containerId, log} = await windows.connected('c5713-existing', {
      image: existing,
    });
    deepStrictEqual(
      [
        mentions(log, 'Cloning into'),
        await runIn(
          containerId,
          'cat /root/c1007-existing; ls -A /root/dotfiles',
        ),
      ],
      [false, 'present\ninstall.sh'],
    );
  });

  it('F-1007 AC-17 (c5713-machine): a repository only in the container’s own machine settings runs the block on the next connection, for the first time, with no hooks and before the Git configuration step', async () => {
    const {window, containerId, log} = await windows.connected(
      'c5713-machine',
      {image},
    );
    const file = `/root/${editorProduct().serverDataFolderName}/data/Machine/settings.json`;
    const url = served.urlOf('basic');
    await runIn(
      containerId,
      `mkdir -p "$(dirname ${file})" && printf '{"dotfiles.repository": "${url}"}' > ${file}`,
    );
    const mark = logMark();
    await reloaded(window);
    const second = await endedSince(mark);
    deepStrictEqual(
      [
        mentions(log, 'dotfiles'),
        mentions(second, "Cloning into '/root/dotfiles'"),
        second.findIndex(line => line.includes('Cloning into')) <
          second.findIndex(line =>
            line.includes('the global Git credential helper is set'),
          ),
        await runIn(containerId, 'grep url /root/dotfiles/.git/config'),
      ],
      [false, true, true, `url = ${url}`],
    );
  });

  it('F-1007 AC-18 (c5713-no-git): an image without git connects silently with no target, a marker, and the log says git was not found', async () => {
    await setting('dotfiles.repository', served.urlOf('basic'));
    const {window, containerId, log} = await windows.connected(
      'c5713-no-git',
      {},
    );
    deepStrictEqual(
      [
        mentions(log, 'git not found'),
        await noticesOf(window),
        await runIn(
          containerId,
          '[ -e /root/dotfiles ] && echo target; [ -e /root/.devcontainer/.dotfilesMarker ] && echo marker; true',
        ),
      ],
      [true, NO_NOTICES, 'marker'],
    );
  });

  it('F-1007 AC-22 (c5713-root): with remoteUser root the clone and the marker are under /root, owned by root, and the image’s default user’s home has neither', async () => {
    const developer = await imageWith('git-developer', [
      'RUN apk add --no-cache git',
      'RUN adduser -D developer',
      'USER developer',
    ]);
    await setting('dotfiles.repository', served.urlOf('basic'));
    const {containerId} = await windows.connected('c5713-root', {
      image: developer,
      remoteUser: 'root',
    });
    deepStrictEqual(
      [
        await runIn(
          containerId,
          'stat -c %U /root/dotfiles /root/.devcontainer /root/.devcontainer/.dotfilesMarker',
          'root',
        ),
        (await fileIn(containerId, `/root/${MARKER}`, 'root')) !== undefined,
        await runIn(containerId, 'ls -A /home/developer'),
      ],
      ['root\nroot\nroot', true, ''],
    );
  });

  it('F-1007 AC-30 (c5713-exit-3): an install script that exits with status 3 connects with no notice, the log conveys exit code 3, the marker exists and the later lifecycle commands still run', async () => {
    await setting('dotfiles.repository', served.urlOf('failing'));
    const {window, containerId, log} = await windows.connected('c5713-exit-3', {
      image,
      postStartCommand: 'touch /tmp/c1007-poststart',
    });
    deepStrictEqual(
      [
        mentions(log, 'c1007 failing install'),
        mentions(log, 'Exit code 3'),
        await noticesOf(window),
        await runIn(
          containerId,
          '[ -e /root/.devcontainer/.dotfilesMarker ] && echo marker; [ -e /tmp/c1007-poststart ] && echo poststart; true',
        ),
      ],
      [true, true, NO_NOTICES, 'marker\npoststart'],
    );
  });
});
