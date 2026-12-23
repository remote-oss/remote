/**
 * @fileoverview Clone Repository in Named Container Volume from a folder window that is not trusted (card #5488,
 * F-0702 AC-11): the Restricted Mode item shows until the folder is accepted, and goes with the window's reload.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {closeWindow, isOpen, isTrusted} from '../windows/harness.ts';
import {
  closeStrayWindows,
  openFolderWindow,
} from '../windows/folder-windows.ts';
import {hasStatusItem} from '../windows/renderer.ts';
import {cloneThroughFolderBox} from './clone-named-support.ts';
import {removeContainers, removeVolume} from './volume-docker.ts';

describe('Clone Repository in Named Container Volume in an untrusted folder window (card #5488)', function () {
  this.timeout(900_000);

  it('F-0702 AC-11 (c5488-restricted): in an untrusted folder window that shows the Restricted Mode item, pressing Enter in the folder box takes the item away as the window begins reloading into the clone, with the same title, indicator and notification as c152-clone-noop', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'c5488-restricted-'));
    try {
      const window = await openFolderWindow(folder);
      const trusted = await isTrusted(window);
      const itemShown = await hasStatusItem(window, 'status.workspaceTrust');
      const cloned = await cloneThroughFolderBox(window, 'c5488-restricted');
      const triggerOpen = isOpen(window);
      const cloneSuffix = cloned.sampled.bars.some(state =>
        state.includes(': Cloning Repository'),
      );
      const titleChanged = cloned.sampled.titles.includes(
        '[vscode-remote-try-node]',
      );
      const indicator = cloned.sampled.hosts.includes('Opening Remote...');
      deepStrictEqual(
        {
          trusted,
          itemShown,
          restrictedBefore: cloned.restrictedBefore,
          restrictedDuring: cloned.chrome.restricted,
          triggerOpen,
          titleChanged,
          indicator,
          cloneSuffix,
        },
        {
          trusted: false,
          itemShown: true,
          restrictedBefore: true,
          restrictedDuring: false,
          triggerOpen: false,
          titleChanged: true,
          indicator: true,
          cloneSuffix: true,
        },
      );
    } finally {
      await closeWindow('vscode-remote-try-node').catch(() => undefined);
      await closeStrayWindows();
      await removeContainers('c5488-restricted');
      await removeVolume('c5488-restricted');
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
