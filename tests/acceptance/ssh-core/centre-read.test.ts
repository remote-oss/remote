/**
 * @fileoverview The harness's notification-centre read leaves the centre as it found it: once a row has read the
 * centre of a window, that window still raises its next notification and its Notification progress as toasts. A
 * notification raised while the centre is open with nothing in it is read once, after the centre has been closed.
 */
import {deepStrictEqual} from 'node:assert';
import {closeWindow, inWindow} from '../windows/harness.ts';
import {
  centreFacts,
  closeNotificationCentre,
  notificationCentre,
  openNotificationCentre,
  type ToastDetails,
  toastDetails,
} from '../windows/renderer.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';

/** The title of the probe's notices. */
const TITLE = 'c4689-probe';

/** How long the probe holds each of its progresses, in milliseconds. */
const HOLD_MILLISECONDS = 3000;

/** The toasts of window `name` once the probe's Notification progress shows as one, or the last read when it never does within the hold. */
async function probeToasts(name: string): Promise<ToastDetails[]> {
  const deadline = Date.now() + HOLD_MILLISECONDS;
  let shown = await toastDetails(name);
  while (
    !shown.some(each => each.message === `${TITLE} notification progress`) &&
    Date.now() < deadline
  ) {
    await new Promise(resolve => setTimeout(resolve, 100));
    shown = await toastDetails(name);
  }
  return shown;
}

describe('the notification-centre read leaves the centre as it found it (card #4689)', function () {
  this.timeout(120_000);

  it('#4689 (c4689-centre-read): after the harness reads the notification centre of an empty window, the window shows its next notification and its Notification progress as toasts', async () => {
    const name = await emptyLocalWindow();
    try {
      await notificationCentre(name);
      const running = inWindow(
        name,
        'acceptance.agent.probeNotices',
        TITLE,
        HOLD_MILLISECONDS,
      );
      const shown = await probeToasts(name);
      await running;
      deepStrictEqual(
        {
          notice: shown.some(each => each.message === `${TITLE} toast`),
          progress: shown.find(
            each => each.message === `${TITLE} notification progress`,
          )?.progress,
        },
        {notice: true, progress: 'infinite'},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('#4830 (c4830-centre-reopen): a notification the window raises while its notification centre is open with nothing in it is read once after the centre is closed', async () => {
    const name = await emptyLocalWindow();
    try {
      const before = await notificationCentre(name);
      await openNotificationCentre(name);
      await inWindow(name, 'acceptance.agent.probeNotices', TITLE, 0);
      await closeNotificationCentre(name);
      deepStrictEqual(
        [
          before,
          (await notificationCentre(name)).filter(
            each => each === `${TITLE} toast`,
          ),
        ],
        [[], [`${TITLE} toast`]],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('#4984 (c4984-centre-facts): a notification the window raises while its notification centre is open with nothing in it is read once, with its severity, after the centre is closed', async () => {
    const name = await emptyLocalWindow();
    try {
      const before = await centreFacts(name);
      await openNotificationCentre(name);
      await inWindow(name, 'acceptance.agent.probeNotices', TITLE, 0);
      await closeNotificationCentre(name);
      deepStrictEqual(
        [
          before,
          (await centreFacts(name))
            .filter(each => each.message === `${TITLE} toast`)
            .map(each => [each.message, each.severity]),
        ],
        [[], [[`${TITLE} toast`, 'info']]],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
