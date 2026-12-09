/**
 * @fileoverview Dev Containers: Install devcontainer CLI on macOS, where /usr/local/bin is a candidate when the user can
 * write it without elevation (card #5187, F-1201, ruling-2154-other-accounts): the folder's owner is set with sudo and
 * restored, the PATH of each row is the one the editor is restarted with, and no administrator prompt may start.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile, execFileSync} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {closeWindow, relaunchEditor, variable} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog, dialogOf} from '../windows/renderer.ts';
import {
  dialogShown,
  runCommand,
  secondLine,
  type Shown,
} from './install-support.ts';

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
const RUN_PATH = variable('HARNESS_RUN_PATH');
const SHARED_BIN = '/usr/local/bin';

/** The run's PATH without the shared folder, so that a row names it itself or leaves it off. */
const PATH_WITHOUT_SHARED = RUN_PATH.split(path.delimiter)
  .filter(entry => entry !== SHARED_BIN)
  .join(path.delimiter);

const HOME_BIN = path.join(HOME, 'bin');
const LOCAL_BIN = path.join(HOME, '.local', 'bin');

/** Where a row that needs `/usr/local/bin` absent moves it, beside it so that the move is a rename. */
const ASIDE = `${SHARED_BIN}.c3828-aside`;

/** A PATH of `entries`. */
function pathOf(...entries: string[]): string {
  return entries.join(path.delimiter);
}

const OFFER = 'The devcontainer CLI needs to be in your PATH';
const NO_CANDIDATE = 'The devcontainer CLI needs to be included your PATH';

/** What `/usr/local/bin` was before a row: whether it existed, its owner, its mode and the names in it. */
interface FolderState {
  existed: boolean;
  owner: number;
  group: number;
  mode: number;
  entries: string[];
}

/** The state of `/usr/local/bin` now. */
function folderState(): FolderState {
  if (!existsSync(SHARED_BIN)) {
    return {existed: false, owner: 0, group: 0, mode: 0, entries: []};
  }
  const stat = statSync(SHARED_BIN);
  return {
    existed: true,
    owner: stat.uid,
    group: stat.gid,
    mode: stat.mode % 0o10000,
    entries: readdirSync(SHARED_BIN).sort(),
  };
}

/** Runs `command` as root without asking for a password, which the hosted runner allows. */
function sudo(...command: string[]): void {
  execFileSync('sudo', ['-n', ...command]);
}

/** Makes `/usr/local/bin` exist, mode 755, owned by the user or by root. */
function setOwner(owner: 'user' | 'root'): void {
  const {uid: userId, gid: groupId} = os.userInfo();
  sudo('mkdir', '-p', SHARED_BIN);
  sudo(
    'chown',
    owner === 'user' ? `${String(userId)}:${String(groupId)}` : '0:0',
    SHARED_BIN,
  );
  sudo('chmod', '755', SHARED_BIN);
}

/** Puts `/usr/local/bin` back as `saved` had it: the entries a row made are removed by name, a missing folder is removed. */
function restore(saved: FolderState): void {
  if (existsSync(SHARED_BIN)) {
    for (const entry of readdirSync(SHARED_BIN)) {
      if (!saved.entries.includes(entry)) {
        sudo('rm', '-rf', path.join(SHARED_BIN, entry));
      }
    }
  }
  if (!saved.existed) {
    if (existsSync(SHARED_BIN)) {
      sudo('rmdir', SHARED_BIN);
    }
    return;
  }
  sudo('chown', `${String(saved.owner)}:${String(saved.group)}`, SHARED_BIN);
  sudo('chmod', saved.mode.toString(8), SHARED_BIN);
}

/** Moves `/usr/local/bin` to its place beside it, so that it is absent for a row. */
function putAside(): void {
  if (existsSync(SHARED_BIN)) {
    sudo('mv', SHARED_BIN, ASIDE);
  }
}

/** Moves `/usr/local/bin` back from its place beside it, when a row or a killed run left it there. */
function putBack(): void {
  if (existsSync(ASIDE)) {
    if (existsSync(SHARED_BIN)) {
      sudo('rmdir', SHARED_BIN);
    }
    sudo('mv', ASIDE, SHARED_BIN);
  }
}

/** The process numbers of the `osascript` processes running now. */
function osascripts(): Promise<string[]> {
  return new Promise(resolve => {
    execFile('pgrep', ['-x', 'osascript'], (failure, output) => {
      resolve(
        failure === null ? output.split('\n').filter(line => line !== '') : [],
      );
    });
  });
}

