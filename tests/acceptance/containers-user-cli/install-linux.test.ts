/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window whose HOME and PATH are the run's own (card #3828,
 * F-1201): the dialogs as the editor draws them, the link on the disk, and Copy CLI Path.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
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
import {
  closeWindow,
  containersLog,
  isTrusted,
  openWindowNames,
  readUserSettings,
  restoreUserSettings,
  trustSettled,
  userSettings,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow, openMemoryWindow} from '../windows/folder-windows.ts';
import {runFromPalette} from '../windows/palette.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  dialogOf,
  notificationCentre,
  pressEscape,
  statusItem,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {
  dialogBoxCount,
  dialogShown,
  inPage,
  progressShown,
  runCommand,
  secondLine,
  type Shown,
} from './install-support.ts';

/** How long a closed dialog is watched for something to follow it. */
const SETTLE_MILLISECONDS = 3000;

/** How long after its dialog shows the page is still watched for a progress bar or spinner that the command started. */
const PROGRESS_WATCH_MILLISECONDS = 2000;

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');

/** The two folders the launch puts first on the window's PATH. */
const HOME_BIN = path.join(HOME, 'bin');
const LOCAL_BIN = path.join(HOME, '.local', 'bin');

const OFFER = 'The devcontainer CLI needs to be in your PATH';
const NO_CANDIDATE = 'The devcontainer CLI needs to be included your PATH';

function symlinkedIn(folder: string): string {
  return `The devcontainer CLI has been symlinked in ${folder}`;
}

function alreadyIn(folder: string): string {
  return `The devcontainer CLI is already symlinked in ${folder}`;
}

/** The offer of a folder, as the editor draws it. */
function offerOf(folder: string): Shown {
  return {
    message: OFFER,
    details: [`Create a symlink in ${folder}?`],
    buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Create']),
    primary: 'Create',
    kind: 'info',
  };
}

/** What an entry of the disk holds, for a row that shows it was not touched. */
function entryOf(entry: string): unknown {
  const stat = lstatSync(entry);
  return {
    symbolicLink: stat.isSymbolicLink(),
    size: stat.size,
    mtime: stat.mtimeMs,
    inode: stat.ino,
    content: stat.isSymbolicLink()
      ? readlinkSync(entry)
      : readFileSync(entry, 'utf8'),
  };
}

/** What a row compares: a state after an outcome, and the state before it. */
interface Compared {
  label: string;
  after: unknown;
  before: unknown;
}

