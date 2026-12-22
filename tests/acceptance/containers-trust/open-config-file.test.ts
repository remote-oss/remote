/**
 * @fileoverview "Open Container Configuration File" in an untrusted folder (F-0812 AC-3, F-0301 AC-65, card #4295
 * part 2b): the file opens as a preview with no trust dialog, and the window stays in Restricted Mode.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  isTrusted,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dialogOf, editorTabNames, quickPickOf} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.openDevContainerFile';

describe('Open Container Configuration File in an untrusted folder (card #4295 part 2b)', function () {
  this.timeout(600_000);

  it('F-0812 AC-3, F-0301 AC-65 (c4295-untrusted-opens): in a folder that is not trusted the command opens the one configuration as a preview with no trust dialog and no picker, and the window stays in Restricted Mode', async () => {
    const folder = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c4295-untrusted-opens',
    );
    rmSync(folder, {recursive: true, force: true});
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      '{"name": "Untrusted", "image": "alpine"}',
    );
    const window = await openFolderWindow(folder);
    try {
      const trustedBefore = await isTrusted(window);
      await startInWindow(window, COMMAND);
      await waitFor(
        'the configuration to open as a preview tab',
        async () =>
          (await editorTabNames(window))
            .flat()
            .some(label => label === 'devcontainer.json, preview'),
        60_000,
      );
      deepStrictEqual(
        [
          trustedBefore,
          await isTrusted(window),
          await dialogOf(window),
          await quickPickOf(window),
        ],
        [false, false, undefined, undefined],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
