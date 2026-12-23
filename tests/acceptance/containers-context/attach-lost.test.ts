/**
 * @fileoverview A window attached to a container that is removed or renamed from outside (F-0601 AC-60, AC-61, card
 * #5839): the reload that follows.
 */

import {deepStrictEqual} from 'node:assert';
import {
  attachedWindow,
  closedRemoteAt,
  closedSince,
  docker,
  reloadedAttachedWindow,
  removeGroup,
  started,
  transportConnected,
} from '../windows/attach-support.ts';
import {
  containersLog,
  containersLogSince,
  openWindowNames,
  windowNames,
} from '../windows/harness.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  connectedIndicator,
  dialogOf,
  notificationCentre,
  statusItem,
  pageAddresses,
  pageOf,
  pressEscape,
  rememberPage,
  waitForDialog,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';

/** The ids of every container the host has, running or not, sorted. */
async function hostContainers(): Promise<string[]> {
  return (await docker('ps', '--all', '--quiet', '--no-trunc'))
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/**
 * Reloads the attached window `window` and waits for the first of its two ends: the window connected as an attached
 * container again, with its indicator settled (the outcome `connected` and the indicator's hover), or a dialog of the
 * failed attach (the outcome `dialog: <detail>`, answered with Close Remote). No end is left to time out unread.
 */
async function reloadedOrDialog(
  window: string,
): Promise<{outcome: string; hover: string}> {
  const own = await pageOf(window);
  const earlierPages = (await pageAddresses()).filter(each => each !== own);
  function never(): Promise<never> {
    return new Promise(() => undefined);
  }
  return Promise.race([
    reloadedAttachedWindow(window).then(async reloaded => {
      // An indicator that never settles is a failed attach, which the dialog's end reports.
      await connectedIndicator(reloaded).catch(never);
      return {
        outcome: 'connected',
        hover: (await statusItem(reloaded, 'status.host')).hover,
      };
    }, never),
    new Promise<{outcome: string; hover: string}>(resolve =>
      setTimeout(() => {
        resolve({outcome: 'no end in 240 s', hover: ''});
      }, 240_000),
    ),
    waitForDialogElsewhere('local', 240_000, earlierPages).then(
      async ({dialog, address}) => {
        await closedRemoteAt(address, openWindowNames());
        return {outcome: `dialog: ${dialog.details}`, hover: ''};
      },
      never,
    ),
  ]);
}

/** How long a window whose container was renamed is watched for a dialog or a notification. */
const QUIET_MILLISECONDS = 15_000;

/** The label of the rows' containers. */
const GROUP = 'c5839';

describe('A window attached to a container that was removed or renamed (card #5839, F-0601)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
  });

  it('F-0601 AC-60 (c5839-removed): a container removed from outside, then the window reloaded, gives the no-longer-exists dialog with Choose Container', async () => {
    const name = 'c5839-removed';
    await started(name, GROUP);
    const before = windowNames();
    try {
      const window = await attachedWindow(name, before);
      await transportConnected(window);
      await docker('rm', '-f', name);
      await waitForDialog(window, 240_000);
      // The reload keeps the window's page, so that page alone is not skipped.
      const own = await pageOf(window);
      const earlierPages = (await pageAddresses()).filter(each => each !== own);
      await answerDialog(window, 'Reload Window');
      // The reloaded window is a new page the harness does not know, so the dialog is looked for in the pages that are new.
      const {dialog, address: shownAt} = await waitForDialogElsewhere(
        'local',
        240_000,
        earlierPages,
      );
      await closedRemoteAt(shownAt, openWindowNames());
      deepStrictEqual(
        [dialog.details, dialog.buttons],
        [
          `Cannot attach to the container with name/id /${name}, it no longer exists.`,
          coreButtons(['Close Remote', 'More Actions...', 'Choose Container']),
        ],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
    }
  });

  it('F-0601 AC-61 (c5839-renamed): a container renamed from outside leaves the window connected with no dialog or notification and its indicator still naming the container, and the reload reattaches the window to the renamed container, whose indicator names it, which keeps its id, start time and state, with no container of the host created or removed', async () => {
    const name = 'c5839-renamed';
    const renamed = 'c5839-renamed-to';
    const containerId = await started(name, GROUP);
    const image = await docker(
      'inspect',
      '-f',
      '{{.Config.Image}}',
      containerId,
    );
    const before = windowNames();
    try {
      const window = await attachedWindow(name, before);
      await transportConnected(window);
      const idsBefore = await hostContainers();
      const startedAt = await docker(
        'inspect',
        '-f',
        '{{.State.StartedAt}}',
        containerId,
      );
      const logMark = containersLog().length;
      await docker('rename', name, renamed);
      await new Promise(resolve => setTimeout(resolve, QUIET_MILLISECONDS));
      const quiet = [
        await dialogOf(window),
        await notificationCentre(window),
        (await statusItem(window, 'status.host')).hover,
        containersLogSince(logMark).filter(line =>
          line.includes('Reconnection attempt'),
        ),
      ];
      const reloaded = await reloadedOrDialog(window);
      deepStrictEqual(
        [
          quiet,
          reloaded.outcome,
          reloaded.hover,
          await hostContainers(),
          await docker(
            'inspect',
            '-f',
            '{{.Id}} {{.Name}} {{.State.Status}} {{.State.StartedAt}}',
            renamed,
          ),
        ],
        [
          [undefined, [], `Editing on Container ${image} (${name})`, []],
          'connected',
          `Editing on Container ${image} (${renamed})`,
          idsBefore,
          `${containerId} /${renamed} running ${startedAt}`,
        ],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
    }
  });
});
