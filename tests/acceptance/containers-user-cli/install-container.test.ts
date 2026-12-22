/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window connected to a dev container (card #5186, F-1201
 * AC-16, AC-1): the command is the editor's, so it asks and links on the host, and nothing appears in the container.
 */

import {deepStrictEqual} from 'node:assert';
import {lstatSync, mkdirSync, readdirSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {inContainer} from '../windows/attach-support.ts';
import {runFromPalette} from '../windows/palette.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {
  dialogShown,
  extensionNoticesOf,
  secondLine,
  type Shown,
} from './install-support.ts';

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');

const MARKER = '/tmp/c5186-marker';

/** The command's title in the palette. */
const TITLE = 'Dev Containers: Install devcontainer CLI';

describe('Install devcontainer CLI in a window connected to a dev container (card #5186, F-1201)', function () {
  this.timeout(900_000);
  let folder = '';
  let name = '';
  let containerId = '';

  before(async () => {
    folder = devContainerFolder('c5186-container');
    name = await openFolderWindow(folder);
    // The launch has workspace trust on, so the first reopen asks it.
    const reopening = reopenInContainer(name);
    await waitForDialog(name);
    await answerDialog(name, 'Trust Folder & Continue');
    await reopening;
    [containerId = ''] = await devContainersOf(folder);
    await inContainer(containerId, `touch ${MARKER}`);
  });

  after(async () => {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder);
    rmSync(HOME, {recursive: true, force: true});
  });

  it('F-1201 AC-16, AC-1 (c5186-container): the command is the same in a window connected to a dev container, on an SSH host, in WSL and in a tunnel (WSL and tunnel by convergence: ui-kind, manifest row F-0101.BR-3); run from the palette in the dev container window it shows no trust prompt and no Docker notice first, asks with the editor’s own dialog, Create links the launcher in the host’s ~/bin, and nothing named devcontainer appears in the container', async () => {
    const binFolder = path.join(HOME, 'bin');
    mkdirSync(binFolder, {recursive: true});
    const shown: Shown[] = [];
    await runFromPalette(name, TITLE);
    shown.push(
      await dialogShown(name, 'The devcontainer CLI needs to be in your PATH'),
    );
    const dockerNotices = (await extensionNoticesOf(name)).filter(text =>
      /docker/iu.test(text),
    );
    await answerDialog(name, 'Create');
    shown.push(
      await dialogShown(
        name,
        `The devcontainer CLI has been symlinked in ${binFolder}`,
      ),
    );
    await answerDialog(name, 'OK');
    const [command = ''] = readdirSync(binFolder);
    deepStrictEqual(
      [
        shown.map(each => [each.message, each.details, each.buttons.length]),
        dockerNotices,
        lstatSync(path.join(binFolder, command)).isSymbolicLink(),
        await inContainer(
          containerId,
          `find / -xdev -name 'devcontainer*' -newer ${MARKER} 2>/dev/null | wc -l`,
        ),
      ],
      [
        [
          [
            'The devcontainer CLI needs to be in your PATH',
            [`Create a symlink in ${binFolder}?`],
            3,
          ],
          [
            `The devcontainer CLI has been symlinked in ${binFolder}`,
            secondLine(command),
            1,
          ],
        ],
        [],
        true,
        '0',
      ],
    );
  });
});
