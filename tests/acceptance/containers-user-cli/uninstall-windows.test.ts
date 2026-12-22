/**
 * @fileoverview Install devcontainer CLI on a Windows client across an uninstall (card #5180, F-1201 AC-56): after Add
 * and the extension's uninstall, finalized by starting the editor again, the user's `Path` keeps every other entry in its
 * order. The row uninstalls the extension, so the file has a launch of its own.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {closeWindow} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {answerDialog} from '../windows/renderer.ts';
import {
  dialogShown,
  runCommand,
  uninstalledUntilFinalized,
} from './install-support.ts';
import {
  entriesOf,
  keepingPath,
  readPath,
  SEED,
  SEED_ENTRIES,
  writePath,
} from './windows-registry.ts';

const EXTENSION = 'remote-oss.remote-containers';

describe('Install devcontainer CLI on a Windows client across an uninstall (card #5180, F-1201 AC-56)', function () {
  this.timeout(1_800_000);
  let folder = '';
  let name = '';

  before(function () {
    // The Path of a Windows profile is in the registry; the rows of a Linux profile are lifecycle.test.ts's.
    if (process.platform !== 'win32') {
      this.skip();
    }
  });

  after(async () => {
    if (name !== '') {
      await closeWindow(name).catch(() => undefined);
    }
    if (folder !== '') {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-56 (c3828-win-uninstall): after Add and the extension’s uninstall, every other entry of the Path is unchanged in order, and the cli-bin entry is either gone or last, naming a folder that no longer exists', async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-win-uninst-'));
    await keepingPath(async () => {
      writePath(SEED);
      name = await openFolderWindow(folder);
      void runCommand(name);
      await dialogShown(
        name,
        'The devcontainer CLI needs to be added to your PATH',
      );
      await answerDialog(name, 'Add');
      await dialogShown(
        name,
        'The devcontainer CLI has been added to your PATH',
      );
      await answerDialog(name, 'OK');
      const added = entriesOf(readPath()?.value ?? '');
      const entry = added.at(-1) ?? '';
      await uninstalledUntilFinalized(name, EXTENSION);
      name = '';
      const kept = entriesOf(readPath()?.value ?? '');
      const others = kept.filter(each => each !== entry);
      deepStrictEqual(
        [
          others,
          kept.includes(entry)
            ? [kept.at(-1) === entry, existsSync(entry)]
            : 'removed',
        ],
        [SEED_ENTRIES, kept.includes(entry) ? [true, false] : 'removed'],
      );
    });
  });
});
