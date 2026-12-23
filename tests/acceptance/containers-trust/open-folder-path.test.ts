import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isTrusted,
  openWindowNames,
  variable,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {docker} from '../windows/attach-support.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  waitForQuickPick,
  waitForDialog,
} from '../windows/renderer.ts';

/** The generic error of the container set-up (S034) and the pick it leads to (S272, S256). */
const SETUP_ERROR = 'An error occurred setting up the container.';
const PICK_PLACEHOLDER = 'Pick an action to help resolve the problem.';

/** The names of the volumes the engine holds, sorted. */
async function volumes(): Promise<string[]> {
  return (await docker('volume', 'ls', '-q')).split('\n').sort();
}

/**
 * Starts Open Folder in Container in an untrusted local window of a folder with a configuration, with `target` as the
 * folder to open, and gives what the user sees until the pick is dismissed and what the window is afterwards.
 */
async function pathRefused(label: string, target: string): Promise<unknown> {
  const folder = devContainerFolder(label, {name: label});
  const name = await openFolderWindow(folder);
  const windowsBefore = openWindowNames();
  const foldersBefore = (await windowState(name)).folders;
  const volumesBefore = await volumes();
  try {
    const running = inWindow(name, 'remote-containers.openFolder', {
      path: target,
    });
    running.catch(() => undefined);
    const error = await waitForDialog(name, 120_000);
    await answerDialog(name, 'OK');
    const pick = await waitForQuickPick(name, 60_000);
    await pressEscape(name);
    await running.catch(() => undefined);
    return {
      error,
      pick,
      dialogAfter: await dialogOf(name),
      windows: openWindowNames().filter(each => !windowsBefore.includes(each)),
      remoteName: (await windowState(name)).remoteName,
      sameFolders:
        JSON.stringify((await windowState(name)).folders) ===
        JSON.stringify(foldersBefore),
      sameVolumes:
        JSON.stringify(await volumes()) === JSON.stringify(volumesBefore),
      trusted: await isTrusted(name),
      containers: await devContainersOf(folder),
    };
  } finally {
    await closeWindow(name).catch(() => undefined);
  }
}

describe('Open Folder in Container given a path that is not a folder, in an untrusted window (card #5718, F-0109 AC-36)', function () {
  this.timeout(600_000);

  it('F-0109 AC-36 (c5718-path-file): a path that names a regular file ends in the error S034 with OK, no trust dialog, and OK leads to the pick with Open Documentation; the window and the file stay as they were', async () => {
    const file = path.join(variable('HARNESS_RUN_FOLDER'), 'c5718-a-file.txt');
    writeFileSync(file, 'text');
    const seen = await pathRefused('c5718-path-file', file);
    deepStrictEqual(
      [seen, readFileSync(file, 'utf8')],
      [
        {
          error: {message: '', details: SETUP_ERROR, buttons: ['OK']},
          pick: {placeholder: PICK_PLACEHOLDER, items: ['Open Documentation']},
          dialogAfter: undefined,
          windows: [],
          remoteName: null,
          sameFolders: true,
          sameVolumes: true,
          trusted: false,
          containers: [],
        },
        'text',
      ],
    );
  });

  it('F-0109 AC-36 (c5718-path-missing): a path that names no folder ends in the same error and pick, and no folder is created at that path', async () => {
    const missing = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c5718-not-there',
    );
    const seen = await pathRefused('c5718-path-missing', missing);
    deepStrictEqual(
      [seen, existsSync(missing)],
      [
        {
          error: {message: '', details: SETUP_ERROR, buttons: ['OK']},
          pick: {placeholder: PICK_PLACEHOLDER, items: ['Open Documentation']},
          dialogAfter: undefined,
          windows: [],
          remoteName: null,
          sameFolders: true,
          sameVolumes: true,
          trusted: false,
          containers: [],
        },
        false,
      ],
    );
  });
});
