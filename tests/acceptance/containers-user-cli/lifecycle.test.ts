/**
 * @fileoverview Install devcontainer CLI across an uninstall and a reinstall of the extension on Linux (card #5185,
 * F-1201 AC-54, AC-55). The file is the only one of its launch: the first row uninstalls the extension the launch's
 * other files need, and the second puts it back.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {closeWindow, variable, waitFor} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {answerDialog} from '../windows/renderer.ts';
import {
  dialogShown,
  packagedContainers,
  reinstalled,
  runCommand,
  storageFolderOf,
  uninstalledUntilFinalized,
} from './install-support.ts';

const EXTENSION = 'remote-oss.remote-containers';
const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
const HOME_BIN = path.join(HOME, 'bin');
const LOCAL_BIN = path.join(HOME, '.local', 'bin');

/** What a folder's entries are, each by name: its kind, size and time, and its target or its content. */
function entriesOf(folder: string): Record<string, unknown> {
  return Object.fromEntries(
    readdirSync(folder)
      .sort()
      .map(entry => {
        const full = path.join(folder, entry);
        const state = lstatSync(full);
        return [
          entry,
          {
            link: state.isSymbolicLink(),
            size: state.size,
            modified: state.mtimeMs,
            content: state.isSymbolicLink()
              ? readlinkSync(full)
              : readFileSync(full, 'utf8'),
          },
        ];
      }),
  );
}

describe('Install devcontainer CLI across an uninstall and a reinstall (card #5185, F-1201 AC-54, AC-55)', function () {
  this.timeout(1_800_000);
  let name = '';
  let folder = '';
  let linkKept = false;
  let linkName = '';

  before(async function () {
    // The rows are a Linux profile's: the link is a symlink in ~/.local/bin.
    if (process.platform === 'win32') {
      this.skip();
    }
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-lifecycle-'));
    mkdirSync(LOCAL_BIN, {recursive: true});
    name = await openFolderWindow(folder);
  });

  after(async () => {
    await closeWindow(name).catch(() => undefined);
    rmSync(folder, {recursive: true, force: true});
  });

  it('F-1201 AC-54 (c3828-uninstall): after the extension is uninstalled and the editor has started until its global-storage folder is gone, nothing in ~/bin or ~/.local/bin was created, removed or changed but the link, which is kept or removed', async () => {
    void runCommand(name);
    await dialogShown(name, 'The devcontainer CLI needs to be in your PATH');
    await answerDialog(name, 'Create');
    await dialogShown(
      name,
      `The devcontainer CLI has been symlinked in ${LOCAL_BIN}`,
    );
    await answerDialog(name, 'OK');
    // The link is named after the editor's launcher (`devcontainer-insiders` in an Insiders editor).
    [linkName = 'devcontainer'] = readdirSync(LOCAL_BIN);
    const link = path.join(LOCAL_BIN, linkName);
    // What the row adds after the Create: a file and a link of its own, and a regular file under the link's name in ~/bin.
    mkdirSync(HOME_BIN, {recursive: true});
    writeFileSync(path.join(LOCAL_BIN, 'keep-me'), 'mine\n');
    symlinkSync('/bin/true', path.join(HOME_BIN, 'keep-link'));
    writeFileSync(path.join(HOME_BIN, linkName), 'not the link\n');
    const before = {home: entriesOf(HOME_BIN), local: entriesOf(LOCAL_BIN)};
    await uninstalledUntilFinalized(name, EXTENSION);
    const after = {home: entriesOf(HOME_BIN), local: entriesOf(LOCAL_BIN)};
    const {[linkName]: linkBefore, ...localBefore} = before.local;
    const {[linkName]: linkAfter, ...localAfter} = after.local;
    linkKept = linkAfter !== undefined;
    name = await openFolderWindow(folder);
    deepStrictEqual(
      [
        after.home,
        localAfter,
        linkAfter === undefined ? linkBefore : linkAfter,
        existsSync(link),
        existsSync(storageFolderOf(EXTENSION)),
      ],
      [before.home, localBefore, linkBefore, false, false],
    );
  });

  it('F-1201 AC-55 (c3828-reinstall): with the link kept, installing the extension again recreates cli-bin at the same path, devcontainer --version through the link prints the bundled CLI’s version and the command says the CLI is already symlinked in ~/.local/bin', async () => {
    if (!linkKept) {
      throw new Error(
        'the link was removed by the uninstall, so AC-55 does not apply: ask athena',
      );
    }
    // ~/bin was the first row's own addition: the command offers the first folder of the PATH that exists, and AC-55's
    // state is the profile with the link in ~/.local/bin alone.
    rmSync(HOME_BIN, {recursive: true, force: true});
    const link = path.join(LOCAL_BIN, linkName);
    const cliBin = path.join(storageFolderOf(EXTENSION), 'cli-bin');
    await reinstalled(name, packagedContainers());
    name = await openFolderWindow(folder);
    await waitFor(
      'cli-bin to exist again',
      () => existsSync(path.join(cliBin, path.basename(link))),
      120_000,
    );
    const version = execFileSync(link, ['--version'], {
      encoding: 'utf8',
    }).trim();
    void runCommand(name);
    const shown = await dialogShown(
      name,
      `The devcontainer CLI is already symlinked in ${LOCAL_BIN}`,
    );
    await answerDialog(name, 'OK');
    const bundled = (
      JSON.parse(
        readFileSync(
          path.join(
            import.meta.dirname,
            '..',
            '..',
            '..',
            'packages',
            'remote-containers',
            'package.json',
          ),
          'utf8',
        ),
      ) as {dependencies: Record<string, string>}
    ).dependencies['@devcontainers/cli'];
    deepStrictEqual(
      [version, existsSync(cliBin), shown.message],
      [
        bundled,
        true,
        `The devcontainer CLI is already symlinked in ${LOCAL_BIN}`,
      ],
    );
  });
});
