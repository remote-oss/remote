import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {copyFileSync, existsSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {callsIn, dockerExeStandIn} from '../windows/docker-exe-stand-in.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  containersLog,
  containersLogSince,
  openWindowNames,
  startInWindow,
  variable,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

/** The command, and the setting that shows it. */
const COMMAND = 'remote-containers.attachToAppleContainer';
const SETTING = 'dev.containers.experimentalAppleContainerSupport';

const execFileAsync = promisify(execFile);

/**
 * What the command ends as on a client that is not macOS: the dialog as read, none left, nothing logged, and the window
 * as it was: no window opened or closed, none reloaded and no remote connection.
 */
const NOT_MACOS = [
  ['', 'Apple Containerization is only available on macOS.', ['OK'], undefined],
  undefined,
  [],
  {newWindows: [], closedWindows: [], reloads: 0, remoteAuthority: null},
];

/** The names of the open windows, and how many times the window `local` has activated its agent: a reload adds one. */
function windowsNow(): {names: string[]; activations: number} {
  return {
    names: openWindowNames(),
    activations: windowEvents('local').filter(
      event => event.event === 'activated',
    ).length,
  };
}

/** Runs the command past the attach warning and reads the dialog it ends with, answering it OK. */
async function notMacosOutcome(): Promise<unknown> {
  await setUserSetting(SETTING, true);
  const logged = containersLog().length;
  const before = windowsNow();
  await startInWindow('local', COMMAND);
  let shown = await waitForDialog('local', 60_000);
  if (shown.message.startsWith('Attaching to a container')) {
    await answerDialog('local', 'Got It');
    shown = await waitForDialog('local', 60_000);
  }
  const picker = await quickPickOf('local');
  const outcome = [shown.message, shown.details, shown.buttons, picker];
  await answerDialog('local', 'OK');
  // A reload or a new window that the OK starts is under way within this time.
  await new Promise(resolve => setTimeout(resolve, 5000));
  const after = windowsNow();
  return [
    outcome,
    await dialogOf('local'),
    containersLogSince(logged),
    {
      newWindows: after.names.filter(name => !before.names.includes(name)),
      closedWindows: before.names.filter(name => !after.names.includes(name)),
      reloads: after.activations - before.activations,
      // A window that reloads does not answer for a while, which reads as a connection that is not none.
      remoteAuthority: await windowState('local').then(
        state => state.remoteAuthority,
        () => 'unreadable',
      ),
    },
  ];
}

/**
 * The rows of Attach to Running Apple Container that press Got It on the attach warning, which the profile keeps for
 * every later run of an attach command. This file runs after attach-command.test.ts, whose first row needs the warning
 * not yet given; the rows of apple-command.test.ts that read the warning run before it and leave it as it was.
 */
describe('Attach to Running Apple Container on a client that is not macOS, after the attach warning is given (card #3033)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(SETTING, undefined);
  });

  it('F-0605 AC-7, F-0101 AC-17 (c3033-not-macos): after Got It on the attach warning, a client that is not macOS gets the one OK dialog, no picker and nothing written to the log, and after OK the window is unchanged', async function () {
    // A macOS client has no such dialog: it looks for the container program and shows S037 when it finds none.
    if (process.platform === 'darwin') {
      this.skip();
    }
    deepStrictEqual(await notMacosOutcome(), NOT_MACOS);
  });

  it('F-0605 AC-8 (c3033-stub-on-path): a container program that is resolvable on the editor’s PATH changes nothing: the same dialog, nothing in the log, the window unchanged, and the program is never started', async function () {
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
        // windows-form: the Windows image's system folder when WINDIR is unset: the row finds Windows tools there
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