/** Counts, until stopped, the `osascript` processes that were not running before. */
function watchingOsascript(before: readonly string[]): {
  stop(): number;
} {
  const seen = new Set<string>();
  const timer = setInterval(() => {
    void osascripts().then(running => {
      for (const process of running) {
        if (!before.includes(process)) {
          seen.add(process);
        }
      }
    });
  }, 200);
  return {
    stop() {
      clearInterval(timer);
      return seen.size;
    },
  };
}

describe('macOS rows: the /usr/local/bin candidate (card #5187, F-1201)', function () {
  this.timeout(600_000);
  let saved: FolderState = folderState();
  let name = '';

  before(function () {
    if (process.platform !== 'darwin') {
      this.skip();
    }
    putBack();
    saved = folderState();
    const clash = saved.entries.filter(entry =>
      entry.startsWith('devcontainer'),
    );
    if (clash.length > 0) {
      throw new Error(
        `/usr/local/bin already holds ${clash.join(', ')}: a row would find the link of another install`,
      );
    }
  });

  afterEach(async () => {
    if (process.platform !== 'darwin') {
      return;
    }
    await closeWindow(name).catch(() => undefined);
    putBack();
    restore(saved);
    rmSync(path.join(HOME, 'bin'), {recursive: true, force: true});
    rmSync(path.join(HOME, '.local'), {recursive: true, force: true});
  });

  after(async () => {
    if (process.platform === 'darwin') {
      await relaunchEditor({}, 'the launch PATH');
    }
  });

  /** Restarts the editor with `value` as its PATH, opens a folder window and keeps its name. */
  async function windowWithPath(value: string, reason: string): Promise<void> {
    await relaunchEditor({PATH: value}, reason);
    name = await openFolderWindow(
      mkdtempSync(path.join(os.tmpdir(), 'c3828m-')),
    );
  }

  /** Runs the command, reads the dialog `text`, presses `button`, and gives what it showed and the `osascript` processes started meanwhile. */
  async function pressed(
    text: string,
    button: string,
  ): Promise<{shown: Shown; prompts: number}> {
    const watching = watchingOsascript(await osascripts());
    void runCommand(name);
    const shown = await dialogShown(name, text);
    await answerDialog(name, button);
    return {shown, prompts: watching.stop()};
  }

  const noCandidate: Shown = {
    message: '',
    details: [NO_CANDIDATE],
    buttons: coreButtons(['Cancel', 'Copy CLI Path']),
    primary: 'Copy CLI Path',
    kind: 'info',
  };

  it('F-1201 AC-62, AC-64, AC-66 (c3828-mac-usr-local): with ~/bin a folder off the PATH, ~/.local/bin absent though on it, and /usr/local/bin on it and owned by the user, the offer names /usr/local/bin, Create links the launcher there with no administrator prompt, and the success dialog follows', async () => {
    setOwner('user');
    mkdirSync(HOME_BIN, {recursive: true});
    await windowWithPath(
      pathOf(LOCAL_BIN, SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with /usr/local/bin, ~/bin off it and ~/.local/bin absent',
    );
    const watching = watchingOsascript(await osascripts());
    void runCommand(name);
    const offer = await dialogShown(name, OFFER);
    await answerDialog(name, 'Create');
    const [made = ''] = readdirSync(SHARED_BIN).filter(
      entry => !saved.entries.includes(entry),
    );
    const done = await dialogShown(
      name,
      `The devcontainer CLI has been symlinked in ${SHARED_BIN}`,
    );
    await answerDialog(name, 'OK');
    const link = path.join(SHARED_BIN, made);
    deepStrictEqual(
      {
        offer: [offer.details, offer.primary],
        done: [done.details, done.buttons],
        link: [
          lstatSync(link).isSymbolicLink(),
          readlinkSync(link).endsWith(path.join('cli-bin', made)),
        ],
        left: await dialogOf(name),
        prompts: watching.stop(),
      },
      {
        offer: [[`Create a symlink in ${SHARED_BIN}?`], 'Create'],
        done: [secondLine(made), ['OK']],
        link: [true, true],
        left: undefined,
        prompts: 0,
      },
    );
  });

  it('F-1201 AC-63, AC-64 (c3828-mac-none): with ~/bin a folder off the PATH, ~/.local/bin absent though on it, and /usr/local/bin not on it, the dialog offers Copy CLI Path and Cancel alone, names no /usr/local/bin, and Cancel starts no administrator prompt', async () => {
    setOwner('user');
    mkdirSync(HOME_BIN, {recursive: true});
    const before = folderState();
    await windowWithPath(
      pathOf(LOCAL_BIN, PATH_WITHOUT_SHARED),
      'a PATH without /usr/local/bin, ~/bin off it and ~/.local/bin absent',
    );
    const {shown, prompts} = await pressed(NO_CANDIDATE, 'Cancel');
    deepStrictEqual(
      [
        shown,
        JSON.stringify(shown).includes(SHARED_BIN),
        folderState(),
        prompts,
      ],
      [noCandidate, false, before, 0],
    );
  });

  it('F-1201 AC-63 (c3828-mac-absent): with /usr/local/bin on the PATH and absent, and both home names skipped, the dialog is the no-candidate dialog and nothing creates the folder', async () => {
    putAside();
    await windowWithPath(
      pathOf(SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with an absent /usr/local/bin',
    );
    const {shown, prompts} = await pressed(NO_CANDIDATE, 'Cancel');
    deepStrictEqual(
      [shown, existsSync(SHARED_BIN), prompts],
      [noCandidate, false, 0],
    );
  });

  it('F-1201 AC-63, AC-64, AC-65 (c3828-mac-root-owned): with /usr/local/bin on the PATH and owned by root, it is not offered, nothing is made in it and no administrator prompt starts', async () => {
    setOwner('root');
    const before = folderState();
    await windowWithPath(
      pathOf(SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with a root-owned /usr/local/bin',
    );
    const watching = watchingOsascript(await osascripts());
    const {shown} = await pressed(NO_CANDIDATE, 'Copy CLI Path');
    const copied = await dialogShown(
      name,
      'The devcontainer CLI path has been copied to the clipboard',
    );
    await answerDialog(name, 'OK');
    deepStrictEqual(
      {
        shown,
        copied: copied.buttons,
        left: await dialogOf(name),
        folder: folderState(),
        prompts: watching.stop(),
      },
      {
        shown: noCandidate,
        copied: ['OK'],
        left: undefined,
        folder: before,
        prompts: 0,
      },
    );
  });

  it('F-1201 AC-66, AC-64 (c3828-mac-home-first): with an empty ~/bin and a user-owned /usr/local/bin both on the PATH, the offer names ~/bin, nothing is made in /usr/local/bin, and Cancel starts no administrator prompt', async () => {
    setOwner('user');
    mkdirSync(HOME_BIN, {recursive: true});
    const before = folderState();
    await windowWithPath(
      pathOf(HOME_BIN, SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with ~/bin before /usr/local/bin',
    );
    const {shown, prompts} = await pressed(OFFER, 'Cancel');
    deepStrictEqual(
      [shown.details, folderState(), prompts],
      [[`Create a symlink in ${HOME_BIN}?`], before, 0],
    );
  });

  it('F-1201 AC-62, AC-67 (c3828-mac-file-at-bin): with ~/bin a regular file on the PATH before a user-owned /usr/local/bin, the search ends with the no-candidate dialog and /usr/local/bin is not offered', async () => {
    setOwner('user');
    mkdirSync(HOME, {recursive: true});
    writeFileSync(HOME_BIN, 'a file\n');
    const before = folderState();
    await windowWithPath(
      pathOf(HOME_BIN, SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with a file at ~/bin',
    );
    const {shown} = await pressed(NO_CANDIDATE, 'Cancel');
    deepStrictEqual(
      [shown, JSON.stringify(shown).includes(SHARED_BIN), folderState()],
      [noCandidate, false, before],
    );
  });

  it('F-1201 AC-62 (c3828-mac-file-at-local): with ~/bin absent and ~/.local/bin a regular file on the PATH before a user-owned /usr/local/bin, the search ends with the no-candidate dialog and /usr/local/bin is not offered', async () => {
    setOwner('user');
    mkdirSync(path.dirname(LOCAL_BIN), {recursive: true});
    writeFileSync(LOCAL_BIN, 'a file\n');
    const before = folderState();
    await windowWithPath(
      pathOf(LOCAL_BIN, SHARED_BIN, PATH_WITHOUT_SHARED),
      'a PATH with a file at ~/.local/bin',
    );
    const {shown} = await pressed(NO_CANDIDATE, 'Cancel');
    deepStrictEqual(
      [shown, JSON.stringify(shown).includes(SHARED_BIN), folderState()],
      [noCandidate, false, before],
    );
  });
});
