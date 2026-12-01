import {deepStrictEqual} from 'node:assert';
import {closeWindow, devContainerFolder, openWindowNames} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';

describe('the root hooks close what a failed row opened (measure of #3534, never merged)', function () {
  this.timeout(300_000);

  before(async () => {
    await openFolderWindow(devContainerFolder('zz-shared', {name: 'Shared'}));
  });

  after(async () => {
    await closeWindow('zz-shared').catch(() => undefined);
  });

  it('row A opens a window of its own and fails on purpose', async () => {
    await openFolderWindow(devContainerFolder('zz-own', {name: 'Own'}));
    throw new Error('on purpose');
  });

  it('row B finds only the launch’s local window and the suite’s shared one', () => {
    deepStrictEqual(openWindowNames().sort(), ['local', 'zz-shared']);
  });
});
