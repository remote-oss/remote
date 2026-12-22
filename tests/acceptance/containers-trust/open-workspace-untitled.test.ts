/**
 * @fileoverview Open Workspace in Container from an untitled workspace in an untrusted window (card #5160, F-0404
 * AC-34): core's question about saving the workspace comes before the window is replaced, and the trust dialog only
 * after it.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeContained,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isOpen,
  openWindowNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  openUntitledWorkspace,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerFileDialog,
  dialogOf,
  folderDialogOpen,
  pageOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';

/** A dialog some window shows: the window's name and the dialog's message. */
interface OpenDialog {
  name: string;
  message: string;
  buttons: string[];
}

/** The dialogs the open windows show now, one at most for each window. */
async function openDialogs(): Promise<OpenDialog[]> {
  const shown: OpenDialog[] = [];
  for (const name of openWindowNames()) {
    const dialog = await dialogOf(name).catch(() => undefined);
    if (dialog !== undefined) {
      shown.push({name, message: dialog.message, buttons: [...dialog.buttons]});
    }
  }
  return shown;
}

/** Whether `dialog` is one of `earlier`, in the same window with the same message. */
function isAmong(dialog: OpenDialog, earlier: readonly OpenDialog[]): boolean {
  return earlier.some(
    each => each.name === dialog.name && each.message === dialog.message,
  );
}

describe('Open Workspace in Container from an untitled workspace that is not trusted (card #5160, F-0404 AC-34)', function () {
  this.timeout(900_000);

  it('F-0404 AC-34 (c5160-untitled-untrusted): in an untrusted untitled workspace, core’s save prompt comes in the original window before it is replaced and before the trust dialog; after Don’t Save the trust dialog asks, and Cancel leaves no container', async () => {
    const target = devContainerFolder('c3256-trust-target', {name: 'Trust'});
    const file = path.join(target, 'c3256-trust.code-workspace');
    writeFileSync(file, JSON.stringify({folders: [{path: '.'}]}));
    const base = path.join(variable('HARNESS_RUN_FOLDER'), 'c3256-trust-base');
    mkdirSync(path.join(base, 'first'), {recursive: true});
    mkdirSync(path.join(base, 'second'), {recursive: true});
    const windows: string[] = [];
    // A dialog an earlier row left in some window, the harness's own among them, is no part of this row: it is told on
    // stderr, and neither read as the row's own nor closed with the windows the row opened.
    const stale = await openDialogs();
    if (stale.length > 0) {
      process.stderr.write(
        `c5160-untitled-untrusted: dialogs open before the row: ${JSON.stringify(stale)}\n`,
      );
    }
    let seen: [string, string[], string[], boolean, string, string[], number];
    try {
      const window = await openUntitledWorkspace(
        path.join(base, 'first'),
        [path.join(base, 'second')],
        name => windows.push(name),
      );
      const pageBefore = await pageOf(window);
      void inWindow(window, 'remote-containers.openWorkspace').catch(
        () => undefined,
      );
      await waitFor('the file dialog', () => folderDialogOpen(window), 60_000);
      await answerFileDialog(window, file);
      const save = await waitForDialog(window, 120_000);
      const shownWithSave = (await openDialogs())
        .filter(each => !isAmong(each, stale))
        .map(each => each.message);
      const samePage = (await pageOf(window)) === pageBefore && isOpen(window);
      await answerDialog(window, "Don't Save");
      let trust: OpenDialog | undefined;
      await waitFor(
        'the trust dialog',
        async () => {
          trust = (await openDialogs()).find(each => !isAmong(each, stale));
          if (trust !== undefined) {
            windows.push(trust.name);
          }
          return trust !== undefined;
        },
        120_000,
      );
      await answerDialog(trust?.name ?? window, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 5000));
      seen = [
        save.message,
        [...save.buttons],
        shownWithSave,
        samePage,
        trust?.message ?? '',
        trust?.buttons ?? [],
        (await devContainersOf(target)).length,
      ];
    } finally {
      for (const name of windows) {
        if (isOpen(name)) {
          await closeContained(name, async each => {
            await answerDialog(each, "Don't Save");
          }).catch(() => undefined);
        }
      }
      await removeContainers(target);
    }
    deepStrictEqual(seen, [
      'Do you want to save your workspace configuration as a file?',
      coreButtons(["Don't Save", 'Cancel', 'Save']),
      ['Do you want to save your workspace configuration as a file?'],
      true,
      'Do you trust the authors of the files in this workspace?',
      coreButtons(['Manage', 'Cancel', 'Trust Workspace & Continue']),
      0,
    ]);
  });
});
