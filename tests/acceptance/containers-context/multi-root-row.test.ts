/**
 * @fileoverview F-0901 AC-18 (card #5108): the row of a dev container opened from a workspace file that lists two
 * sub-folders of one folder, read from the connected window.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  startInWindow,
} from '../windows/harness.ts';
import {
  openWorkspaceWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {rowsWhen, VIEW} from '../windows/dev-containers-view.ts';
import {
  pageOf,
  rememberPageAt,
  rowContextMenu,
  rowInlineActions,
  rowTooltip,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** The name of the folder that holds the configuration, the workspace file and the two roots. */
const OUTER = 'c3894-merged';

/** What the connected row of a single-folder dev container offers in its menu, in order (5.0 step 6). */
const SINGLE_FOLDER_MENU = [
  'Show Details',
  'Inspect',
  'Show Container Log',
  'Close Workspace',
  'Reopen Folder Locally',
  'Rebuild Container',
];

describe('a dev container opened from a workspace file in the view (card #5108)', function () {
  this.timeout(900_000);

  it('F-0901 AC-18 (c3894-single-folder-row): the window of a workspace file that lists two sub-folders of one folder shows one merged row labelled with the outer folder, with the menu of a single-folder dev container and no child rows', async () => {
    const outer = devContainerFolder(OUTER, {name: 'Merged'});
    for (const root of ['root-a', 'root-b']) {
      mkdirSync(path.join(outer, root), {recursive: true});
    }
    const file = path.join(outer, `${OUTER}.code-workspace`);
    writeFileSync(
      file,
      JSON.stringify({folders: [{path: 'root-a'}, {path: 'root-b'}]}),
    );
    let remote = '';
    try {
      const local = await openWorkspaceWindow(file);
      // The window reloads in place into its container, so its page is the one the new name takes: another remote window
      // that is still open (an attached one of an earlier file) gives the title lookup two pages to choose from.
      const page = await pageOf(local);
      // In its container the window has no folders when its agent starts, so it is named after the workspace file's folder.
      remote = path.basename(outer);
      await startInWindow(local, 'remote-containers.reopenInContainer');
      await rememberPageAt(remote, page);
      await connectedToContainer(remote);
      const [containerId = ''] = await devContainersOf(outer);
      const {stdout} = await execFileAsync('docker', [
        'inspect',
        '-f',
        '{{.Name}}',
        containerId,
      ]);
      const container = stdout.trim().replace(/^\//, '');
      await inWindow(remote, 'workbench.view.remote');
      const rows = await rowsWhen(remote, shown =>
        shown.some(each => each.description === container),
      );
      const own = rows.filter(each => each.description === container);
      const labelled = rows.filter(each =>
        [OUTER, 'root-a', 'root-b'].includes(each.label),
      );
      deepStrictEqual(
        [
          own.map(each => [each.label, each.description, each.icon]),
          labelled.map(each => each.label),
          await rowInlineActions(remote, VIEW, OUTER),
          (await rowContextMenu(remote, VIEW, OUTER)).filter(
            item => item !== '',
          ),
          await rowTooltip(remote, VIEW, OUTER),
        ],
        [
          [[OUTER, container, 'vm-active.svg']],
          [OUTER],
          [],
          SINGLE_FOLDER_MENU,
          `${OUTER} (${container}) Connected`,
        ],
      );
    } finally {
      await closeWindow(remote).catch(() => undefined);
      await removeContainers(outer);
      rmSync(file, {force: true});
    }
  });
});
