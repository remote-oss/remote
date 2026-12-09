/**
 * @fileoverview The `cli-bin` folder of the extension's global storage in a profile that is new when the launch starts
 * (card #5190, F-1201 AC-29 and AC-30): the launchers written by the activation alone, and what a restart does to them.
 * This file runs before the others of the launch, so that no command of the extension has run in the profile yet.
 */

import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeWindow,
  inWindow,
  relaunchEditor,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';

/** The folder the extension's activation writes. */
const CLI_BIN = path.join(
  variable('HARNESS_USER_DATA'),
  'User',
  'globalStorage',
  'remote-oss.remote-containers',
  'cli-bin',
);

/** The record of the extension's install location, which keys the launchers. */
const EXTENSION_RECORD = 'remote-containers-path';

/** How long a restart that changes nothing is watched for a rewrite. */
const SETTLE_MILLISECONDS = 8000;

/** The name, inode and modification time of every file of the folder, a temporary file of a write in progress left out. */
function snapshot(): Record<string, {inode: number; modified: number}> {
  return Object.fromEntries(
    readdirSync(CLI_BIN)
      .filter(file => !file.endsWith('.tmp'))
      .sort()
      .map(file => {
        const state = statSync(path.join(CLI_BIN, file), {bigint: false});
        return [file, {inode: state.ino, modified: state.mtimeMs}];
      }),
  );
}

/** The name of the launcher: the editor's quality decides it. */
function launcherName(): string {
  return readFileSync(path.join(CLI_BIN, 'vscode-quality'), 'utf8') ===
    'insider'
    ? 'devcontainer-insiders'
    : 'devcontainer';
}

/** Opens a window on a new folder after a restart and returns its name once its agent has activated. */
async function windowAfterRestart(): Promise<string> {
  return openFolderWindow(mkdtempSync(path.join(os.tmpdir(), 'c5190-')));
}

describe('The cli-bin folder of a new profile (card #5190, F-1201 AC-29, AC-30)', function () {
  this.timeout(900_000);
  let name = '';

  before(async () => {
    name = await openFolderWindow(
      mkdtempSync(path.join(os.tmpdir(), 'c5190-')),
    );
  });

  after(async () => {
    await closeWindow(name).catch(() => undefined);
  });

  it('F-1201 AC-29 (c5190-written-part): once a window has started and the extension has activated, cli-bin holds the executable launcher and its .cmd, and running Install devcontainer CLI does not rewrite the folder', async () => {
    await waitFor(
      'the activation to write the launchers',
      () => existsSync(path.join(CLI_BIN, `${launcherName()}.cmd`)),
      120_000,
    ).catch(async () =>
      waitFor(
        'the activation to write the quality record',
        () => existsSync(path.join(CLI_BIN, 'vscode-quality')),
        120_000,
      ),
    );
    const launcher = launcherName();
    const written = snapshot();
    const mode = statSync(path.join(CLI_BIN, launcher)).mode;
    const running = inWindow(name, 'remote-containers.installUserCLI');
    running.catch(() => undefined);
    await waitForDialog(name);
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        launchers: [launcher, `${launcher}.cmd`].map(file =>
          existsSync(path.join(CLI_BIN, file)),
        ),
        executable:
          process.platform === 'win32' ? true : (mode & 0o111) === 0o111,
        afterInstall: snapshot(),
      },
      {launchers: [true, true], executable: true, afterInstall: written},
    );
  });

  it('F-1201 AC-30 (c5190-rewrites): a restart with nothing changed rewrites no file; with the folder deleted the files are written again at the same path; with the record of the install location not matching they are written again at the same path', async () => {
    await closeWindow(name).catch(() => undefined);
    const before = snapshot();
    await relaunchEditor({}, 'a restart with nothing changed');
    name = await windowAfterRestart();
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    const unchanged = snapshot();
    const launcher = launcherName();
    await closeWindow(name).catch(() => undefined);
    rmSync(CLI_BIN, {recursive: true, force: true});
    await relaunchEditor({}, 'a restart after the folder was deleted');
    name = await windowAfterRestart();
    await waitFor(
      'the files to be written again',
      () => existsSync(path.join(CLI_BIN, `${launcher}.cmd`)),
      120_000,
    );
    const rewritten = readdirSync(CLI_BIN).sort();
    await closeWindow(name).catch(() => undefined);
    const recreated = snapshot();
    writeFileSync(path.join(CLI_BIN, EXTENSION_RECORD), '/another/install');
    await new Promise(resolve => setTimeout(resolve, 1000));
    await relaunchEditor({}, 'a restart with a record that does not match');
    name = await windowAfterRestart();
    await waitFor(
      'the record to be written again',
      () =>
        readFileSync(path.join(CLI_BIN, EXTENSION_RECORD), 'utf8') !==
        '/another/install',
      120_000,
    );
    const afterRecord = snapshot();
    deepStrictEqual(
      {
        unchanged,
        deletedBack: rewritten,
        recordNewer: [launcher, `${launcher}.cmd`].map(
          file =>
            (afterRecord[file]?.modified ?? 0) >
            (recreated[file]?.modified ?? 0),
        ),
        sameFiles: Object.keys(afterRecord),
      },
      {
        unchanged: before,
        deletedBack: Object.keys(before),
        recordNewer: [true, true],
        sameFiles: Object.keys(before),
      },
    );
    mkdirSync(CLI_BIN, {recursive: true});
  });
});
