/**
 * @fileoverview F-0603 AC-8 (#5469): the third command the specification names, Clone into existing Volume, is in no menu
 * and not in the palette, and a key bound to it gets the editor's own message that the command is not found. Rows are
 * prefixed `c5469-`.
 */

import {deepStrictEqual} from 'node:assert';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {bindKeys} from '../windows/explorer-folders.ts';
import {inWindow, openWindowNames, runScopedName} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  dialogOf,
  pressControlAltF,
  pressEscape,
  quickPickOf,
  rememberPage,
  rowContextMenu,
  titleActions,
  toastFacts,
} from '../windows/renderer.ts';
import {
  CONTAINERS_VIEW,
  containerRowLabel,
  dockerObjects,
  GROUP,
  VOLUMES_VIEW,
  volumeRowLabel,
} from '../windows/tools-views.ts';

/** The command the specification keeps out of every menu and out of the palette, and its title. */
const CLONE_COMMAND = 'remote-containers.cloneInVolumeFromViewlet';
const CLONE_TITLE = 'Clone into existing Volume';

describe('F-0603 the command no menu offers (#5469)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await removeGroup(GROUP);
  });

  it('F-0603 AC-8 (c5469-viewlet-key): Clone into existing Volume is in no palette entry, row menu or title action, and a key bound to its command gives the editor’s message that the command is not found, and nothing else happens', async () => {
    const name = runScopedName('c5469-key');
    const volume = runScopedName('c5469-key-volume');
    await started(name, GROUP);
    await docker('volume', 'create', volume);
    const restore = await bindKeys([
      {key: 'ctrl+alt+f9', command: CLONE_COMMAND},
    ]);
    try {
      const palette = await paletteItems('local', CLONE_TITLE);
      await pressEscape('local');
      const label = await containerRowLabel(name);
      const volumeLabel = await volumeRowLabel(volume);
      const menus = [
        await rowContextMenu('local', CONTAINERS_VIEW.title, label),
        await rowContextMenu('local', VOLUMES_VIEW.title, volumeLabel),
        await titleActions('local', CONTAINERS_VIEW.title),
        await titleActions('local', VOLUMES_VIEW.title),
      ].flat();
      const before = [openWindowNames().length, await dockerObjects()];
      await pressControlAltF('local', 9);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          palette.filter(item => item.includes(CLONE_TITLE)),
          menus.filter(item => item.includes(CLONE_TITLE)),
          (await toastFacts('local')).map(shown => shown.message),
          await dialogOf('local'),
          await quickPickOf('local'),
          [openWindowNames().length, await dockerObjects()],
        ],
        [
          [],
          [],
          [`command '${CLONE_COMMAND}' not found`],
          undefined,
          undefined,
          before,
        ],
      );
    } finally {
      restore();
      await inWindow('local', 'notifications.clearAll');
      await docker('volume', 'rm', '-f', volume);
    }
  });
});
