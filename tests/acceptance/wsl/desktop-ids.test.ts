import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  bindKeys,
  PICKER_KEYS,
  pickerKeysRun,
  runFolder,
} from './wsl-support.ts';

describe('the connect commands and the new-window ids on a desktop without WSL (card #5656)', function () {
  this.timeout(300_000);

  it('F-6202 AC-20 (pick-desktop-ids): on a Linux or macOS desktop the four connect commands and both new-window ids, by key binding and by executeCommand, open no window or picker, write no setting and leave the window usable', async () => {
    const restore = bindKeys(PICKER_KEYS);
    try {
      const name = await openFolderWindow(runFolder('pick-desktop-ids'));
      const {before, after, usable} = await pickerKeysRun(name);
      console.log(`pick-desktop-ids: ${JSON.stringify({before, after})}`);
      await closeWindow(name);
      deepStrictEqual(
        [after.windows, after.settings, after.picker, after.dialog, usable],
        [before.windows, before.settings, false, false, true],
      );
    } finally {
      restore();
    }
  });
});
