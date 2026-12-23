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
import {openWindowNames, windowNames, windowState} from '../windows/harness.ts';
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

  it('F-0601 AC-61 (c5839-renamed): a container renamed from outside leaves the window connected with no dialog or notification, and the reload reattaches the same window to the renamed container, which keeps its id and stays running', async () => {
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
      await docker('rename', name, renamed);
      await new Promise(resolve => setTimeout(resolve, QUIET_MILLISECONDS));
      const quiet = [
        await dialogOf(window),
        await notificationCentre(window),
        (await windowState(window)).remoteName,
      ];
      const reloaded = await reloadedAttachedWindow(window);
      await connectedIndicator(reloaded);
      deepStrictEqual(
        [
          quiet,
          (await statusItem(reloaded, 'status.host')).hover,
          await docker(
            'ps',
            '--all',
            '--no-trunc',
            '--filter',
            `name=${name}`,
            '--format',
            '{{.ID}} {{.Names}} {{.State}}',
          ),
        ],
        [
          [undefined, [], 'attached-container'],
          `Editing on Container ${image} (${renamed})`,
          `${containerId} ${renamed} running`,
        ],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
    }
  });
});
