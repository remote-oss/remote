/**
 * @fileoverview F-0603 AC-25 (#5469): in a window on a folder that Restricted Mode holds, the attach item of Container
 * Tools' row is present and attaches. It is the only file of its launch, so its window has not accepted the one-time
 * warning.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  attachedAfter,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {rowsOfOpenedView} from '../windows/dev-containers-view.ts';
import {
  closeWindow,
  isTrusted,
  openWindowNames,
  runScopedName,
  variable,
} from '../windows/harness.ts';
import {
  answerDialog,
  pageText,
  rememberPage,
  rowContextMenu,
  rowMenuAction,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  ATTACH,
  CONTAINERS_VIEW,
  containerRowLabel,
  GROUP,
} from '../windows/tools-views.ts';

describe('F-0603 Container Tools in Restricted Mode (#5469)', function () {
  this.timeout(900_000);

  const windows: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-25 (c5469-restricted): in a folder window that Restricted Mode holds, a running container’s row has the attach item, and it and Got It open one new window attached to the container, while the restricted window stays', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c5469-restricted',
    );
    mkdirSync(folder, {recursive: true});
    const restricted = await openFolderWindow(folder);
    windows.push(restricted);
    const name = runScopedName('c5469-restricted');
    await started(name, GROUP);
    const label = await containerRowLabel(name, restricted);
    const offered = await rowContextMenu(
      restricted,
      CONTAINERS_VIEW.title,
      label,
    );
    const before = openWindowNames();
    const attached = await attachedAfter(async () => {
      await rowMenuAction(restricted, CONTAINERS_VIEW.title, label, ATTACH);
      await waitForDialog(restricted, 60_000);
      await answerDialog(restricted, 'Got It');
    }, before);
    windows.push(attached);
    const rows = await rowsOfOpenedView(attached, shown =>
      shown.some(each => each.icon === 'vm-active.svg'),
    );
    deepStrictEqual(
      [
        await isTrusted(restricted),
        (await pageText(restricted)).includes('Restricted Mode'),
        offered.includes(ATTACH),
        rows.filter(each => each.icon === 'vm-active.svg').length,
        openWindowNames().length === before.length + 1,
        openWindowNames().includes(restricted),
      ],
      [false, true, true, 1, true, true],
    );
  });
});
