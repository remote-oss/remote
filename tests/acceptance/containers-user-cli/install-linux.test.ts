/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window whose HOME and PATH are the run's own (card #3828,
 * F-1201): the dialogs as the editor draws them, the link on the disk, and Copy CLI Path.
 */

import {deepStrictEqual} from 'node:assert';
import {lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {closeWindow, inWindow, variable, waitFor} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  dialogKindOf,
  primaryButtonOf,
  waitForDialog,
} from '../windows/renderer.ts';

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
const SECOND_LINE =
  "Try running 'devcontainer --help'\nNote: you may need to restart your shell for PATH changes to take effect";

/** What a dialog shows, as a row compares it. */
interface Shown {
  message: string;
  details: string;
  buttons: string[];
  primary: string | undefined;
  kind: string | undefined;
}

/** Waits for the dialog of window `name` whose message is `message`, and reads it. */
async function dialogShown(name: string, message: string): Promise<Shown> {
  await waitFor(
    `the dialog "${message}" in ${name}`,
    async () => (await waitForDialog(name)).message === message,
    60_000,
  );
  const dialog = await waitForDialog(name);
  return {
    message: dialog.message,
    details: dialog.details,
    buttons: [...dialog.buttons],
    primary: await primaryButtonOf(name),
    kind: await dialogKindOf(name),
  };
}

/** Runs the command in `name` without waiting: its dialog holds the call open. */
function runCommand(name: string): Promise<void> {
  const running = inWindow(name, 'remote-containers.installUserCLI');
  running.catch(() => undefined);
  return running.then(() => undefined);
}

describe('Install devcontainer CLI in a window with a home of its own (card #3828, F-1201)', function () {
  this.timeout(600_000);
  let folder = '';
  let name = '';

  before(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-'));
    name = await openFolderWindow(folder);
  });

  after(async () => {
    await closeWindow(name).catch(() => undefined);
    rmSync(folder, {recursive: true, force: true});
  });

  it('F-1201 AC-2, AC-3, AC-4, AC-59 (c3828-create): with ~/bin on the PATH the offer names it, Create makes the link to the launcher and the next run says it is there', async () => {
    const binFolder = path.join(HOME, 'bin');
    mkdirSync(binFolder, {recursive: true});
    const shown: Shown[] = [];
    void runCommand(name);
    shown.push(
      await dialogShown(name, 'The devcontainer CLI needs to be in your PATH'),
    );
    await answerDialog(name, 'Create');
    shown.push(
      await dialogShown(
        name,
        `The devcontainer CLI has been symlinked in ${binFolder}`,
      ),
    );
    await answerDialog(name, 'OK');
    void runCommand(name);
    shown.push(
      await dialogShown(
        name,
        `The devcontainer CLI is already symlinked in ${binFolder}`,
      ),
    );
    await answerDialog(name, 'OK');
    const link = path.join(binFolder, 'devcontainer');
    deepStrictEqual(
      [
        shown,
        lstatSync(link).isSymbolicLink(),
        readlinkSync(link).endsWith(path.join('cli-bin', 'devcontainer')),
      ],
      [
        [
          {
            message: 'The devcontainer CLI needs to be in your PATH',
            details: `Create a symlink in ${binFolder}?`,
            buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
            primary: 'Create',
            kind: 'info',
          },
          {
            message: `The devcontainer CLI has been symlinked in ${binFolder}`,
            details: SECOND_LINE,
            buttons: ['OK'],
            primary: 'OK',
            kind: 'info',
          },
          {
            message: `The devcontainer CLI is already symlinked in ${binFolder}`,
            details: SECOND_LINE,
            buttons: ['OK'],
            primary: 'OK',
            kind: 'info',
          },
        ],
        true,
        true,
      ],
    );
  });

  it('F-1201 AC-6, AC-8, AC-9 (c3828-copy): with neither folder the dialog offers Copy CLI Path alone, which confirms in two lines, and Cancel closes it with nothing changed', async () => {
    rmSync(path.join(HOME, 'bin'), {recursive: true, force: true});
    const shown: Shown[] = [];
    void runCommand(name);
    shown.push(
      await dialogShown(
        name,
        'The devcontainer CLI needs to be included your PATH',
      ),
    );
    await answerDialog(name, 'Copy CLI Path');
    shown.push(
      await dialogShown(
        name,
        'The devcontainer CLI path has been copied to the clipboard',
      ),
    );
    await answerDialog(name, 'OK');
    void runCommand(name);
    await dialogShown(
      name,
      'The devcontainer CLI needs to be included your PATH',
    );
    await answerDialog(name, 'Cancel');
    deepStrictEqual(shown, [
      {
        message: 'The devcontainer CLI needs to be included your PATH',
        details: '',
        buttons: coreButtons(['Cancel', 'Copy CLI Path']),
        primary: 'Copy CLI Path',
        kind: 'info',
      },
      {
        message: 'The devcontainer CLI path has been copied to the clipboard',
        details: `After adding to your PATH, try running 'devcontainer --help'\nNote: you may need to restart your shell for PATH changes to take effect`,
        buttons: ['OK'],
        primary: 'OK',
        kind: 'info',
      },
    ]);
  });
});
