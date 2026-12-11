import {deepStrictEqual} from 'node:assert';
import {
  attachedToIn,
  closedWindowsBut,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {openWindowNames} from '../windows/harness.ts';
import {
  LOCAL_HOME_START,
  WHERE_TO_PICK,
  whereToPickIn,
} from '../windows/where-to-pick.ts';

const NAME = 'c71-attached';
const GROUP = 'c71-open-folder';

describe('F-0403 Open Folder in Container in an attached-container window (card #4729)', function () {
  this.timeout(600_000);

  it('F-0403 AC-4, AC-18 (c71-attached-window): in a window attached to a container with no folder the indicator menu has no Open Folder in Container, the command opens the ordinary folder dialog at the local home directory, and a folder with no configuration gives the where-to pick with its two rows and no Back button', async () => {
    const open = openWindowNames();
    try {
      await removeGroup(GROUP);
      await started(NAME, GROUP);
      const window = await attachedToIn(GROUP, NAME);
      const {menu, ...seen} = await whereToPickIn(window, 'c71-bare-attached');
      deepStrictEqual(
        {menu: menu.includes('Open Folder in Container...'), ...seen},
        {menu: false, start: LOCAL_HOME_START, ...WHERE_TO_PICK},
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await removeGroup(GROUP);
    }
  });
});
