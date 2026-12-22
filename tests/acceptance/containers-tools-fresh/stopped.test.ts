/**
 * @fileoverview F-0603 AC-21 (#5469): a container stopped while the one-time warning shows opens a new window with the
 * dialog of a container that is not running. It is the only file of its launch, so its window has not accepted the
 * warning.
 */

import {deepStrictEqual} from 'node:assert';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {
  closeWindow,
  openWindowNames,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  quickPickOf,
  rememberPage,
  rowMenuAction,
  toastFacts,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  ATTACH,
  CONTAINERS_VIEW,
  containerRowLabel,
  GROUP,
} from '../windows/tools-views.ts';

describe('F-0603 a container stopped under the warning (#5469)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    for (const window of openWindowNames().filter(each => each !== 'local')) {
      await closeWindow(window).catch(() => undefined);
    }
    await removeGroup(GROUP);
  });

  it('F-0603 AC-21 (c5469-stopped): a container stopped while the warning shows, then Got It, opens one new window whose dialog says the container is not running, with Close Remote, More Actions... and Start Container, and the first window shows nothing and the container stays stopped', async () => {
    const name = runScopedName('c5469-stopped');
    await started(name, GROUP);
    const label = await containerRowLabel(name);
    const before = openWindowNames();
    await rowMenuAction('local', CONTAINERS_VIEW.title, label, ATTACH);
    await waitForDialog('local', 60_000);
    await docker('stop', name);
    await answerDialog('local', 'Got It');
    await waitFor(
      'a new window',
      () => Promise.resolve(openWindowNames().length > before.length),
      120_000,
    );
    const [opened = ''] = openWindowNames().filter(
      each => !before.includes(each),
    );
    const shown = await waitForDialog(opened, 120_000);
    deepStrictEqual(
      [
        shown.details,
        shown.buttons,
        openWindowNames().length === before.length + 1,
        await dialogOf('local'),
        await quickPickOf('local'),
        await toastFacts('local'),
        await docker('inspect', '-f', '{{.State.Running}}', name),
      ],
      [
        `Cannot attach to the container ${variable('HARNESS_DEVCONTAINER_IMAGE')} (${name}), it is not running.`,
        ['Close Remote', 'More Actions...', 'Start Container'],
        true,
        undefined,
        undefined,
        [],
        'false',
      ],
    );
  });
});
