/**
 * @fileoverview F-0603 AC-17 (#5469): with two rows selected by the keyboard, the attach item of Shift+F10 attaches to the
 * row that has the focus. It is the only file of its launch, so its window has not accepted the one-time warning.
 */

import {deepStrictEqual} from 'node:assert';
import {
  attachedAfter,
  docker,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {rowsOfOpenedView} from '../windows/dev-containers-view.ts';
import {
  closeWindow,
  openWindowNames,
  runScopedName,
  variable,
} from '../windows/harness.ts';
import {
  answerDialog,
  focusRowByKeys,
  focusedRowMenuAction,
  pressShiftArrow,
  rememberPage,
  viewRows,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  ATTACH,
  CONTAINERS_VIEW,
  containerRowLabel,
  GROUP,
} from '../windows/tools-views.ts';

describe('F-0603 the selection of rows of Container Tools (#5469)', function () {
  this.timeout(900_000);

  const windows: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-17 (c5469-selection): with the first row focused and the selection extended by Shift+ArrowDown, the attach item of the Shift+F10 menu and Got It open exactly one new window, attached to the focused row’s container, and the first window stays', async () => {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    const otherImage = `${image}-other`;
    await docker('tag', image, otherImage);
    const first = runScopedName('c5469-selection-a');
    const second = runScopedName('c5469-selection-b');
    await started(first, GROUP);
    await started(second, GROUP, otherImage);
    const labels = [
      await containerRowLabel(first),
      await containerRowLabel(second),
    ];
    const listed = (await viewRows('local', CONTAINERS_VIEW.title)) ?? [];
    const order = labels
      .map(label => listed.findIndex(shown => shown.label === label))
      .map((index, which) => ({index, which}))
      .sort((left, right) => left.index - right.index);
    const [upper = 0, lower = 1] = order.map(each => each.which);
    const before = openWindowNames();
    const attached = await attachedAfter(async () => {
      await focusRowByKeys('local', CONTAINERS_VIEW.title, labels[upper] ?? '');
      await pressShiftArrow('local', 'ArrowDown');
      await new Promise(resolve => setTimeout(resolve, 500));
      await focusedRowMenuAction('local', ATTACH);
      await waitForDialog('local', 60_000);
      await answerDialog('local', 'Got It');
    }, before);
    windows.push(attached);
    const rows = await rowsOfOpenedView(attached, shown =>
      shown.some(each => each.icon === 'vm-active.svg'),
    );
    deepStrictEqual(
      [
        order.map(each => each.index >= 0),
        rows
          .filter(each => each.icon === 'vm-active.svg')
          .map(each => each.label),
        openWindowNames().length === before.length + 1,
        openWindowNames().includes('local'),
      ],
      [[true, true], [labels[lower]], true, true],
    );
  });
});
