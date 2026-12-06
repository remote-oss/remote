import {deepStrictEqual} from 'node:assert';
import {closeWindow, inWindow, isTrusted} from '../windows/harness.ts';
import {dialogOf} from '../windows/renderer.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {runFolder} from '../wsl/wsl-support.ts';
import {
  BUTTONS,
  NOT_DETECTED,
  errorToasts,
  guardAbsent,
} from './absent-support.ts';

describe('the WSL commands in Restricted Mode with no WSL (card #4290, F-6202)', function () {
  this.timeout(300_000);

  for (const command of ['remote-wsl.connect', 'remote-wsl.reopenInWSL']) {
    it(`F-6202 AC-14, AC-10 (${command}): in a folder that is not trusted the command shows the same error and asks for no trust`, async () => {
      guardAbsent();
      const window = await openFolderWindow(
        runFolder(`absent-${command.split('.')[1] ?? command}`),
      );
      try {
        await inWindow(window, 'notifications.clearAll');
        await inWindow(window, command);
        const toasts = await errorToasts(window);
        deepStrictEqual(
          {
            trusted: await isTrusted(window),
            shown: toasts.map(each => [each.message, each.buttons]),
            dialog: await dialogOf(window),
          },
          {
            trusted: false,
            shown: [[NOT_DETECTED, [...BUTTONS]]],
            dialog: undefined,
          },
        );
      } finally {
        await closeWindow(window);
      }
    });
  }
});
