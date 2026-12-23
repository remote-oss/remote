/**
 * @fileoverview F-0603 AC-22 (#5469): with no Docker program at the setting of Dev Containers, the two row items of
 * Container Tools give the dialog of the missing engine and create nothing. Rows are prefixed `c5469-`.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {docker, removeGroup, started} from '../windows/attach-support.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {openWindowNames, runScopedName, variable} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  quickPickOf,
  rememberPage,
  rowMenuAction,
  statusBarText,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  ATTACH,
  CONTAINERS_VIEW,
  containerRowLabel,
  dockerObjects,
  EXPLORE,
  GROUP,
  VOLUMES_VIEW,
  volumeRowLabel,
} from '../windows/tools-views.ts';

/** The setting that names the Docker program of Dev Containers. */
const DOCKER_PATH = 'dev.containers.dockerPath';

/** What the dialog of a missing engine says and offers, in the form of the client's platform. */
const MISSING = missingDockerReading('docker');

/** The first line of the attach warning, which the first attach of a launch shows before anything else. */
const ATTACH_WARNING = 'Attaching to a container may execute arbitrary code.';

describe('F-0603 the row items with no Docker program (#5469)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await setUserSetting(DOCKER_PATH, undefined);
    await removeGroup(GROUP);
  });

  /** Clicks `item` on `row` of `view` with the missing program set, and reads what the window shows and what exists then. */
  async function clickedWithNoProgram(
    suffix: string,
    view: string,
    item: string,
  ): Promise<unknown[]> {
    const name = runScopedName(`c5469-missing-${suffix}`);
    const volume = runScopedName(`c5469-missing-volume-${suffix}`);
    await started(name, GROUP);
    await docker('volume', 'create', volume);
    try {
      const label =
        view === CONTAINERS_VIEW.title
          ? await containerRowLabel(name)
          : await volumeRowLabel(volume);
      await setUserSetting(
        DOCKER_PATH,
        path.join(variable('HARNESS_RUN_FOLDER'), 'no-such-docker'),
      );
      const before = [
        openWindowNames().length,
        await dockerObjects(),
        await statusBarText('local', 'status.host'),
      ];
      await rowMenuAction('local', view, label, item);
      let shown = await waitForDialog('local', 60_000);
      if (shown.message === ATTACH_WARNING) {
        await answerDialog('local', 'Got It');
        shown = await waitForDialog('local', 60_000);
      }
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      return [
        shown.message,
        shown.buttons,
        await dialogOf('local'),
        await quickPickOf('local'),
        [
          openWindowNames().length,
          await dockerObjects(),
          await statusBarText('local', 'status.host'),
        ],
        before,
      ];
    } finally {
      await docker('volume', 'rm', '-f', volume);
    }
  }

  it('F-0603 AC-22 (c5469-missing-docker-attach): Attach Visual Studio Code with a missing Docker program gives the dialog of the missing engine, opens no window and creates no Docker object', async () => {
    const facts = await clickedWithNoProgram(
      'attach',
      CONTAINERS_VIEW.title,
      ATTACH,
    );
    deepStrictEqual(
      [facts[0], facts[1], facts[2], facts[3], facts[4]],
      [MISSING.message, MISSING.buttons, undefined, undefined, facts[5]],
    );
  });

  it('F-0603 AC-22 (c5469-missing-docker-explore): Explore in a Dev Container with a missing Docker program gives the dialog of the missing engine, the window does not navigate and no Docker object is created', async () => {
    const facts = await clickedWithNoProgram(
      'explore',
      VOLUMES_VIEW.title,
      EXPLORE,
    );
    deepStrictEqual(
      [facts[0], facts[1], facts[2], facts[3], facts[4]],
      [MISSING.message, MISSING.buttons, undefined, undefined, facts[5]],
    );
  });
});
