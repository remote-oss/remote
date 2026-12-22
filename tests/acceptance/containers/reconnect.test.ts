import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {
  COUNTDOWN,
  docker,
  eventually,
  settledWindow as connectedWindow,
} from './resolve-support.ts';
import {
  answerDialog,
  dialogIconOf,
  dialogOf,
  primaryButtonOf,
  statusBarText,
  toastDetails,
  waitForDialogReading,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';

/** The number of seconds a countdown text names. */
function secondsOf(text: string): number {
  return Number(/(\d+) seconds/.exec(text)?.[1] ?? Number.NaN);
}

describe('F-0409 a connected window whose container changes outside the editor (card containers-61)', function () {
  this.timeout(600_000);

  it('F-0409 AC-8 (r8): a container stopped outside the editor gives core’s Cannot reconnect dialog within a few seconds, with the indicator disconnected', async () => {
    const {name, containerId, folder} = await connectedWindow('c61-stop');
    try {
      const began = Date.now();
      await docker('stop', containerId);
      const dialog = await waitForDialogReading(name, 30_000);
      const seconds = (Date.now() - began) / 1000;
      const indicator = await statusBarText(name, 'status.host');
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {
          dialog,
          withinFiveSeconds: seconds < 5,
          indicator,
        },
        {
          dialog: {
            message: '',
            details: 'Cannot reconnect. Please reload the window.',
            buttons: coreButtons(['Cancel', 'Reload Window']),
            primary: 'Reload Window',
            kind: 'error',
          },
          withinFiveSeconds: true,
          indicator: 'Disconnected from Dev Container: c61-stop',
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0409 AC-10, AC-23 (r10): a paused container shows Reconnecting in the indicator, then the countdown dialog, which Reconnect Now restarts and Dismiss turns into a notification', async () => {
    const {name, containerId, folder} = await connectedWindow('c61-pause');
    /** The countdown dialog of the window, with its icon, its buttons and its primary one, once it shows. */
    async function countdownDialog() {
      const shown = await dialogOf(name);
      return shown !== undefined && COUNTDOWN.test(shown.details)
        ? {
            seconds: secondsOf(shown.details),
            buttons: [...shown.buttons],
            icon: (await dialogIconOf(name))?.split(' ') ?? [],
            primary: await primaryButtonOf(name),
          }
        : undefined;
    }
    /**
     * The notification that replaces the dialog, with its text and its buttons, once it shows. Its text does not count
     * down: it read 10 seconds on each of nine reads a second apart, until the dialog came back.
     */
    async function countdownNotice() {
      const notice = (await toastDetails(name)).find(toast =>
        toast.message.startsWith('Attempting to reconnect in'),
      );
      return notice === undefined
        ? undefined
        : {text: notice.message, buttons: [...notice.buttons]};
    }
    try {
      const began = Date.now();
      await docker('pause', containerId);
      const reconnecting = await eventually(
        'the Reconnecting indicator',
        async () => {
          const text = await statusBarText(name, 'status.host');
          return text.startsWith('Reconnecting to Dev Container:')
            ? text
            : undefined;
        },
        60_000,
      );
      const reconnectingAt = (Date.now() - began) / 1000;
      const first = await eventually(
        'the countdown dialog',
        countdownDialog,
        90_000,
      );
      const counted = await eventually(
        'the countdown to count down',
        async () => {
          const shown = await countdownDialog();
          return shown !== undefined && shown.seconds < first.seconds
            ? shown
            : undefined;
        },
        30_000,
      );
      const countedAt = Date.now();
      await answerDialog(name, 'Reconnect Now');
      const restarted = await eventually(
        'the countdown to restart, above where it had counted to',
        async () => {
          const shown = await countdownDialog();
          return shown !== undefined && shown.seconds > counted.seconds
            ? shown
            : undefined;
        },
        30_000,
      );
      // The cycle's own end brings a larger countdown too, but only once the seconds this one had left have run out. The
      // dialog draws the seconds as a once-a-second ceiling, so `counted.seconds` was read with between one and
      // `counted.seconds` seconds left: a restart that comes before `counted.seconds - 2` seconds after that read is the
      // click's, whatever the phase, with a second to spare on the cycle's side and several on the click's.
      const restartedAfter = Date.now() - countedAt;
      console.log(
        `F-0409 AC-10 (r10): the countdown restarted ${String(restartedAfter)} ms after it was read at ${String(counted.seconds)} seconds, Reconnect Now clicked in between`,
      );
      await answerDialog(name, 'Dismiss');
      const notice = await eventually(
        'the countdown notification',
        countdownNotice,
        30_000,
      );
      const modalGone = (await dialogOf(name)) === undefined;
      const returned = await eventually(
        'the dialog to return',
        countdownDialog,
        90_000,
      );
      const buttons = coreButtons([
        'Reload Window',
        'Dismiss',
        'Reconnect Now',
      ]);
      deepStrictEqual(
        {
          reconnecting,
          reconnectingBetween: reconnectingAt > 10 && reconnectingAt < 40,
          first: [
            first.buttons,
            first.primary,
            first.icon.includes('codicon-loading'),
            first.icon.includes('codicon-modifier-spin'),
          ],
          countedDown: counted.seconds < first.seconds,
          restarted: [
            restarted.buttons,
            restarted.seconds > counted.seconds,
            restartedAfter < (counted.seconds - 2) * 1000,
          ],
          modalGone,
          notice: [notice.buttons, COUNTDOWN.test(notice.text)],
          returned: returned.buttons,
          pausedStill: await docker(
            'inspect',
            '-f',
            '{{.State.Paused}}',
            containerId,
          ),
        },
        {
          reconnecting: 'Reconnecting to Dev Container: c61-pause...',
          reconnectingBetween: true,
          first: [buttons, 'Reconnect Now', true, true],
          countedDown: true,
          restarted: [buttons, true, true],
          modalGone: true,
          notice: [['Reconnect Now', 'Reload Window'], true],
          returned: buttons,
          pausedStill: 'true',
        },
      );
    } finally {
      await docker('unpause', containerId).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
