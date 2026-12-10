/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window whose HOME and PATH are the run's own (card #3828,
 * F-1201): the dialogs as the editor draws them, the link on the disk, and Copy CLI Path.
 */

import {deepStrictEqual} from 'node:assert';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {closeWindow, variable} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog, dialogOf} from '../windows/renderer.ts';
import {
  dialogShown,
  runCommand,
  secondLine,
  type Shown,
} from './install-support.ts';

/** How long a closed dialog is watched for something to follow it. */
const SETTLE_MILLISECONDS = 3000;

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
describe('Install devcontainer CLI in a window with a home of its own (card #3828, F-1201)', function () {
  this.timeout(600_000);
  let folder = '';
  let name = '';

  before(async function () {
    // The rows of a Linux home: on Windows the command offers Add to PATH, whose rows are the Windows file's (#5180).
    if (process.platform === 'win32') {
      this.skip();
    }
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-'));
    name = await openFolderWindow(folder);
  });

  after(async () => {
    if (name !== '') {
      await closeWindow(name).catch(() => undefined);
    }
    if (folder !== '') {
      rmSync(folder, {recursive: true, force: true});
    }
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
    const [command] = readdirSync(binFolder);
    const link = path.join(binFolder, command ?? 'devcontainer');
    deepStrictEqual(
      [
        shown,
        lstatSync(link).isSymbolicLink(),
        readlinkSync(link).endsWith(path.join('cli-bin', command ?? '')),
      ],
      [
        [
          {
            message: 'The devcontainer CLI needs to be in your PATH',
            details: [`Create a symlink in ${binFolder}?`],
            buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
            primary: 'Create',
            kind: 'info',
          },
          {
            message: `The devcontainer CLI has been symlinked in ${binFolder}`,
            details: secondLine(command ?? ''),
            buttons: ['OK'],
            primary: 'OK',
            kind: 'info',
          },
          {
            message: `The devcontainer CLI is already symlinked in ${binFolder}`,
            details: secondLine(command ?? ''),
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
    const homeBefore = readdirSync(HOME, {recursive: true}).sort();
    await answerDialog(name, 'Cancel');
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    const afterCancel = [
      await dialogOf(name),
      readdirSync(HOME, {recursive: true}).sort(),
    ];
    void runCommand(name);
    const again = await dialogShown(
      name,
      'The devcontainer CLI needs to be included your PATH',
    );
    await answerDialog(name, 'Cancel');
    const copied = shown[1];
    const command =
      /try running '(devcontainer(?:-insiders)?) --help'$/u.exec(
        copied?.details[0] ?? '',
      )?.[1] ?? '';
    deepStrictEqual(
      [...shown, afterCancel, again],
      [
        {
          message: '',
          details: ['The devcontainer CLI needs to be included your PATH'],
          buttons: coreButtons(['Cancel', 'Copy CLI Path']),
          primary: 'Copy CLI Path',
          kind: 'info',
        },
        {
          message: 'The devcontainer CLI path has been copied to the clipboard',
          details: [
            `After adding to your PATH, try running '${command} --help'`,
            'Note: you may need to restart your shell for PATH changes to take effect',
          ],
          buttons: ['OK'],
          primary: 'OK',
          kind: 'info',
        },
        [undefined, homeBefore],
        shown[0],
      ],
    );
  });
});
