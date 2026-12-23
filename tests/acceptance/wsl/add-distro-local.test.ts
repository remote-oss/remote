import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  terminalNames,
  waitFor,
  wslInstallText,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {effectsOf, runFolder} from './wsl-support.ts';

/** The command's id, which the palette hides, and the view whose title carries its button on Windows. */
const ADD_DISTRO = 'remote-wsl.explorer.addDistro';

describe('Add a Distro in a window that is not on Windows (card #5666, F-6102)', function () {
  this.timeout(300_000);

  it('F-6102 AC-17 (c5666-command-runs-nothing): invoked with executeCommand, the command opens no picker and no terminal, installs and records nothing, and the window stays usable', async () => {
    const name = await openFolderWindow(runFolder('c5666-command'));
    try {
      const before = {
        effects: await effectsOf(name),
        terminals: await terminalNames(name),
        recorded: wslInstallText(),
      };
      await inWindow(name, ADD_DISTRO).catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 3000));
      await waitFor(
        'the window to answer',
        async () => (await terminalNames(name)).length >= 0,
        30_000,
      );
      deepStrictEqual(
        {
          effects: await effectsOf(name),
          terminals: await terminalNames(name),
          recorded: wslInstallText(),
        },
        before,
      );
    } finally {
      await closeWindow(name);
    }
  });
});
