import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {pressControlAlt} from '../windows/renderer.ts';
import {
  addDistroSurfaces,
  bindKeys,
  cleanedUp,
  effectsOf,
  PICKER_KEYS,
  pickerKeysRun,
  runFolder,
} from './wsl-support.ts';

/** The message of a command that would open a WSL window in the browser. */
const WEB_REJECTION = 'Local hostAuthority resolutions are not possible in web';

describe('WSL in the browser build, on a Linux desktop standing in for it (card #2365)', function () {
  this.timeout(300_000);

  it('F-6001 AC-42 (w08-web-no-probe): the browser build activates with no setup notification', async () => {
    const name = await openFolderWindow(runFolder('w08-web-no-probe'));
    await new Promise(resolve => setTimeout(resolve, 5_000));
    const {toasts} = await effectsOf(name);
    console.log(`w08-web-no-probe: ${JSON.stringify(toasts)}`);
    await closeWindow(name);
    deepStrictEqual(toasts, []);
  });

  it('F-6001 AC-19 (w08-web-connect-key): Connect to WSL by key binding fails with the browser message in one notification, and opens no window or picker', async () => {
    const restore = bindKeys([['j', 'remote-wsl.connect']]);
    try {
      const name = await openFolderWindow(runFolder('w08-web-connect-key'));
      const before = await effectsOf(name);
      await pressControlAlt(name, 'j');
      await new Promise(resolve => setTimeout(resolve, 3_000));
      const after = await effectsOf(name);
      console.log(`w08-web-connect-key: ${JSON.stringify({before, after})}`);
      await closeWindow(name);
      deepStrictEqual(
        {
          carrying: after.toasts.filter(toast => toast.includes(WEB_REJECTION))
            .length,
          others: after.toasts.filter(toast => !toast.includes(WEB_REJECTION)),
          windows: after.windows,
          picker: after.picker,
        },
        {carrying: 1, others: [], windows: before.windows, picker: false},
      );
    } finally {
      restore();
    }
  });

  it('F-6001 AC-32 (w08-web-keys): Open Folder in WSL and Connect in New Window by key binding open no window and write nothing, showing at most the browser message', async () => {
    const restore = bindKeys([
      ['n', 'remote-wsl.openFolder'],
      ['l', 'remote-wsl.connectInNewWindow'],
    ]);
    try {
      const name = await openFolderWindow(runFolder('w08-web-keys'));
      const before = await effectsOf(name);
      await pressControlAlt(name, 'n');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      await pressControlAlt(name, 'l');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const after = await effectsOf(name);
      console.log(`w08-web-keys: ${JSON.stringify({before, after})}`);
      await closeWindow(name);
      deepStrictEqual(
        {
          windows: after.windows,
          settings: after.settings,
          picker: after.picker,
          others: after.toasts.filter(
            toast =>
              !toast.includes(WEB_REJECTION) &&
              !toast.endsWith('is not possible in the current context.'),
          ),
        },
        {
          windows: before.windows,
          settings: before.settings,
          picker: false,
          others: [],
        },
      );
    } finally {
      restore();
    }
  });
  it('F-6202 AC-20 (pick-web-keys): in the browser build the four connect commands and both new-window ids, by key binding and by executeCommand, open no window or picker, write no setting and leave the window usable', async () => {
    const restore = bindKeys(PICKER_KEYS);
    let name = '';
    let bodyFailed = true;
    try {
      name = await openFolderWindow(runFolder('pick-web-keys'));
      const {before, after, usable, shown} = await pickerKeysRun(name);
      console.log(`pick-web-keys: ${JSON.stringify({before, after, shown})}`);
      deepStrictEqual(
        [
          after.windows,
          after.settings,
          after.picker,
          after.dialog,
          usable,
          shown,
        ],
        [before.windows, before.settings, false, false, true, []],
      );
      bodyFailed = false;
    } finally {
      await cleanedUp(bodyFailed, [
        () => closeWindow(name),
        () =>
          new Promise<void>(resolve => {
            restore();
            resolve();
          }),
      ]);
    }
  });

  it('F-6102 AC-18 (c5680-no-button-web): in the browser build the Remote Explorer shows no Add a Distro button, and the palette does not list the command', async () => {
    const name = await openFolderWindow(runFolder('c5680-no-button-web'));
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