/** The state of Docker as four listings; a listing that gets no answer throws, so a row cannot pass on silence. */
function dockerState(): string[] {
  return [
    ['ps', '-aq'],
    ['volume', 'ls', '-q'],
    ['images', '-q'],
    ['network', 'ls', '-q'],
  ].map(listing =>
    execFileSync('docker', listing, {encoding: 'utf8'})
      .split('\n')
      .sort()
      .join('\n'),
  );
}
describe('Install devcontainer CLI in a window with a home of its own (card #3828, F-1201)', function () {
  this.timeout(600_000);
  let folder = '';
  let name = '';
  /** The launcher's name, which the link is named after, and the launcher a link points at. */
  let command = '';
  let launcher = '';

  /** Runs the command in `window` and waits for the dialog with this text. */
  function ranToShow(text: string, window = name): Promise<Shown> {
    void runCommand(window);
    return dialogShown(window, text);
  }

  /** The success dialog of a link made in `linked`, read whole. */
  function successOf(linked: string): Shown {
    return {
      message: symlinkedIn(linked),
      details: secondLine(command),
      buttons: ['OK'],
      primary: 'OK',
      kind: 'info',
    };
  }

  before(async function () {
    // The rows of a Linux home: on Windows the command offers Add to PATH, whose rows are the Windows file's (#5180).
    if (process.platform === 'win32') {
      this.skip();
    }
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-'));
    name = await openFolderWindow(folder);
    mkdirSync(HOME_BIN, {recursive: true});
    await ranToShow(OFFER);
    await answerDialog(name, 'Create');
    await dialogShown(name, symlinkedIn(HOME_BIN));
    await answerDialog(name, 'OK');
    [command = ''] = readdirSync(HOME_BIN);
    launcher = readlinkSync(path.join(HOME_BIN, command));
  });

  beforeEach(async () => {
    while ((await dialogOf(name)) !== undefined) {
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    rmSync(HOME_BIN, {recursive: true, force: true});
    rmSync(path.join(HOME, '.local'), {recursive: true, force: true});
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

  it('F-1201 AC-6, AC-7, AC-8, AC-9 (c3828-copy): with neither folder the dialog offers Copy CLI Path alone, which confirms in two lines, and Cancel closes it with nothing changed', async () => {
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
  it('F-1201 AC-5 (c3828-again-after-delete): after the link is removed the command offers exactly what it offered the first time', async () => {
    mkdirSync(HOME_BIN, {recursive: true});
    const first = await ranToShow(OFFER);
    await answerDialog(name, 'Create');
    await dialogShown(name, symlinkedIn(HOME_BIN));
    await answerDialog(name, 'OK');
    rmSync(path.join(HOME_BIN, command));
    const again = await ranToShow(OFFER);
    await answerDialog(name, 'Cancel');
    deepStrictEqual(again, first);
  });

  it('F-1201 AC-17 (c3828-foreign-entry): an executable file or a link of another target named like the launcher is reported as already there and is left as it is', async () => {
    const entry = path.join(HOME_BIN, command);
    const passes = [
      () => {
        writeFileSync(entry, '#!/bin/sh\necho foreign\n', {mode: 0o755});
      },
      () => {
        symlinkSync('/bin/true', entry);
      },
    ];
    const results: Array<{
      message: string;
      buttons: string[];
      after: unknown;
      before: unknown;
    }> = [];
    for (const make of passes) {
      rmSync(HOME_BIN, {recursive: true, force: true});
      mkdirSync(HOME_BIN, {recursive: true});
      make();
      const before = entryOf(entry);
      const shown = await ranToShow(alreadyIn(HOME_BIN));
      await answerDialog(name, 'OK');
      results.push({
        message: shown.message,
        buttons: shown.buttons,
        after: entryOf(entry),
        before,
      });
    }
    deepStrictEqual(
      results.map(({message, buttons, after}) => ({message, buttons, after})),
      results.map(({before}) => ({
        message: alreadyIn(HOME_BIN),
        buttons: ['OK'],
        after: before,
      })),
    );
  });

  it('F-1201 AC-51 (c3828-dangling): a link to nothing is not the command’s link: the offer is made, and Create replaces it with the link to the launcher', async () => {
    mkdirSync(HOME_BIN, {recursive: true});
    const entry = path.join(HOME_BIN, command);
    symlinkSync(path.join(HOME, 'missing-target'), entry);
    const offer = await ranToShow(OFFER);
    await answerDialog(name, 'Create');
    const success = await dialogShown(name, symlinkedIn(HOME_BIN));
    await answerDialog(name, 'OK');
    deepStrictEqual(
      [offer, success, readlinkSync(entry)],
      [offerOf(HOME_BIN), successOf(HOME_BIN), launcher],
    );
  });

  it('F-1201 AC-52 (c3828-second-folder): with its own link in ~/.local/bin and none in ~/bin the offer is for ~/bin, and the link in ~/.local/bin is left as it is', async () => {
    mkdirSync(HOME_BIN, {recursive: true});
    mkdirSync(LOCAL_BIN, {recursive: true});
    const other = path.join(LOCAL_BIN, command);
    symlinkSync(launcher, other);
    const before = entryOf(other);
    const offer = await ranToShow(OFFER);
    await answerDialog(name, 'Create');
    const success = await dialogShown(name, symlinkedIn(HOME_BIN));
    await answerDialog(name, 'OK');
    deepStrictEqual(
      [
        offer,
        success.message,
        readlinkSync(path.join(HOME_BIN, command)),
        entryOf(other),
      ],
      [offerOf(HOME_BIN), symlinkedIn(HOME_BIN), launcher, before],
    );
  });

  it('F-1201 AC-53 (c3828-file-at-bin): with ~/bin a regular file the dialog offers Copy CLI Path alone, and with the file gone the offer is for ~/.local/bin', async () => {
    mkdirSync(path.dirname(LOCAL_BIN), {recursive: true});
    mkdirSync(LOCAL_BIN);
    writeFileSync(HOME_BIN, 'not a folder');
    const none = await ranToShow(NO_CANDIDATE);
    await answerDialog(name, 'Cancel');
    rmSync(HOME_BIN);
    const offer = await ranToShow(OFFER);
    await answerDialog(name, 'Cancel');
    deepStrictEqual(
      [none, offer],
      [
        {
          message: '',
          details: [NO_CANDIDATE],
          buttons: coreButtons(['Cancel', 'Copy CLI Path']),
          primary: 'Copy CLI Path',
          kind: 'info',
        },
        offerOf(LOCAL_BIN),
      ],
    );
  });

  it('F-1201 AC-23 (c3828-one-dialog): a run while the offer is open adds no dialog; one dismissal (Create, Cancel, Copy CLI Path or Escape) leaves one result and nothing open, and the next run is answered right', async () => {
    const results: unknown[] = [];
    for (const choice of ['Create', 'Cancel', 'Copy CLI Path', 'Escape']) {
      rmSync(HOME_BIN, {recursive: true, force: true});
      mkdirSync(HOME_BIN, {recursive: true});
      await ranToShow(OFFER);
      await runCommand(name);
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const open = await dialogBoxCount(name);
      if (choice === 'Escape') {
        await pressEscape(name);
      } else {
        await answerDialog(name, choice);
      }
      const result =
        choice === 'Create' || choice === 'Copy CLI Path'
          ? (await waitForDialog(name)).message
          : undefined;
      if (result !== undefined) {
        await answerDialog(name, 'OK');
      }
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      const after = [await dialogOf(name), readdirSync(HOME_BIN)];
      const next = await ranToShow(
        choice === 'Create' ? alreadyIn(HOME_BIN) : OFFER,
      );
      await answerDialog(name, choice === 'Create' ? 'OK' : 'Cancel');
      results.push({choice, open, result, after, next: next.message});
    }
    deepStrictEqual(results, [
      {
        choice: 'Create',
        open: 1,
        result: symlinkedIn(HOME_BIN),
        after: [undefined, [command]],
        next: alreadyIn(HOME_BIN),
      },
      {
        choice: 'Cancel',
        open: 1,
        result: undefined,
        after: [undefined, []],
        next: OFFER,
      },
      {
        choice: 'Copy CLI Path',
        open: 1,
        result: 'The devcontainer CLI path has been copied to the clipboard',
        after: [undefined, []],
        next: OFFER,
      },
      {
        choice: 'Escape',
        open: 1,
        result: undefined,
        after: [undefined, []],
        next: OFFER,
      },
    ]);
  });

  it('F-1201 AC-61 (c3828-two-windows): two windows each show the offer, the first Create links and the second finds it there, one entry holds, and a file written under an open offer is left as it is', async () => {
    const second = mkdtempSync(path.join(os.tmpdir(), 'c3828b-'));
    const other = await openFolderWindow(second);
    try {
      mkdirSync(HOME_BIN, {recursive: true});
      await ranToShow(OFFER);
      await ranToShow(OFFER, other);
      await answerDialog(name, 'Create');
      await dialogShown(name, symlinkedIn(HOME_BIN));
      await answerDialog(name, 'OK');
      await answerDialog(other, 'Create');
      const reached = await waitForDialog(other);
      await answerDialog(other, 'OK');
      const entries = readdirSync(HOME_BIN);
      const linked = readlinkSync(path.join(HOME_BIN, command));
      const third = await ranToShow(alreadyIn(HOME_BIN), other);
      await answerDialog(other, 'OK');
      rmSync(path.join(HOME_BIN, command));
      await ranToShow(OFFER, other);
      const entry = path.join(HOME_BIN, command);
      writeFileSync(entry, 'written under the offer\n');
      const before = entryOf(entry);
      await answerDialog(other, 'Create');
      await waitForDialog(other);
      await answerDialog(other, 'OK');
      process.stdout.write(`second window reached: ${reached.message}\n`);
      deepStrictEqual(
        [
          [symlinkedIn(HOME_BIN), alreadyIn(HOME_BIN)].includes(
            reached.message,
          ),
          entries,
          linked,
          third.message,
          entryOf(entry),
        ],
        [true, [command], launcher, alreadyIn(HOME_BIN), before],
      );
    } finally {
      await closeWindow(other).catch(() => undefined);
      rmSync(second, {recursive: true, force: true});
    }
  });

  /** What a window shows that a dialog must not change: its names, title, indicator and the page itself. */
  async function windowShown(window: string): Promise<unknown> {
    return [
      openWindowNames(),
      await windowTitle(window),
      (await statusItem(window, 'status.host')).text,
      await inPage<unknown>(window, 'window.__c3828 ?? null'),
    ];
  }

  /** Brings the command's dialog `kind` up in the window. */
  async function reached(kind: string): Promise<void> {
    if (kind === 'offer' || kind === 'success') {
      mkdirSync(HOME_BIN, {recursive: true});
      await ranToShow(OFFER);
      if (kind === 'success') {
        await answerDialog(name, 'Create');
        await dialogShown(name, symlinkedIn(HOME_BIN));
      }
    } else if (kind === 'already') {
      mkdirSync(HOME_BIN, {recursive: true});
      symlinkSync(launcher, path.join(HOME_BIN, command));
      await ranToShow(alreadyIn(HOME_BIN));
    } else {
      await ranToShow(NO_CANDIDATE);
      if (kind === 'copied') {
        await answerDialog(name, 'Copy CLI Path');
        await dialogShown(
          name,
          'The devcontainer CLI path has been copied to the clipboard',
        );
      }
    }
  }

  it('F-1201 AC-20 (c3828-dismissals): every way out of every dialog leaves the windows, the title, the indicator and the page as they were', async () => {
    await inPage<number>(name, 'window.__c3828 = 1');
    const outs: Array<[string, string[]]> = [
      ['offer', ['Copy CLI Path', 'Cancel', 'Create', 'Escape']],
      ['none', ['Cancel', 'Copy CLI Path', 'Escape']],
      ['success', ['OK', 'Escape']],
      ['already', ['OK', 'Escape']],
      ['copied', ['OK', 'Escape']],
    ];
    const results: Compared[] = [];
    for (const [kind, ways] of outs) {
      for (const choice of ways) {
        rmSync(HOME_BIN, {recursive: true, force: true});
        const before = await windowShown(name);
        await reached(kind);
        if (choice === 'Escape') {
          await pressEscape(name);
        } else {
          await answerDialog(name, choice);
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        while ((await dialogOf(name)) !== undefined) {
          await answerDialog(name, 'OK');
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        results.push({
          label: `${kind}/${choice}`,
          after: await windowShown(name),
          before,
        });
      }
    }
    deepStrictEqual(
      results.map(({label, after}) => ({label, after})),
      results.map(({label, before}) => ({label, after: before})),
    );
  });

  it('F-1201 AC-21 (c3828-no-waiting): from the run to its dialog, and for two seconds after it, no progress bar or spinner shows', async () => {
    mkdirSync(HOME_BIN, {recursive: true});
    const polls = [await progressShown(name)];
    void runCommand(name);
    let shownAt = 0;
    do {
      polls.push(await progressShown(name));
      await new Promise(resolve => setTimeout(resolve, 50));
      if (shownAt === 0 && (await dialogOf(name)) !== undefined) {
        shownAt = Date.now();
      }
    } while (
      shownAt === 0 ||
      Date.now() - shownAt < PROGRESS_WATCH_MILLISECONDS
    );
    await answerDialog(name, 'Cancel');
    deepStrictEqual(
      [polls.length >= 2, polls.every(shown => !shown)],
      [true, true],
    );
  });

  it('F-1201 AC-15 (c3828-side-effects): the outcomes of the command leave the Dev Containers log, the containers, volumes and images and the window as they were', async () => {
    await inPage<number>(name, 'window.__c3828 = 1');
    const results: Compared[] = [];
    async function state(): Promise<unknown> {
      return [
        containersLog().length,
        dockerState(),
        await inPage<unknown>(name, 'window.__c3828 ?? null'),
      ];
    }
    const outcomes: Array<[string, () => Promise<void>]> = [
      [
        'create',
        async () => {
          mkdirSync(HOME_BIN, {recursive: true});
          await ranToShow(OFFER);
          await answerDialog(name, 'Create');
          await dialogShown(name, symlinkedIn(HOME_BIN));
          await answerDialog(name, 'OK');
        },
      ],
      [
        'already',
        async () => {
          await ranToShow(alreadyIn(HOME_BIN));
          await answerDialog(name, 'OK');
        },
      ],
      [
        'copy',
        async () => {
          rmSync(HOME_BIN, {recursive: true, force: true});
          await ranToShow(NO_CANDIDATE);
          await answerDialog(name, 'Copy CLI Path');
          await dialogShown(
            name,
            'The devcontainer CLI path has been copied to the clipboard',
          );
          await answerDialog(name, 'OK');
        },
      ],
      [
        'cancel',
        async () => {
          mkdirSync(HOME_BIN, {recursive: true});
          rmSync(path.join(HOME_BIN, command), {force: true});
          await ranToShow(OFFER);
          await answerDialog(name, 'Cancel');
        },
      ],
    ];
    for (const [label, outcome] of outcomes) {
      const before = await state();
      await outcome();
      await new Promise(resolve => setTimeout(resolve, 1000));
      results.push({label, after: await state(), before});
    }
    deepStrictEqual(
      results.map(({label, after}) => ({label, after})),
      results.map(({label, before}) => ({label, after: before})),
    );
  });
  it('F-1201 AC-1 (c3828-windows): from the Command Palette a trusted folder, an untrusted folder and a virtual window each show the command’s dialog first, with no trust prompt or Docker notice before it', async () => {
    const title = 'Dev Containers: Install devcontainer CLI';
    const saved = readUserSettings();
    const opened: string[] = [];
    const shown: unknown[] = [];
    /** The window's first dialog after the command is run from the palette, and the trust the window reported. */
    async function paletteRun(window: string): Promise<unknown> {
      mkdirSync(HOME_BIN, {recursive: true});
      await runFromPalette(window, title);
      const first = await dialogShown(window, OFFER);
      await answerDialog(window, 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const dockerNotices = (await notificationCentre(window)).filter(text =>
        /docker/iu.test(text),
      );
      return {first, dockerNotices, trusted: await isTrusted(window)};
    }
    try {
      const untrustedFolder = mkdtempSync(path.join(os.tmpdir(), 'c3828u-'));
      const untrusted = await openFolderWindow(untrustedFolder);
      opened.push(untrusted);
      await trustSettled(untrusted, false);
      shown.push(['untrusted folder', await paletteRun(untrusted)]);
      await userSettings({'security.workspace.trust.enabled': false});
      const trustedFolder = mkdtempSync(path.join(os.tmpdir(), 'c3828t-'));
      const trusted = await openFolderWindow(trustedFolder);
      opened.push(trusted);
      await trustSettled(trusted, true);
      shown.push(['trusted folder', await paletteRun(trusted)]);
      const virtual = await openMemoryWindow();
      opened.push(virtual);
      shown.push(['virtual window', await paletteRun(virtual)]);
    } finally {
      restoreUserSettings(saved);
      await userSettings({}).catch(() => undefined);
      for (const window of opened) {
        await closeWindow(window).catch(() => undefined);
      }
    }
    deepStrictEqual(shown, [
      [
        'untrusted folder',
        {first: offerOf(HOME_BIN), dockerNotices: [], trusted: false},
      ],
      [
        'trusted folder',
        {first: offerOf(HOME_BIN), dockerNotices: [], trusted: true},
      ],
      [
        'virtual window',
        {first: offerOf(HOME_BIN), dockerNotices: [], trusted: true},
      ],
    ]);
  });
});
