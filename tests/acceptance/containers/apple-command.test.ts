import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {copyFileSync, existsSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {callsIn, dockerExeStandIn} from '../windows/docker-exe-stand-in.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  containersLog,
  containersLogSince,
  startInWindow,
  variable,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  paletteRows,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

/** The command, its title in the palette, and the setting that shows it. */
const COMMAND = 'remote-containers.attachToAppleContainer';
const TITLE = 'Attach to Running Apple Container';
const SETTING = 'dev.containers.experimentalAppleContainerSupport';

const execFileAsync = promisify(execFile);

/** What the command ends as on a client that is not macOS: the dialog as read, none left, and nothing logged. */
const NOT_MACOS = [
  ['', 'Apple Containerization is only available on macOS.', ['OK'], undefined],
  undefined,
  [],
];

/** Runs the command past the attach warning and reads the dialog it ends with, answering it OK. */
async function notMacosOutcome(): Promise<unknown> {
  await setUserSetting(SETTING, true);
  const logged = containersLog().length;
  await startInWindow('local', COMMAND);
  let shown = await waitForDialog('local', 60_000);
  if (shown.message.startsWith('Attaching to a container')) {
    await answerDialog('local', 'Got It');
    shown = await waitForDialog('local', 60_000);
  }
  const picker = await quickPickOf('local');
  const outcome = [shown.message, shown.details, shown.buttons, picker];
  await answerDialog('local', 'OK');
  return [outcome, await dialogOf('local'), containersLogSince(logged)];
}

describe('Attach to Running Apple Container on a client that is not macOS (card #3033)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(SETTING, undefined);
  });

  it('F-0605 AC-1 (c3033-palette): the command is in the Command Palette while its experimental setting is on, and not while it is off', async () => {
    const shownOff = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    await setUserSetting(SETTING, true);
    const shownOn = (await paletteRows('local', TITLE)).filter(entry =>
      entry.includes(TITLE),
    );
    deepStrictEqual([shownOff, shownOn], [[], [`Dev Containers: ${TITLE}...`]]);
  });

  it('F-0605 AC-6 (c3033-cancel): the attach warning comes first, and Cancel on it ends the command with no dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    const shown = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        shown.message,
        shown.buttons,
        await dialogOf('local'),
        await quickPickOf('local'),
      ],
      [
        'Attaching to a container may execute arbitrary code.',
        coreButtons(['Learn More', 'Cancel', 'Got It']),
        undefined,
        undefined,
      ],
    );
  });

  it('F-0605 AC-6 (c3033-learn-more): Learn More on the attach warning asks to open the external website, and Cancel there ends the command with no dialog and no picker', async () => {
    await setUserSetting(SETTING, true);
    await startInWindow('local', COMMAND);
    await waitForDialog('local', 60_000);
    await answerDialog('local', 'Learn More');
    const website = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        website.message.startsWith('Do you want'),
        await dialogOf('local'),
        await quickPickOf('local'),
      ],
      [true, undefined, undefined],
    );
  });

  it('F-0605 AC-7 (c3033-not-macos): after Got It on the attach warning, a client that is not macOS gets the one OK dialog, no picker and nothing written to the log', async function () {
    // A macOS client has no such dialog: it looks for the container program and shows S037 when it finds none.
    if (process.platform === 'darwin') {
      this.skip();
    }
    deepStrictEqual(await notMacosOutcome(), NOT_MACOS);
  });

  it('F-0605 AC-8 (c3033-stub-on-path): a container program that is resolvable on the editor’s PATH changes nothing: the same dialog, nothing in the log, and the program is never started', async function () {
    if (process.platform === 'darwin') {
      this.skip();
    }
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'browser-bin');
    const marker = path.join(folder, 'container-started');
    // The program is looked for by the file name `container` in each folder of the editor's PATH, with no extension on
    // Windows either. There node cannot start a script of that name, so the stub is the recording `docker.exe` of the
    // docker rows, copied to it and to `container.exe`, which node starts for the bare name, that records each call in the file `calls` and hands it on to `whoami.exe`.
    const stub = path.join(folder, 'container');
    const windows = process.platform === 'win32';
    const standIn = path.join(folder, 'container-stand-in');
    function started(): boolean {
      return windows ? callsIn(folder).length > 0 : existsSync(marker);
    }
    rmSync(marker, {force: true});
    rmSync(path.join(folder, 'calls'), {force: true});
    if (windows) {
      const handedOn = path.join(
        process.env.WINDIR ?? 'C:\\Windows',
        'System32',
        'whoami.exe',
      );
      const program = dockerExeStandIn(standIn, handedOn).program;
      copyFileSync(program, stub);
      copyFileSync(program, `${stub}.exe`);
      writeFileSync(path.join(folder, 'real'), handedOn);
    } else {
      writeFileSync(stub, `#!/bin/sh\necho started >> "${marker}"\n`, {
        mode: 0o755,
      });
    }
    try {
      const resolved = windows
        ? existsSync(stub)
        : path.dirname(
            (
              await execFileAsync('sh', ['-c', 'command -v container'])
            ).stdout.trim(),
          ) === folder;
      deepStrictEqual(
        [resolved, await notMacosOutcome(), started()],
        [true, NOT_MACOS, false],
      );
    } finally {
      rmSync(stub, {force: true});
      rmSync(`${stub}.exe`, {force: true});
      rmSync(marker, {force: true});
      rmSync(path.join(folder, 'real'), {force: true});
      rmSync(path.join(folder, 'calls'), {force: true});
      rmSync(standIn, {recursive: true, force: true});
    }
  });
});
