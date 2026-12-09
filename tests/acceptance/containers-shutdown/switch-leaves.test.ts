/**
 * @fileoverview What Switch Container does to the container it leaves (F-0417 AC-55): the left container is stopped
 * when its configuration says so, and left running when it says none.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  devContainersOf,
  inWindow,
  runLabelArguments,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  chooseQuickPickItem,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {stayedRunning, stoppedWithin, watched} from './support.ts';

const SWITCH = 'remote-containers.switchContainer';
const MAIN = '.devcontainer/devcontainer.json';
const OTHER = '.devcontainer/other/devcontainer.json';

/** Writes the configuration `file` of `folder`, named `name`, on the run's image and labels, with `extra`. */
function configured(
  folder: string,
  file: string,
  name: string,
  extra: Readonly<Record<string, unknown>> = {},
): void {
  const target = path.join(folder, file);
  mkdirSync(path.dirname(target), {recursive: true});
  writeFileSync(
    target,
    JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      ...extra,
    }),
  );
}

describe('Switch Container leaves the first container as its configuration says (F-0417 AC-55)', function () {
  this.timeout(900_000);

  it('F-0417 AC-55 (c166-leaves): Switch Container to the second configuration connects the window to the second configuration’s container and leaves the first Exited (0) 10 to 15 s later, and the first stays Up when its configuration says none', async () => {
    const results: Array<{title: boolean; containers: number; left: boolean}> =
      [];
    for (const shutdownAction of [undefined, 'none']) {
      const label = shutdownAction ?? 'default';
      const folder = path.join(
        variable('HARNESS_RUN_FOLDER'),
        `c166-leaves-${label}`,
      );
      configured(
        folder,
        MAIN,
        'Main',
        shutdownAction === undefined ? {} : {shutdownAction},
      );
      configured(folder, OTHER, 'Other');
      const window = await openFolderWindow(folder);
      try {
        const opening = inWindow(window, 'remote-containers.reopenInContainer');
        await waitForQuickPick(window, 60_000);
        await chooseQuickPickItem(window, 'Main');
        await opening.catch(() => undefined);
        await connectedToContainer(window, 300_000);
        const [first = ''] = await devContainersOf(folder);
        const switching = inWindow(window, SWITCH);
        await waitForQuickPick(window, 60_000);
        await chooseQuickPickItem(window, 'Other');
        const watching = watched(
          first,
          shutdownAction === undefined ? 25 : 40,
          Date.now(),
        );
        await switching.catch(() => undefined);
        await connectedToContainer(window, 300_000);
        const outcome = await watching;
        results.push({
          title: (await windowTitle(window)).includes('Other'),
          containers: (await devContainersOf(folder)).length,
          left:
            shutdownAction === undefined
              ? stoppedWithin(outcome, 0)
              : stayedRunning(outcome),
        });
      } finally {
        await closeWindow(window).catch(() => undefined);
        await removeContainers(folder);
      }
    }
    deepStrictEqual(results, [
      {title: true, containers: 2, left: true},
      {title: true, containers: 2, left: true},
    ]);
  });
});
