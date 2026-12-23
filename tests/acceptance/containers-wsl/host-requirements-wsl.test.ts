import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  settingIn,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, dialogOf, pressEscape} from '../windows/renderer.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {
  DISTRO,
  distroContainersOf,
  inDistro,
} from '../windows/distro-engine.ts';
import {
  cleanedUp,
  daemonLine,
  figuresOf,
  listsNvidia,
  REQUIREMENTS_BUTTONS,
  REQUIREMENTS_MESSAGE,
  requirementsDialogOf,
} from '../windows/host-requirements-support.ts';

describe('Host requirements with the engine in the WSL distro (card #5551, F-0206)', function () {
  this.timeout(900_000);

  it('F-0206 AC-30 (c5551-wsl-engine): with executeInWSL true and requirements the distro’s engine cannot meet, the dialog has the Linux text and the distro’s own figures in its daemon line, and Continue is primary and listed first', async () => {
    const folder = devContainerFolder('c5551-wsl-engine', {
      name: 'c5551-wsl-engine',
      hostRequirements: {cpus: 4096, memory: '512gb'},
    });
    const figures = figuresOf(
      await inDistro('info', '--format', '{{.NCPU}} {{.MemTotal}}'),
    );
    const nvidia = listsNvidia(
      await inDistro('info', '--format', '{{json .Runtimes}}'),
    );
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
    let window: string | undefined;
    let bodyFailed = false;
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      window = name;
      // Read before the command: a dialog the command raises holds the window's agent, which then answers nothing.
      const read = JSON.stringify([
        await settingIn(name, 'dev.containers.executeInWSL'),
        await settingIn(name, 'dev.containers.executeInWSLDistro'),
      ]);
      const {reading, running} = await requirementsDialogOf(name).catch(
        (caught: unknown) => {
          throw new Error(
            `${String(caught)}; the window read executeInWSL and executeInWSLDistro as ${read} before the command; its Dev Containers log: ${JSON.stringify(containersLogSince(mark))}`,
            {cause: caught},
          );
        },
      );
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          reading,
          remoteName: (await windowState(name)).remoteName,
          containers: await distroContainersOf(folder),
        },
        {
          reading: {
            message: REQUIREMENTS_MESSAGE,
            daemon: daemonLine(figures, nvidia),
            configuration: 'CPUs 4096, RAM 512gb',
            buttons: REQUIREMENTS_BUTTONS,
            primary: 'Continue',
          },
          remoteName: null,
          containers: '',
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      const opened = window;
      await cleanedUp(bodyFailed, [
        // A dialog the failed row left open holds the window's agent: close it first, so the steps below can run.
        async () => {
          if (opened !== undefined && (await dialogOf(opened)) !== undefined) {
            await pressEscape(opened);
          }
        },
        () => setUserSetting('dev.containers.executeInWSL', undefined),
        () => setUserSetting('dev.containers.executeInWSLDistro', undefined),
        async () => {
          if (opened !== undefined) {
            await closeWindow(opened);
          }
        },
      ]);
    }
  });
});
