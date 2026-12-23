import {deepStrictEqual} from 'node:assert';
import {
  attachedToIn,
  closedWindowsBut,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {openWindowNames} from '../windows/harness.ts';
import {
  closedAfterOutcome,
  LOCAL_HOME_START,
  WHERE_TO_PICK,
  whereToPickIn,
} from '../windows/where-to-pick.ts';

const NAME = 'c71-attached';
const GROUP = 'c71-open-folder';

describe('F-0403 Open Folder in Container in an attached-container window (card #4729)', function () {
  this.timeout(600_000);

  // The window `local` is what the files after this one open their folders in.
  after(() => {
    if (!openWindowNames().includes('local')) {
      throw new Error(
        `the window local is not open after the row; the windows open are ${JSON.stringify(openWindowNames())}`,
      );
    }
  });

  it('F-0403 AC-4 (c71-attached-window): in a window attached to a container with no folder the indicator menu has no Open Folder in Container, the command opens the ordinary folder dialog at the local home directory, a folder with no configuration gives the where-to pick with its two rows and no Back button, and the user data folder leaves the folder unchanged, writes the configuration and its marker and reloads into a container labelled with the stored file', async () => {
    const open = openWindowNames();
    try {
      await removeGroup(GROUP);
      await started(NAME, GROUP);
      const window = await attachedToIn(GROUP, NAME);
      // The picker's listing-only Docker program has done its work: the container the choice makes has no label of the group.
      await setUserSetting('dev.containers.dockerPath', undefined);
      const {menu, outcome, expected, ...seen} = await whereToPickIn(
        window,
        'c71-bare-attached',
        true,
      );
      deepStrictEqual(
        {
          menu: menu.includes('Open Folder in Container...'),
          start: seen.start,
          facts: seen.facts,
          rows: seen.rows,
          outcome,
        },
        {
          menu: false,
          start: LOCAL_HOME_START,
          ...WHERE_TO_PICK,
          outcome: expected,
        },
      );
    } finally {
      await closedWindowsBut(open).catch(() => undefined);
      await closedAfterOutcome(NAME, 'c71-bare-attached');
      await removeGroup(GROUP);
    }
  });
});
