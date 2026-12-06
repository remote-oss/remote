import {deepStrictEqual} from 'node:assert';
import {inWindow, windowEvents} from '../windows/harness.ts';
import {notificationCentre, type ToastDetails} from '../windows/renderer.ts';
import {runFromPalette} from '../windows/palette.ts';
import {effectsOf} from '../wsl/wsl-support.ts';
import {
  BUTTONS,
  NOT_DETECTED,
  errorToasts,
  guardAbsent,
} from './absent-support.ts';

/** The window of the empty local editor, which holds no folder and is trusted. */
const WINDOW = 'local';

/** The commands that open a WSL window and need no folder, by id. */
const COMMANDS = [
  'remote-wsl.connect',
  'remote-wsl.connectInNewWindow',
  'remote-wsl.connectUsingDistro',
  'remote-wsl.connectUsingDistroInNewWindow',
  'remote-wsl.openFolder',
] as const;

/** What an error toast shows: its words and its buttons. */
function shown(toasts: readonly ToastDetails[]): Array<[string, string[]]> {
  return toasts.map(each => [each.message, each.buttons]);
}

describe('the WSL commands on a machine with no WSL (card #4290, F-6202)', function () {
  this.timeout(300_000);

  beforeEach(async () => {
    guardAbsent();
    await inWindow(WINDOW, 'notifications.clearAll');
  });

  for (const command of COMMANDS) {
    it(`F-6202 AC-10 (${command}): the command shows the error with its two buttons in order and opens no window, reloads none and asks nothing first`, async () => {
      const before = await effectsOf(WINDOW);
      const activations = windowEvents(WINDOW).length;
      await inWindow(WINDOW, command);
      const toasts = await errorToasts(WINDOW);
      const after = await effectsOf(WINDOW);
      deepStrictEqual(
        {
          shown: shown(toasts),
          windows: after.windows,
          settings: after.settings,
          picker: after.picker,
          dialog: after.dialog,
          events: windowEvents(WINDOW).length - activations,
        },
        {
          shown: [[NOT_DETECTED, [...BUTTONS]]],
          windows: before.windows,
          settings: before.settings,
          picker: false,
          dialog: false,
          events: 0,
        },
      );
    });
  }

  it('F-6202 AC-19: "Connect to WSL" and then "Connect to WSL using Distro..." from the palette leave one error in the notification centre', async () => {
    await runFromPalette(WINDOW, 'WSL: Connect to WSL');
    await errorToasts(WINDOW);
    await runFromPalette(WINDOW, 'WSL: Connect to WSL using Distro...');
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(await notificationCentre(WINDOW), [NOT_DETECTED]);
  });

  it('F-6202 AC-16: no notification says "Failed to run" after the commands ran', async () => {
    for (const command of COMMANDS) {
      await inWindow(WINDOW, command);
    }
    await errorToasts(WINDOW);
    deepStrictEqual(
      (await notificationCentre(WINDOW)).filter(text =>
        text.includes('Failed to run'),
      ),
      [],
    );
  });
});
