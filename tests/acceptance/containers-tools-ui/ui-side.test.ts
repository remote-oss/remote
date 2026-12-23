/**
 * @fileoverview F-0603 AC-16 (#5469): in a window attached to a container, with Container Tools running on the UI side, the
 * row menus of its views carry the two items as in a local window. The title action "New Dev Container" waits for
 * F-0806's card.
 */

import {deepStrictEqual} from 'node:assert';
import {
  attachedToIn,
  docker,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {
  closeWindow,
  inWindow,
  runScopedName,
  variable,
} from '../windows/harness.ts';
import {
  pressEscape,
  rememberPage,
  rowContextMenu,
} from '../windows/renderer.ts';
import {
  ATTACH,
  around,
  CONTAINERS_VIEW,
  containerRowLabel,
  EXPLORE,
  GROUP,
  VOLUMES_VIEW,
  volumeRowLabel,
} from '../windows/tools-views.ts';

describe('F-0603 Container Tools on the UI side of an attached window (#5469)', function () {
  this.timeout(900_000);

  const windows: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-16 (c5469-ui-side): in a window attached to a container, a running row’s menu has the attach item between Attach Shell and Inspect and a volume row’s menu has the explore item between Inspect and Remove..., as in a local window', async () => {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    const otherImage = `${image}-other`;
    await docker('tag', image, otherImage);
    const first = runScopedName('c5469-ui-a');
    const second = runScopedName('c5469-ui-b');
    const volume = runScopedName('c5469-ui-volume');
    await started(first, GROUP);
    await started(second, GROUP, otherImage);
    await docker('volume', 'create', volume);
    try {
      const window = await attachedToIn(GROUP, first);
      windows.push(window);
      await inWindow(window, `${CONTAINERS_VIEW.id}.focus`);
      const label = await containerRowLabel(second, window);
      const containerMenu = await rowContextMenu(
        window,
        CONTAINERS_VIEW.title,
        label,
      );
      await inWindow(window, `${VOLUMES_VIEW.id}.focus`);
      const volumeLabel = await volumeRowLabel(volume, window);
      const volumeMenu = await rowContextMenu(
        window,
        VOLUMES_VIEW.title,
        volumeLabel,
      );
      deepStrictEqual(
        [
          around(containerMenu, ['Attach Shell', ATTACH, 'Inspect']),
          around(volumeMenu, ['Inspect', EXPLORE, 'Remove...']),
        ],
        [
          ['Attach Shell', ATTACH, 'Inspect'],
          ['Inspect', EXPLORE, 'Remove...'],
        ],
      );
    } finally {
      await docker('volume', 'rm', '-f', volume);
    }
  });
});
