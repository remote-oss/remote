/**
 * @fileoverview The install command and the target path of the dotfiles block that outlive one container (card #5713,
 * F-1007 AC-32, AC-37): a value the CLI cannot locate runs nothing and is logged, and a clone left in a bind-mounted
 * target path stays the one the rebuilt container installs.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {folderOf} from '../windows/connected-windows.ts';
import {
  connectedToContainer,
  devContainersOf,
  reloadingCommand,
  writeSetting,
} from '../windows/harness.ts';
import {
  clearSettings,
  dotfilesWindows,
  dotfilesLines,
  endedSince,
  fileIn,
  imageWith,
  logMark,
  mentions,
  MARKER,
  NO_NOTICES,
  noticesOf,
  ORDER_FILE,
  REPOSITORIES,
  runIn,
  setting,
} from './dotfiles-support.ts';

/** The values the CLI cannot locate as a file of the clone, each with the name its log line gives. */
const UNLOCATABLE = [
  'true',
  'make-setup arg',
  'echo hi',
  '~/dotfiles/make-setup',
] as const;

describe('the install command and target path of the dotfiles block (card #5713, F-1007 AC-32, AC-37)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-commands', REPOSITORIES);
    image = await imageWith('git-commands', ['RUN apk add --no-cache git']);
  });

  afterEach(clearSettings);

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-32 (c5713-command-forms): an install command that is not a file of the clone runs nothing and the log says it could not be located, and /bin/true runs with no error', async () => {
    await setting('dotfiles.repository', served.urlOf('explicit'));
    const reads: unknown[] = [];
    for (const [index, command] of [...UNLOCATABLE, '/bin/true'].entries()) {
      await setting('dotfiles.installCommand', command);
      const name = `c5713-command-${String(index)}`;
      const {window, containerId, log} = await windows.connected(name, {
        image,
      });
      reads.push([
        command,
        mentions(log, `Could not locate ${command}`),
        mentions(log, `Executing command ${command}`),
        mentions(log, 'Exit code'),
        await fileIn(containerId, ORDER_FILE),
        await noticesOf(window),
      ]);
      await windows.closeNow(window);
    }
    deepStrictEqual(
      reads,
      [
        ...UNLOCATABLE.map(command => [
          command,
          true,
          false,
          true,
          undefined,
          NO_NOTICES,
        ]),
        ['/bin/true', false, true, false, undefined, NO_NOTICES],
      ],
      JSON.stringify(reads),
    );
  });

  it('F-1007 AC-37 (c5713-persist): a clone left in a bind-mounted target path is the one the rebuilt container installs, whatever repository the setting names by then, and nothing of that is fetched', async () => {
    const name = 'c5713-persist';
    const target = `/workspaces/${name}/dots`;
    await setting('dotfiles.repository', served.urlOf('basic'));
    await setting('dotfiles.targetPath', target);
    const {window, log} = await windows.connected(name, {image});
    try {
      const first = mentions(log, `Cloning into '${target}'`);
      // The container's window answers no read of a setting, so the write waits for none.
      await writeSetting('dotfiles.repository', served.urlOf('second'));
      const mark = logMark();
      await reloadingCommand(window, 'remote-containers.rebuildContainer');
      await connectedToContainer(window);
      const rebuilt = await endedSince(mark);
      const [containerId = ''] = await devContainersOf(folderOf(name));
      deepStrictEqual(
        [
          first,
          mentions(rebuilt, 'Cloning into'),
          mentions(rebuilt, `c1007 install in ${target} as root`),
          mentions(rebuilt, 'second install'),
          await fileIn(containerId, `${target}/.vimrc`),
          await runIn(containerId, `git -C ${target} remote get-url origin`),
          await fileIn(containerId, `/root/${MARKER}`),
        ],
        [true, false, true, false, 'basic vimrc\n', served.urlOf('basic'), ''],
        dotfilesLines(rebuilt),
      );
    } finally {
      // The clone is root's in the bind-mounted folder, which the run's own clean-up could not remove.
      const [containerId = ''] = await devContainersOf(folderOf(name));
      await runIn(containerId, `rm -rf '${target}'`);
    }
  });
});
