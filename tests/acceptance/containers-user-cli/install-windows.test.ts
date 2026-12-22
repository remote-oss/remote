/**
 * @fileoverview Dev Containers: Install devcontainer CLI on a Windows client (card #5180, F-1201): the Add to PATH offer,
 * the user's `Path` in the registry as Add leaves it, and the command with `dev.containers.executeInWSL` on. Every row
 * seeds the raw value and puts back what the profile held.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runCommand as runProgram} from '../../../tools/command-runner.ts';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {
  closeWindow,
  reloadWindow,
  settingIn,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog, dialogOf, pressEscape} from '../windows/renderer.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  dialogShown,
  launcherName,
  runCommand,
  secondLine,
  type Shown,
} from './install-support.ts';
import {
  entriesOf,
  keepingPath,
  readPath,
  SEED,
  SEED_ENTRIES,
  writePath,
} from './windows-registry.ts';

const OFFER = 'The devcontainer CLI needs to be added to your PATH';
const ADDED = 'The devcontainer CLI has been added to your PATH';
const ALREADY = 'The devcontainer CLI is already in your PATH';

/**
 * The lines a dialog shows, whichever of its message and its details carries them: the editor draws this dialog's
 * text as its detail on Windows, with an empty message.
 */
function linesOf(shown: Shown): string[] {
  return [shown.message, ...shown.details].filter(line => line !== '');
}

/** What a row compares of a dialog: its lines, buttons and primary button. */
function readOf(shown: Shown): {
  lines: string[];
  buttons: string[];
  primary: string | undefined;
} {
  return {
    lines: linesOf(shown),
    buttons: shown.buttons,
    primary: shown.primary,
  };
}

describe('Install devcontainer CLI on a Windows client (card #5180, F-1201)', function () {
  this.timeout(600_000);
  let folder = '';
  let name = '';

  /** Runs the command in the window and waits for the dialog with this text. */
  function ranToShow(text: string): Promise<Shown> {
    void runCommand(name);
    return dialogShown(name, text);
  }

  /** What the `Path` holds besides the seed's entries, which Add appended. */
  function addedEntries(): string[] {
    const saved = readPath();
    return entriesOf(saved?.value ?? '').slice(SEED_ENTRIES.length);
  }

  before(async function () {
    // The rows of a Windows profile: the user's PATH lives in the registry, and a Linux home has its own file's rows.
    if (process.platform !== 'win32') {
      this.skip();
    }
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-win-'));
    name = await openFolderWindow(folder);
  });

  beforeEach(async () => {
    while ((await dialogOf(name)) !== undefined) {
      await pressEscape(name);
      await new Promise(resolve => setTimeout(resolve, 500));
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

  it('F-1201 AC-12 (c3828-win-offer): on a fresh profile the offer is one line with Add, Copy CLI Path and Cancel, names no directory, and Cancel leaves the Path as it was', async () => {
    await keepingPath(async () => {
      writePath(SEED);
      const shown = await ranToShow(OFFER);
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        [
          readOf(shown),
          linesOf(shown).some(
            line => line.includes('\\') || line.includes('cli-bin'),
          ),
          readPath(),
        ],
        [
          {
            lines: [OFFER],
            buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Add']),
            primary: 'Add',
          },
          false,
          SEED,
        ],
      );
    });
  });

  /** Seeds the Path, runs the command and answers Add, and gives what each dialog showed; the success dialog is not yet answered. */
  async function added(): Promise<{offer: Shown; success: Shown}> {
    writePath(SEED);
    const offer = await ranToShow(OFFER);
    await answerDialog(name, 'Add');
    const success = await dialogShown(name, ADDED);
    return {offer, success};
  }

  it('F-1201 AC-25 (c3828-win-add): Add appends the extension’s cli-bin folder to the Path, kept as it was written, the success dialog has the generic detail and one OK, and running the command again says it is there and changes nothing', async () => {
    await keepingPath(async () => {
      const {success} = await added();
      await answerDialog(name, 'OK');
      const afterAdd = readPath();
      const entry = addedEntries()[0] ?? '';
      const again = await ranToShow(ALREADY);
      await answerDialog(name, 'OK');
      deepStrictEqual(
        [
          readOf(success),
          afterAdd?.kind,
          entriesOf(afterAdd?.value ?? '').slice(0, SEED_ENTRIES.length),
          addedEntries().length,
          entry.endsWith('\\cli-bin'),
          existsSync(entry) &&
            readdirSync(entry).some(file =>
              file.toLowerCase().startsWith(launcherName()),
            ),
          readOf(again),
          readPath(),
        ],
        [
          {
            lines: [ADDED, ...secondLine(launcherName())],
            buttons: ['OK'],
            primary: 'OK',
          },
          SEED.kind,
          SEED_ENTRIES,
          1,
          true,
          true,
          {
            lines: [ALREADY, ...secondLine(launcherName())],
            buttons: ['OK'],
            primary: 'OK',
          },
          afterAdd,
        ],
      );
    });
  });

  it('F-1201 AC-26 (c3828-win-wsl): with executeInWSL on and a distro, the command still offers Add to PATH and Add changes the Windows Path alone, with nothing changed in the distro’s ~/bin and ~/.local/bin', async () => {
    const listing = runProgram('wsl.exe', ['-l', '-q']);
    const distros = wslText(`${listing.stdout}${listing.stderr}`)
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '');
    if (distros.length === 0) {
      throw new Error(
        'wsl.exe -l -q lists no distro: this row needs one, and it fails rather than skips',
      );
    }
    /** The listing of the distro's two bin folders. */
    function distroBins(): string {
      return runProgram('wsl.exe', [
        '--',
        'sh',
        '-c',
        'ls -la ~/bin ~/.local/bin 2>/dev/null; true',
      ]).stdout;
    }
    await keepingPath(() =>
      keepingSettings(async () => {
        await userSettings({'dev.containers.executeInWSL': true});
        // The extension builds the command's ports when the window activates, so the setting is on before the reload.
        await reloadWindow(name);
        await waitFor(
          'the window to read executeInWSL as true',
          async () =>
            (await settingIn(name, 'dev.containers.executeInWSL')) === true,
          60_000,
        );
        const executeInWSL = await settingIn(
          name,
          'dev.containers.executeInWSL',
        );
        const listingBefore = distroBins();
        const {offer, success} = await added();
        await answerDialog(name, 'OK');
        const entries = addedEntries();
        deepStrictEqual(
          [
            executeInWSL,
            readOf(offer),
            readOf(success),
            entries.length,
            entries[0]?.endsWith('\\cli-bin'),
            distroBins(),
          ],
          [
            true,
            {
              lines: [OFFER],
              buttons: coreButtons(['Copy CLI Path', 'Cancel', 'Add']),
              primary: 'Add',
            },
            {
              lines: [ADDED, ...secondLine(launcherName())],
              buttons: ['OK'],
              primary: 'OK',
            },
            1,
            true,
            listingBefore,
          ],
        );
      }),
    );
  });
});
