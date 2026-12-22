/**
 * @fileoverview F-0603 AC-18 (#5469): a container removed while the one-time warning shows is reported once as an error
 * notification, and nothing else happens. It is the only file of its launch, so its window has not accepted the warning.
 */

import {deepStrictEqual} from 'node:assert';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {
  closeWindow,
  openWindowNames,
  runScopedName,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  quickPickOf,
  rememberPage,
  rowMenuAction,
  statusBarText,
  toastFacts,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  ATTACH,
  CONTAINERS_VIEW,
  containerRowLabel,
  dockerObjects,
  GROUP,
} from '../windows/tools-views.ts';

describe('F-0603 a container removed under the warning (#5469)', function () {
  this.timeout(900_000);

  const windows: string[] = [];

  before(() => rememberPage('local'));

  afterEach(async () => {
    for (const window of windows.splice(0)) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-18 (c5469-removed): a container removed while the warning shows, then Got It, opens no window, dialog or picker and creates no Docker object, the indicator is unchanged, and the one report is an error notification with the message of a missing container', async () => {
    const name = runScopedName('c5469-removed');
    const fullId = await started(name, GROUP);
    const label = await containerRowLabel(name);
    const before = openWindowNames();
    const indicator = await statusBarText('local', 'status.host');
    await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
    await waitForDialog('local', 60_000);
    const objects = await dockerObjects();
    await docker('rm', '-f', name);
    await waitFor(
      'the container to be gone',
      async () => !(await docker('ps', '-aq', '--no-trunc')).includes(fullId),
      60_000,
    );
    await answerDialog('local', 'Got It');
    await new Promise(resolve => setTimeout(resolve, 15_000));
    const remaining = await dockerObjects();
    deepStrictEqual(
      [
        openWindowNames().length === before.length,
        await dialogOf('local'),
        await quickPickOf('local'),
        (await toastFacts('local')).map(shown => shown.message),
        remaining[0],
        remaining[1],
        remaining[2],
        await statusBarText('local', 'status.host'),
      ],
      [
        true,
        undefined,
        undefined,
        [
          `Cannot attach to the container with name/id ${fullId}, it no longer exists.`,
        ],
        (objects[0] ?? []).filter(each => !fullId.startsWith(each)),
        objects[1],
        objects[2],
        indicator,
      ],
    );
  });
});
