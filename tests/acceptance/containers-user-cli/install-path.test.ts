/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window whose PATH is a row's own (card #5182, F-1201):
 * the search reads the window's PATH by its exact text, takes the home names in their order, and offers the first
 * folder it finds there.
 */

import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeWindow,
  relaunchEditor,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog} from '../windows/renderer.ts';
import {
  CLI_BIN,
  dialogShown,
  launcherName,
  runCommand,
  secondLine,
} from './install-support.ts';

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
const RUN_PATH = variable('HARNESS_RUN_PATH');

/** Restarts the editor with `value` as PATH, opens a folder window and gives its name. */
async function windowWithPath(value: string, reason: string): Promise<string> {
  await relaunchEditor({PATH: value}, reason);
  return openFolderWindow(mkdtempSync(path.join(os.tmpdir(), 'c3828p-')));
}

describe('Install devcontainer CLI in a window with a PATH of its own (card #5182, F-1201)', function () {
  this.timeout(900_000);

  before(function () {
    // The rows of a Linux PATH: on Windows the command offers Add to PATH, whose rows are the Windows file's (#5180).
    if (process.platform === 'win32') {
      this.skip();
    }
  });

  after(async () => {
    if (process.platform !== 'win32') {
      await relaunchEditor({}, 'the launch PATH');
    }
  });

  it('F-1201 AC-18 (c3828-order): with both home folders on the PATH and empty, the offer names the bin folder', async () => {
    const homeBin = path.join(HOME, 'bin');
    const localBin = path.join(HOME, '.local', 'bin');
    mkdirSync(homeBin, {recursive: true});
    mkdirSync(localBin, {recursive: true});
    let name = '';
    try {
      name = await windowWithPath(
        `${localBin}:${homeBin}:${RUN_PATH}`,
        'the row PATH with the local folder first',
      );
      void runCommand(name);
      const first = await dialogShown(
        name,
        'The devcontainer CLI needs to be in your PATH',
      );
      await answerDialog(name, 'Cancel');
      await closeWindow(name).catch(() => undefined);

      name = await windowWithPath(
        `${homeBin}:${localBin}:${RUN_PATH}`,
        'the row PATH with the bin folder first',
      );
      void runCommand(name);
      const second = await dialogShown(
        name,
        'The devcontainer CLI needs to be in your PATH',
      );
      await answerDialog(name, 'Cancel');
      const offer = {
        message: 'The devcontainer CLI needs to be in your PATH',
        details: [`Create a symlink in ${homeBin}?`],
        buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
        primary: 'Create',
        kind: 'info',
      };
      deepStrictEqual([first, second], [offer, offer]);
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(homeBin, {recursive: true, force: true});
      rmSync(localBin, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-27 (c3828-other-folder): with a folder of its own as the only PATH entry, the dialog offers Copy CLI Path alone', async () => {
    const other = path.join(HOME, 'other');
    mkdirSync(other, {recursive: true});
    let name = '';
    try {
      name = await windowWithPath(other, 'the row PATH');
      void runCommand(name);
      const shown = await dialogShown(
        name,
        'The devcontainer CLI needs to be included your PATH',
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(shown, {
        message: '',
        details: ['The devcontainer CLI needs to be included your PATH'],
        buttons: coreButtons(['Cancel', 'Copy CLI Path']),
        primary: 'Copy CLI Path',
        kind: 'info',
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(other, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-28 (c3828-local-off-path): with the bin folder named but missing and the local one off the PATH, the dialog offers Copy CLI Path alone', async () => {
    const homeBin = path.join(HOME, 'bin');
    const localBin = path.join(HOME, '.local', 'bin');
    mkdirSync(localBin, {recursive: true});
    let name = '';
    try {
      name = await windowWithPath(`${homeBin}:${RUN_PATH}`, 'the row PATH');
      void runCommand(name);
      const shown = await dialogShown(
        name,
        'The devcontainer CLI needs to be included your PATH',
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(shown, {
        message: '',
        details: ['The devcontainer CLI needs to be included your PATH'],
        buttons: coreButtons(['Cancel', 'Copy CLI Path']),
        primary: 'Copy CLI Path',
        kind: 'info',
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(localBin, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-53 (c3828-file-at-bin-off-path): with a file at the bin folder the PATH does not name, the offer names the local folder', async () => {
    const homeBin = path.join(HOME, 'bin');
    const localBin = path.join(HOME, '.local', 'bin');
    mkdirSync(localBin, {recursive: true});
    writeFileSync(homeBin, '');
    let name = '';
    try {
      name = await windowWithPath(`${localBin}:${RUN_PATH}`, 'the row PATH');
      void runCommand(name);
      const offer = await dialogShown(
        name,
        'The devcontainer CLI needs to be in your PATH',
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(offer, {
        message: 'The devcontainer CLI needs to be in your PATH',
        details: [`Create a symlink in ${localBin}?`],
        buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
        primary: 'Create',
        kind: 'info',
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(homeBin, {recursive: true, force: true});
      rmSync(localBin, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-60 (c3828-trailing-slash): a trailing slash on the PATH entry leaves the folder unnamed, and without one the offer names it', async () => {
    const homeBin = path.join(HOME, 'bin');
    const localBin = path.join(HOME, '.local', 'bin');
    let name = '';
    try {
      mkdirSync(homeBin, {recursive: true});
      name = await windowWithPath(
        `${homeBin}/:${RUN_PATH}`,
        'the PATH with a trailing slash',
      );
      void runCommand(name);
      const first = await dialogShown(
        name,
        'The devcontainer CLI needs to be included your PATH',
      );
      await answerDialog(name, 'Cancel');
      await closeWindow(name).catch(() => undefined);
      rmSync(homeBin, {recursive: true, force: true});

      mkdirSync(homeBin, {recursive: true});
      name = await windowWithPath(
        `${homeBin}:${RUN_PATH}`,
        'the PATH without the slash',
      );
      void runCommand(name);
      const second = await dialogShown(
        name,
        'The devcontainer CLI needs to be in your PATH',
      );
      await answerDialog(name, 'Cancel');
      await closeWindow(name).catch(() => undefined);
      rmSync(homeBin, {recursive: true, force: true});

      await waitFor(
        'the activation to write the quality record',
        () => existsSync(path.join(CLI_BIN, 'vscode-quality')),
        120_000,
      );
      const launcher = launcherName();
      await waitFor(
        'the activation to write the launcher',
        () => existsSync(path.join(CLI_BIN, launcher)),
        120_000,
      );
      mkdirSync(localBin, {recursive: true});
      symlinkSync(path.join(CLI_BIN, launcher), path.join(localBin, launcher));
      name = await windowWithPath(
        `${localBin}/:${RUN_PATH}`,
        'the PATH with a trailing slash on the local folder',
      );
      void runCommand(name);
      const third = await dialogShown(
        name,
        'The devcontainer CLI needs to be included your PATH',
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        [first, second, third],
        [
          {
            message: '',
            details: ['The devcontainer CLI needs to be included your PATH'],
            buttons: coreButtons(['Cancel', 'Copy CLI Path']),
            primary: 'Copy CLI Path',
            kind: 'info',
          },
          {
            message: 'The devcontainer CLI needs to be in your PATH',
            details: [`Create a symlink in ${homeBin}?`],
            buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
            primary: 'Create',
            kind: 'info',
          },
          {
            message: '',
            details: ['The devcontainer CLI needs to be included your PATH'],
            buttons: coreButtons(['Cancel', 'Copy CLI Path']),
            primary: 'Copy CLI Path',
            kind: 'info',
          },
        ],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(homeBin, {recursive: true, force: true});
      rmSync(localBin, {recursive: true, force: true});
    }
  });

  it('F-1201 AC-13 (c3828-foreign-earlier): with a foreign devcontainer executable earlier on the PATH, the dialog says the link in the bin folder is already there', async () => {
    const foreign = path.join(HOME, 'foreign');
    const homeBin = path.join(HOME, 'bin');
    const localBin = path.join(HOME, '.local', 'bin');
    let name = '';
    try {
      await waitFor(
        'the activation to write the quality record',
        () => existsSync(path.join(CLI_BIN, 'vscode-quality')),
        120_000,
      );
      const launcher = launcherName();
      await waitFor(
        'the activation to write the launcher',
        () => existsSync(path.join(CLI_BIN, launcher)),
        120_000,
      );
      // The foreign executables carry the CLI's name and this build's launcher's name.
      mkdirSync(foreign, {recursive: true});
      for (const executable of ['devcontainer', launcher]) {
        const foreignExecutable = path.join(foreign, executable);
        writeFileSync(foreignExecutable, '#!/bin/sh\necho foreign\n');
        chmodSync(foreignExecutable, 0o755);
      }
      mkdirSync(homeBin, {recursive: true});
      symlinkSync(path.join(CLI_BIN, launcher), path.join(homeBin, launcher));
      name = await windowWithPath(
        `${foreign}:${homeBin}:${localBin}:${RUN_PATH}`,
        'the PATH with a foreign folder first',
      );
      void runCommand(name);
      const shown = await dialogShown(
        name,
        `The devcontainer CLI is already symlinked in ${homeBin}`,
      );
      await answerDialog(name, 'OK');
      deepStrictEqual(shown, {
        message: `The devcontainer CLI is already symlinked in ${homeBin}`,
        details: secondLine(launcher),
        buttons: ['OK'],
        primary: 'OK',
        kind: 'info',
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
      rmSync(foreign, {recursive: true, force: true});
      rmSync(homeBin, {recursive: true, force: true});
    }
  });
});
