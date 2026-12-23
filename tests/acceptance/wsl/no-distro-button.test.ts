import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {addDistroSurfaces, runFolder} from './wsl-support.ts';

describe('the Add a Distro button off Windows (card #5680)', function () {
  this.timeout(300_000);

  it('F-6102 AC-18 (c5680-no-button-desktop): with the Remote Explorer open, the WSL Targets view is not there, so no Add a Distro button is, and the palette does not list the command', async () => {
    const name = await openFolderWindow(runFolder('c5680-no-button'));
    try {
      deepStrictEqual(await addDistroSurfaces(name), {
        buttons: [],
        palette: [],
      });
    } finally {
      await closeWindow(name);
    }
  });
});
