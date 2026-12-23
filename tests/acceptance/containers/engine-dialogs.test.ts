/**
 * @fileoverview The acceptance halves of the F-0201 criteria that only unit rows covered (card #3644, R-0201a of the
 * 0.1.0 clause audit): the dialogs of the engine checks, read in a window with its primary button and its icon, and
 * what a refused open leaves behind (a window that stays local, and no container, volume or image made). The engine is
 * a shell script of the run for `dev.containers.dockerPath` that answers as each row's criterion says and passes every
 * other call on to docker; Windows starts no script without a shell, so these rows run on Linux and macOS
 * (reading-2828-dockerpath-windows).
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activeEditorOf,
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  dockerVolumes,
  inWindow,
  reloadingCommand,
  reopenInContainer,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  chooseQuickPickItem,
  type DialogKind,
  dialogKindOf,
  dialogOf,
  notifications,
  primaryButtonOf,
  quickPickFacts,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {coreButtons, engineSuffix} from '../windows/platform-forms.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  composeFolder,
  dockerWithoutPlugin,
  removeComposeContainers,
  scriptAt,
  standaloneLines,
} from '../windows/compose-support.ts';
import {dockerObjects} from './resolve-support.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

/** Whether the run's host can start a shell script as `dev.containers.dockerPath`. */
const RUNS_SCRIPTS = process.platform !== 'win32';

/** The setting these rows steer. */
const DOCKER_PATH = 'dev.containers.dockerPath';

/** What an open dialog shows: its two texts, its buttons in the order drawn, the primary one and the icon's kind. */
interface DialogFacts {
  message: string;
  details: string;
  buttons: string[];
  primary: string | undefined;
  kind: DialogKind | undefined;
}

/** The dialog of window `name`, once it shows one, read with its primary button and its icon. */
async function dialogFacts(
  name: string,
  milliseconds = 60_000,
): Promise<DialogFacts> {
  const dialog = await waitForDialog(name, milliseconds);
  return {
    message: dialog.message,
    details: dialog.details,
    buttons: [...dialog.buttons],
    primary: await primaryButtonOf(name),
    kind: await dialogKindOf(name),
  };
}

/** F-0202's dialog for an engine that answers with an error (S143, S226). */
const ENGINE_ERROR: DialogFacts = {
  message: 'Docker returned an error.',
  details: 'Make sure the Docker daemon is running.',
  buttons: coreButtons(['Cancel', 'Show Log']),
  primary: 'Show Log',
  kind: 'error',
};

/** The dialog of an engine too old for the extension (7.E6): the missing-Docker message and an Ignore before the rest. */
const OLD_ENGINE: DialogFacts = {
  message: 'Docker version 17.12.0 or later required.',
  details: 'Check the license for details.',
  buttons: coreButtons(['Ignore', 'License', 'Cancel', 'Install']),
  primary: 'Install',
  kind: 'error',
};

/** The buttons of F-0202's dialog in the window that reloaded for a failed second check, and its message (none). */
const SECOND_CHECK_BUTTONS = recoveryButtons();

/** Writes the program `name` of the run, a shell script of `lines`, and gives its path. */
function scriptOf(name: string, lines: readonly string[]): string {
  const file = path.join(variable('HARNESS_RUN_FOLDER'), name);
  writeFileSync(file, `#!/bin/sh\n${lines.join('\n')}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A script that answers every call with `text` on its error stream, or on its output with `onOutput`, and exits 1. */
function failingScript(name: string, text: string, onOutput = false): string {
  return scriptOf(name, [`echo '${text}'${onOutput ? '' : ' >&2'}`, 'exit 1']);
}

/** The version reply a docker whose client says `client` and whose server says `server` gives, as the structured query. */
function versionReply(client: string, server: string | undefined): string {
  return JSON.stringify({
    Client: {Version: client, ApiVersion: '1.30'},
    ...(server === undefined
      ? {}
      : {Server: {Version: client, ApiVersion: server}}),
  });
}

/** A docker that answers the structured version query with `reply` and passes every other call on. */
function replyingScript(name: string, reply: string): string {
  return scriptOf(name, [
    `if [ "$1" = version ] && [ "$2" = --format ]; then echo '${reply}'; exit 0; fi`,
    'exec docker "$@"',
  ]);
}

/** What Docker holds that a refused open must leave as it was: its containers, images and volumes, and the folder's. */
async function dockerHolds(
  folder: string,
): Promise<[string, string[], string[]]> {
  return [
    await dockerObjects(),
    await dockerVolumes(),
    await devContainersOf(folder),
  ];
}

/** Triggers Reopen in Container in window `name`, reads the dialog it shows and answers it with `button`. */
async function triggered(
  name: string,
  button: string,
  milliseconds = 60_000,
): Promise<DialogFacts> {
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  running.catch(() => undefined);
  const facts = await dialogFacts(name, milliseconds);
  await answerDialog(name, button);
  await running.catch(() => undefined);
  return facts;
}

/** The window of a folder of the run, with the folder: closed, and its containers removed, by `finish`. */
async function windowOf(
  label: string,
  configuration: Readonly<Record<string, unknown>> = {},
): Promise<{name: string; folder: string}> {
  const folder = devContainerFolder(label, {name: label, ...configuration});
  return {name: await openFolderWindow(folder), folder};
}

/** Closes the window and removes what the row made, and gives the setting back. */
async function finish(name: string, folder: string): Promise<void> {
  await setUserSetting(DOCKER_PATH, undefined);
  await closeWindow(name).catch(() => undefined);
  await removeContainers(folder).catch(() => undefined);
}

/**
 * Sets `dev.containers.dockerPath` to `value` in a local window on a folder, triggers Reopen in Container, answers
 * `button` (Cancel unless a row asks for another) and gives what the window and Docker hold after: the dialog, the
 * window's remote and its reloads, and what Docker holds compared with before.
 */
async function refused(
  name: string,
  folder: string,
  value: string,
  button = 'Cancel',
): Promise<{
  dialog: DialogFacts;
  remoteName: string | null;
  reloaded: boolean;
  untouched: boolean;
}> {
  await setUserSetting(DOCKER_PATH, value);
  const before = await dockerHolds(folder);
  const activated = activations(name);
  const dialog = await triggered(name, button);
  return {
    dialog,
    remoteName: (await windowState(name)).remoteName,
    reloaded: activations(name) !== activated,
    untouched:
      JSON.stringify(await dockerHolds(folder)) === JSON.stringify(before),
  };
}

/** What a refused open must give: the dialog expected, a window that stays local, and nothing made in Docker. */
function stayedLocal(dialog: DialogFacts): {
  dialog: DialogFacts;
  remoteName: null;
  reloaded: false;
  untouched: true;
} {
  return {dialog, remoteName: null, reloaded: false, untouched: true};
}

/** The time in seconds a file of the run holds, as `date +%s` wrote it; none when it was never written. */
function secondsIn(file: string): number {
  return existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
}

/** Whether the process `processId` still runs, as a signal 0 finds it. */
function processRuns(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** The calls a script recorded in `file`, one to a line: the process id and the time in milliseconds it was made. */
function callsIn(
  file: string,
): Array<{processId: number; madeAt: number; text: string}> {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => /^\d+ \d+/u.test(line))
    .map(line => {
      const [processId = '', madeAt = '', ...words] = line.split(' ');
      return {
        processId: Number(processId),
        madeAt: Number(madeAt),
        text: `${processId}: ${words.join(' ')}`,
      };
    });
}

/** The script line that records a call, its process id, the clock in milliseconds and its arguments, in `file`. */
function recordCall(file: string): string {
  return `echo "$$ $('${process.execPath}' -e 'console.log(Date.now())') $*" >>${file}`;
}

/** The recorded calls of `file` that were made 60 s or more before `now` and whose process still runs: F-0201 AC-20's bound is past for each. */
function overdueCalls(file: string, now: number): string[] {
  return callsIn(file)
    .filter(call => now - call.madeAt >= 60_000 && processRuns(call.processId))
    .map(call => call.text);
}

/**
 * Ends every call a hanging script recorded in `file` that still runs. A hung call is left to the row that made it:
 * the Dev Containers view of the local window lists through the same program, and a listing that never ends holds
 * the view's next refresh, so the welcome of a later row never shows.
 */
function endedCalls(file: string): void {
  for (const {processId} of callsIn(file)) {
    try {
      // The call is the exec'd `sleep`. The engine check's own queries were ended at 60 s, and their numbers may belong
      // to other processes now, so only a process that is a `sleep` is ended: `ps` names it alike on Linux and macOS.
      const program = execFileSync('ps', [
        '-o',
        'comm=',
        '-p',
        String(processId),
      ])
        .toString()
        .trim();
      if (path.basename(program) === 'sleep') {
        process.kill(processId, 'SIGKILL');
      }
    } catch {
      // no such process any more
    }
  }
}

/**
 * What a hanging docker's dialog does against F-0201 AC-20's bound: the dialog that stands 29.5 s after the first
 * hung call (none is allowed before 30 s), the dialog once it shows, and the seconds from that call to the reading.
 */
async function dialogAgainstBound(
  name: string,
  calls: string,
): Promise<{standing: unknown; dialog: DialogFacts; took: number}> {
  await waitFor(
    'the first hung call',
    () => Promise.resolve(callsIn(calls).length > 0),
    120_000,
  );
  const start = callsIn(calls)[0]?.madeAt ?? 0;
  await new Promise(resolve => {
    setTimeout(resolve, Math.max(0, start + 29_500 - Date.now()));
  });
  const standing = await dialogOf(name);
  const dialog = await dialogFacts(name, 240_000);
  return {standing, dialog, took: (Date.now() - start) / 1000};
}

/** What the reloaded window of a failed second check shows: F-0202's three-button dialog with `details`, and its place. */
function secondCheckFailed(
  details: string,
  label: string,
): {
  dialog: DialogFacts;
  where: {title: string; indicator: string; holds: string[]};
} {
  return {
    dialog: {
      message: '',
      details,
      buttons: SECOND_CHECK_BUTTONS,
      primary: 'Retry',
      kind: 'error',
    },
    where: {title: `[${label}]`, indicator: 'Opening Remote...', holds: []},
  };
}

describe('the dialogs of the engine checks, and what a refused open leaves (card #3644, F-0201)', function () {
  this.timeout(900_000);

  /** Skips the row where no script can be the engine's program. */
  function needsScripts(context: Mocha.Context): void {
    if (!RUNS_SCRIPTS) {
      context.skip();
    }
  }

  it('F-0201 AC-16 (e16-not-executable): a dockerPath that is a file that is not executable, or that runs through a regular file, shows F-0202’s dialog with Show Log primary, not the missing-Docker dialog, and the window stays local with nothing made', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e16-not-executable');
    const plain = path.join(variable('HARNESS_RUN_FOLDER'), 'e16-plain-file');
    writeFileSync(plain, '#!/bin/sh\nexec docker "$@"\n');
    chmodSync(plain, 0o644);
    try {
      deepStrictEqual(
        [
          await refused(name, folder, plain),
          await refused(name, folder, path.join(plain, 'docker')),
        ],
        [stayedLocal(ENGINE_ERROR), stayedLocal(ENGINE_ERROR)],
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-25 (e25-daemon-text): a docker that fails every call with the daemon’s text, a bare no-such-file text, or a not-found text on its output alone with an empty error stream shows F-0202’s dialog, and nothing is made', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e25-daemon-text');
    const programs = [
      failingScript(
        'e25-daemon',
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
      ),
      failingScript('e25-bare', 'open /run/e25: no such file or directory'),
      failingScript('e25-stdout', 'docker: command not found', true),
    ];
    try {
      const shown = [];
      for (const program of programs) {
        shown.push(await refused(name, folder, program));
      }
      deepStrictEqual(
        shown,
        programs.map(() => stayedLocal(ENGINE_ERROR)),
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-47 (e47-not-found-stderr): a docker that fails every call with a not-found text on its error stream ("context not found", "Error: Not Found") shows the missing-Docker dialog with the configured value, and nothing is made', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e47-not-found');
    const programs = [
      failingScript(
        'e47-context',
        'Failed to initialize: unable to resolve docker endpoint: context "e47": context not found: open /home/user/.docker/contexts/meta/ab12/meta.json: no such file or directory',
      ),
      failingScript('e47-error', 'Error: Not Found'),
    ];
    try {
      const shown = [];
      for (const program of programs) {
        shown.push(await refused(name, folder, program));
      }
      deepStrictEqual(
        shown,
        programs.map(program => stayedLocal(missingDockerReading(program))),
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-38 (e38-no-shell): a dockerPath of ~/bin/<name> or $HOME/bin/<name> with that program in the home folder, of the docker with an argument, or of a bare name whose program lies only in the opened folder shows the missing-Docker dialog with the value as written, and no program runs', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e38-no-shell');
    const marker = path.join(variable('HARNESS_RUN_FOLDER'), 'e38-ran');
    const unique = `acceptance-e38-${String(process.pid)}`;
    const homeBin = path.join(os.homedir(), 'bin');
    const madeHomeBin = !existsSync(homeBin);
    mkdirSync(homeBin, {recursive: true});
    const program = path.join(homeBin, unique);
    writeFileSync(
      program,
      `#!/bin/sh\necho ran >>${marker}\nexec docker "$@"\n`,
    );
    chmodSync(program, 0o755);
    const bare = `${unique}-bare`;
    writeFileSync(
      path.join(folder, bare),
      `#!/bin/sh\necho ran >>${marker}\nexec docker "$@"\n`,
    );
    chmodSync(path.join(folder, bare), 0o755);
    const docker = execFileSync('which', ['docker']).toString().trim();
    const values = [
      `~/bin/${unique}`,
      `$HOME/bin/${unique}`,
      `${docker} --debug`,
      bare,
    ];
    try {
      const shown = [];
      for (const value of values) {
        shown.push(await refused(name, folder, value));
      }
      deepStrictEqual(
        {
          shown,
          started: existsSync(marker) ? readFileSync(marker, 'utf8') : '',
        },
        {
          shown: values.map(value => stayedLocal(missingDockerReading(value))),
          started: '',
        },
      );
    } finally {
      rmSync(program, {force: true});
      if (madeHomeBin) {
        rmSync(homeBin, {recursive: true, force: true});
      }
      await finish(name, folder);
    }
  });

  it('F-0201 AC-22 (e22-setting-read-again): after an attempt failed on a missing program, another missing name in the setting gives a dialog that names the new value without a restart, and removing it makes the default docker connect', async function () {
    // No script runs here: Windows shows 7.E10's dialog for a missing program, which names no value, so there the dialog
    // would not name the new one.
    if (process.platform === 'win32') {
      this.skip();
    }
    const {name, folder} = await windowOf('e22-read-again');
    const first = path.join(variable('HARNESS_RUN_FOLDER'), 'e22-first');
    const second = path.join(variable('HARNESS_RUN_FOLDER'), 'e22-second');
    try {
      const shown = [
        await refused(name, folder, first),
        await refused(name, folder, second),
      ];
      await setUserSetting(DOCKER_PATH, undefined);
      await reopenInContainer(name);
      deepStrictEqual(
        {
          shown,
          remoteName: (await windowState(name)).remoteName,
          dialog: await dialogOf(name),
        },
        {
          shown: [first, second].map(value =>
            stayedLocal(missingDockerReading(value)),
          ),
          remoteName: 'dev-container',
          dialog: undefined,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-21 (e21-old-engine): a docker that reports Version 17.0.0 and an API of 1.30 shows the Ignore | License | Cancel | Install dialog on every trigger, Cancel stops with nothing made and the window local, and Ignore connects with no second dialog, after which reopening locally and triggering again shows it again', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e21-old-engine');
    const program = replyingScript('e21-old', versionReply('17.0.0', '1.30'));
    try {
      const cancelled = [
        await refused(name, folder, program),
        await refused(name, folder, program),
      ];
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const asked = await dialogFacts(name);
      await answerDialog(name, 'Ignore');
      await running.catch(() => undefined);
      await connectedToContainer(name);
      const connected = {
        remoteName: (await windowState(name)).remoteName,
        dialog: await dialogOf(name),
      };
      await reloadingCommand(name, 'remote-containers.reopenLocally');
      const local = (await windowState(name)).remoteName;
      const again = await triggered(name, 'Cancel');
      deepStrictEqual(
        {cancelled, asked, connected, local, again},
        {
          cancelled: [stayedLocal(OLD_ENGINE), stayedLocal(OLD_ENGINE)],
          asked: OLD_ENGINE,
          connected: {remoteName: 'dev-container', dialog: undefined},
          local: null,
          again: OLD_ENGINE,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-21 (e21-pages): License and Install of the old-engine dialog open the vendor’s own pages, never a Microsoft short link, and leave the window local with nothing made', async function () {
    needsScripts(this);
    installBrowser();
    const {name, folder} = await windowOf('e21-pages');
    const program = replyingScript(
      'e21-pages-docker',
      versionReply('17.0.0', '1.30'),
    );
    try {
      await setUserSetting(DOCKER_PATH, program);
      const before = await dockerHolds(folder);
      const activated = activations(name);
      const opened: string[][] = [];
      for (const button of ['License', 'Install']) {
        const running = inWindow(name, 'remote-containers.reopenInContainer');
        running.catch(() => undefined);
        await dialogFacts(name);
        await answerDialog(name, button);
        // Core asks before it opens a page of another site.
        await waitForDialog(name, 30_000);
        await answerDialog(name, 'Open');
        await running.catch(() => undefined);
        await waitFor(
          `the page of ${button} to be opened`,
          () => Promise.resolve(openedUrls().length > opened.length),
          30_000,
        );
        opened.push(openedUrls());
      }
      deepStrictEqual(
        {
          opened: opened.map(urls => urls.at(-1)),
          microsoft: openedUrls().some(url => /aka\.ms|microsoft/i.test(url)),
          remoteName: (await windowState(name)).remoteName,
          reloaded: activations(name) !== activated,
          untouched:
            JSON.stringify(await dockerHolds(folder)) ===
            JSON.stringify(before),
        },
        {
          opened: [
            'https://www.docker.com/legal/docker-subscription-service-agreement/',
            'https://docs.docker.com/engine/install/',
          ],
          microsoft: false,
          remoteName: null,
          reloaded: false,
          untouched: true,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-31 (e31-api-version): a docker whose server API is 1.34 shows the old-engine dialog whatever its version, and one whose server API is 1.35, or whose Version is 17.0.0 with an API of 1.51, connects with no dialog', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e31-api-version');
    try {
      const refusal = await refused(
        name,
        folder,
        replyingScript('e31-134', versionReply('29.8.1', '1.34')),
      );
      const connects: Array<[string | null, unknown]> = [];
      for (const [label, reply] of [
        ['e31-135', versionReply('29.8.1', '1.35')],
        ['e31-old-version', versionReply('17.0.0', '1.51')],
      ] as const) {
        await setUserSetting(DOCKER_PATH, replyingScript(label, reply));
        await reopenInContainer(name);
        connects.push([
          (await windowState(name)).remoteName,
          await dialogOf(name),
        ]);
        await reloadingCommand(name, 'remote-containers.reopenLocally');
      }
      deepStrictEqual(
        {refusal, connects},
        {
          refusal: stayedLocal(OLD_ENGINE),
          connects: [
            ['dev-container', undefined],
            ['dev-container', undefined],
          ],
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-48 (e48-other-queries): a docker whose client and structured version queries work but whose buildx and server-version queries exit 1 shows no dialog, and the window connects', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e48-other-queries');
    const program = scriptOf('e48-docker', [
      'if [ "$1" = buildx ] && [ "$2" = version ]; then exit 1; fi',
      'if [ "$1" = version ] && [ "$3" = "{{.Server.Version}}" ]; then exit 1; fi',
      'exec docker "$@"',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      await reopenInContainer(name);
      deepStrictEqual(
        {
          remoteName: (await windowState(name)).remoteName,
          dialog: await dialogOf(name),
        },
        {remoteName: 'dev-container', dialog: undefined},
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-36, AC-46 (e36-second-check): a docker that passes the first check and fails the second with the permission text, or with any other text, gives F-0202’s three-button dialog with its own detail in the reloaded window, Retry primary, and Edit devcontainer.json Locally returns the window to the folder with the configuration open', async function () {
    needsScripts(this);
    const permission =
      'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock';
    const other = 'Cannot connect to the Docker daemon';
    const seen = [];
    for (const [label, text] of [
      ['e36-permission', permission],
      ['e36-other', other],
    ] as const) {
      const {name, folder} = await windowOf(label);
      const program = scriptOf(`${label}-docker`, [
        `if [ $# -eq 1 ] && [ "$1" = version ]; then echo '${text}' >&2; exit 1; fi`,
        'exec docker "$@"',
      ]);
      try {
        await setUserSetting(DOCKER_PATH, program);
        await reopenStarted(name);
        const dialog = await dialogFacts(name, 180_000);
        const where = {
          title: await windowTitle(name),
          indicator: (await statusItem(name, 'status.host')).text,
          holds: await devContainersOf(folder),
        };
        seen.push({dialog, where});
        if (label === 'e36-other') {
          const before = activations(name);
          await answerDialog(name, 'Edit devcontainer.json Locally');
          await waitFor(
            `window ${name} to activate in its local folder`,
            () => activations(name) > before,
            30_000,
          );
          const configuration = path.join(
            folder,
            '.devcontainer',
            'devcontainer.json',
          );
          await waitFor(
            `the active editor of ${name} to be ${configuration}`,
            async () => (await activeEditorOf(name)) === configuration,
            30_000,
          );
          seen.push({
            returned: (await windowState(name)).remoteName,
            editor: await activeEditorOf(name),
          });
        }
      } finally {
        await finish(name, folder);
      }
    }
    deepStrictEqual(seen, [
      secondCheckFailed(
        "Current user does not have permission to run 'docker'. Try adding the user to the 'docker' group.",
        'e36-permission',
      ),
      secondCheckFailed(
        'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.',
        'e36-other',
      ),
      {
        returned: null,
        editor: path.join(
          variable('HARNESS_RUN_FOLDER'),
          'e36-other',
          '.devcontainer',
          'devcontainer.json',
        ),
      },
    ]);
  });

  it('F-0201 AC-20 (e20-hang-first): the first-check hang clause: a docker whose every call never exits shows no dialog 29.5 s after its first call and gives the engine-error dialog within 65 s of it, and every call of the docker that is 60 s old is ended', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e20-hang-first');
    const calls = path.join(variable('HARNESS_RUN_FOLDER'), 'e20-first-calls');
    rmSync(calls, {force: true});
    const program = scriptOf('e20-first', [
      recordCall(calls),
      'exec sleep 3600',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const {standing, dialog, took} = await dialogAgainstBound(name, calls);
      await new Promise(resolve => setTimeout(resolve, 3000));
      const overdue = overdueCalls(calls, Date.now());
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          standing,
          dialog,
          withinBound: took >= 29.5 && took <= 65,
          overdue,
        },
        {
          standing: undefined,
          dialog: ENGINE_ERROR,
          withinBound: true,
          overdue: [],
        },
      );
    } finally {
      await finish(name, folder);
      endedCalls(calls);
    }
  });

  it('F-0201 AC-20 (e20-hang-second): the second-check hang clause: a docker whose first-check queries pass and whose second-check query never exits shows no dialog in the reloaded window 29.5 s after the query and gives the three-button dialog of S144 within 65 s of it, and every call of the docker that is 60 s old is ended', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e20-hang-second');
    const calls = path.join(variable('HARNESS_RUN_FOLDER'), 'e20-second-calls');
    rmSync(calls, {force: true});
    const program = scriptOf('e20-second', [
      `if [ $# -eq 1 ] && [ "$1" = version ]; then ${recordCall(calls)}; exec sleep 3600; fi`,
      'exec docker "$@"',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      await reopenStarted(name);
      const {standing, dialog, took} = await dialogAgainstBound(name, calls);
      await new Promise(resolve => setTimeout(resolve, 3000));
      const overdue = overdueCalls(calls, Date.now());
      deepStrictEqual(
        {
          standing,
          dialog,
          withinBound: took >= 29.5 && took <= 65,
          overdue,
        },
        {
          standing: undefined,
          dialog: {
            message: '',
            details:
              'Docker returned an error. Make sure the Docker daemon is running and select an option how to proceed.',
            buttons: SECOND_CHECK_BUTTONS,
            primary: 'Retry',
            kind: 'error',
          },
          withinBound: true,
          overdue: [],
        },
      );
    } finally {
      await finish(name, folder);
      endedCalls(calls);
    }
  });

  it('F-0201 AC-20 (e20-slow-build): the slow build clause: a working docker whose image build takes longer than 60 s is not interrupted, and the window connects with no dialog', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e20-slow-build', {
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN true\n`,
    );
    const slowed = path.join(variable('HARNESS_RUN_FOLDER'), 'e20-slowed');
    const finished = path.join(variable('HARNESS_RUN_FOLDER'), 'e20-finished');
    rmSync(slowed, {force: true});
    rmSync(finished, {force: true});
    const program = scriptOf('e20-slow', [
      'if [ "$1" = build ] || { [ "$1" = buildx ] && [ "$2" = build ]; }; then',
      `  if [ ! -f ${slowed} ]; then date +%s >${slowed}; sleep 70; date +%s >${finished}; fi`,
      'fi',
      'exec docker "$@"',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      await reopenInContainer(name, 600_000);
      // The build ran on past 60 s: its program wrote both the time it was slowed from and the time it was let go.
      deepStrictEqual(
        {
          slowedFor: secondsIn(finished) - secondsIn(slowed) >= 65,
          remoteName: (await windowState(name)).remoteName,
          dialog: await dialogOf(name),
        },
        {slowedFor: true, remoteName: 'dev-container', dialog: undefined},
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-20 (e20-slow-pull): the slow pull clause: a working docker whose image pull takes longer than 60 s is not interrupted, and the window connects with no dialog', async function () {
    needsScripts(this);
    const image = 'e20-pull-image:latest';
    const {name, folder} = await windowOf('e20-slow-pull', {image});
    const slowed = path.join(variable('HARNESS_RUN_FOLDER'), 'e20-pull-slowed');
    const finished = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'e20-pull-finished',
    );
    rmSync(slowed, {force: true});
    rmSync(finished, {force: true});
    const program = scriptOf('e20-pull', [
      'if [ "$1" = pull ]; then',
      `  if [ ! -f ${slowed} ]; then date +%s >${slowed}; sleep 70; docker tag ${variable('HARNESS_DEVCONTAINER_IMAGE')} ${image}; date +%s >${finished}; fi`,
      '  exit 0',
      'fi',
      'exec docker "$@"',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await connectedToContainer(name, 600_000);
      // The pull ran on past 60 s: its program wrote both the time it was slowed from and the time it was let go.
      deepStrictEqual(
        {
          slowedFor: secondsIn(finished) - secondsIn(slowed) >= 65,
          remoteName: (await windowState(name)).remoteName,
          dialog: await dialogOf(name),
        },
        {slowedFor: true, remoteName: 'dev-container', dialog: undefined},
      );
    } finally {
      await finish(name, folder);
      try {
        execFileSync('docker', ['rmi', '--force', image], {stdio: 'ignore'});
      } catch {
        // the image is gone already
      }
    }
  });
});

/** The links the buttons of the engine dialogs open: the vendor's own pages (F-0201 BR-16), never a Microsoft short link. */
const LINKS = {
  install: 'https://docs.docker.com/engine/install/',
  licence:
    'https://www.docker.com/legal/docker-subscription-service-agreement/',
  permission: 'https://docs.docker.com/engine/install/linux-postinstall/',
  compose: 'https://docs.docker.com/compose/install/',
};

/** What window `name` shows after a dialog was answered: a dialog still up, the remote it is on, and whether `folder` holds what `before` says. */
async function standing(
  name: string,
  folder: string,
  before: unknown,
): Promise<{dialog: unknown; remoteName: unknown; untouched: boolean}> {
  return {
    dialog: await dialogOf(name),
    remoteName: (await windowState(name)).remoteName,
    untouched:
      JSON.stringify(await dockerHolds(folder)) === JSON.stringify(before),
  };
}

/**
 * Triggers Reopen in Container in window `name`, answers the dialog it shows with `button`, and answers core's question
 * about opening another site with Open when the button opens a page; gives the addresses the recording browser was
 * given since, and puts the dialog it read in `read`.
 */
async function pressed(
  name: string,
  button: string,
  read: DialogFacts[] = [],
): Promise<string[]> {
  const before = openedUrls().length;
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  running.catch(() => undefined);
  read.push(await dialogFacts(name));
  await answerDialog(name, button);
  if (button !== 'Cancel') {
    await waitForDialog(name, 30_000);
    await answerDialog(name, 'Open');
    await waitFor(
      `the page of ${button} to be opened`,
      () => Promise.resolve(openedUrls().length > before),
      30_000,
    );
  }
  await running.catch(() => undefined);
  return openedUrls().slice(before);
}

/** The start of the notification that a folder with a configuration shows, which is not this command's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

describe('the answers to the dialogs of the engine checks (card #3645, F-0201)', function () {
  this.timeout(900_000);

  /** Skips the row where no script can be the engine's program. */
  function needsScripts(context: Mocha.Context): void {
    if (!RUNS_SCRIPTS) {
      context.skip();
    }
  }

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerComposePath', undefined);
    await removeComposeContainers();
  });

  it('F-0201 AC-3, F-0203 AC-36 (e3-answers): in the missing-Docker dialog of a configured program that does not resolve, with its detail naming the program and the license, License, Cancel and Install (primary) in that order and no notification, Install and License open the vendor’s own pages, never Microsoft’s short links, and Cancel opens nothing, and the window stays local with nothing made after each', async function () {
    // The criterion is for Linux; the dialog of a missing program on Windows names no value (7.E10).
    if (process.platform === 'win32') {
      this.skip();
    }
    installBrowser();
    const {name, folder} = await windowOf('e3-answers');
    const value = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'e3-no-such-docker',
    );
    try {
      await setUserSetting(DOCKER_PATH, value);
      const before = await dockerHolds(folder);
      const activated = activations(name);
      const answers: Record<string, string[]> = {};
      const read: DialogFacts[] = [];
      const notified: string[][] = [];
      for (const button of ['Install', 'License', 'Cancel']) {
        answers[button] = await pressed(name, button, read);
        notified.push(
          (await notifications(name)).filter(
            text => !text.startsWith(REOPEN_NOTIFICATION),
          ),
        );
      }
      deepStrictEqual(
        {
          read,
          notified,
          answers,
          microsoft: openedUrls().some(url => /aka\.ms|microsoft/i.test(url)),
          remoteName: (await windowState(name)).remoteName,
          reloaded: activations(name) !== activated,
          untouched:
            JSON.stringify(await dockerHolds(folder)) ===
            JSON.stringify(before),
        },
        {
          read: [
            missingDockerReading(value),
            missingDockerReading(value),
            missingDockerReading(value),
          ],
          notified: [[], [], []],
          answers: {
            Install: [LINKS.install],
            License: [LINKS.licence],
            Cancel: [],
          },
          microsoft: false,
          remoteName: null,
          reloaded: false,
          untouched: true,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-7 (e7-permission): a docker that fails with the permission text shows the permission dialog with Documentation primary, Documentation opens the vendor’s page, never Microsoft’s short link, and Cancel closes it with the window local and nothing made, again on a second trigger', async function () {
    needsScripts(this);
    installBrowser();
    const {name, folder} = await windowOf('e7-permission');
    const program = failingScript(
      'e7-denied',
      'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock',
    );
    const dialog: DialogFacts = {
      message: "Current user does not have permission to run 'docker'.",
      details: "Try adding the user to the 'docker' group.",
      buttons: coreButtons(['Cancel', 'Documentation']),
      primary: 'Documentation',
      kind: 'error',
    };
    try {
      await setUserSetting(DOCKER_PATH, program);
      const before = await dockerHolds(folder);
      const activated = activations(name);
      const asked: DialogFacts[] = [];
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      asked.push(await dialogFacts(name));
      await answerDialog(name, 'Documentation');
      await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await running.catch(() => undefined);
      const pages = openedUrls().slice();
      const again = await triggered(name, 'Cancel');
      deepStrictEqual(
        {
          asked,
          pages,
          microsoft: openedUrls().some(url =>
            /go\.microsoft|aka\.ms/i.test(url),
          ),
          again,
          remoteName: (await windowState(name)).remoteName,
          reloaded: activations(name) !== activated,
          untouched:
            JSON.stringify(await dockerHolds(folder)) ===
            JSON.stringify(before),
        },
        {
          asked: [dialog],
          pages: [LINKS.permission],
          microsoft: false,
          again: dialog,
          remoteName: null,
          reloaded: false,
          untouched: true,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-12 (e12-no-compose-part): dismissing the no-Compose dialog with the same setting twice shows it again each time, with the window local and no container, volume or image made', async function () {
    needsScripts(this);
    await setUserSetting(DOCKER_PATH, dockerWithoutPlugin());
    await setUserSetting('dev.containers.dockerComposePath', '/nowhere/dc');
    const folder = composeFolder({
      name: 'e12-no-compose',
      place: 'devcontainer',
    });
    const name = await openFolderWindow(folder);
    try {
      const before = await dockerHolds(folder);
      const shown: DialogFacts[] = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        shown.push(await triggered(name, 'Cancel'));
      }
      const expected: DialogFacts = {
        message: 'Docker Compose required',
        details: "Command not found: '/nowhere/dc'.",
        buttons: coreButtons(['Cancel', 'Documentation']),
        primary: 'Documentation',
        kind: 'error',
      };
      deepStrictEqual(
        {
          shown,
          remoteName: (await windowState(name)).remoteName,
          untouched:
            JSON.stringify(await dockerHolds(folder)) ===
            JSON.stringify(before),
        },
        {shown: [expected, expected], remoteName: null, untouched: true},
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-6 (c143-dialogs-documentation): the no-Compose dialog is the modal S134 with S079 naming /nowhere/dc, buttons Cancel and Documentation with Documentation primary; Documentation opens the vendor’s own Compose page, never a Microsoft short link, and Cancel closes the dialog; the window stays local and nothing is created', async function () {
    needsScripts(this);
    installBrowser();
    await setUserSetting(DOCKER_PATH, dockerWithoutPlugin());
    await setUserSetting('dev.containers.dockerComposePath', '/nowhere/dc');
    const folder = composeFolder({
      name: 'c143-documentation',
      place: 'devcontainer',
    });
    const name = await openFolderWindow(folder);
    try {
      const before = await dockerHolds(folder);
      const read: DialogFacts[] = [];
      const pages = await pressed(name, 'Documentation', read);
      const afterDocumentation = await standing(name, folder, before);
      read.push(await triggered(name, 'Cancel'));
      const afterCancel = await standing(name, folder, before);
      const expected: DialogFacts = {
        message: 'Docker Compose required',
        details: "Command not found: '/nowhere/dc'.",
        buttons: coreButtons(['Cancel', 'Documentation']),
        primary: 'Documentation',
        kind: 'error',
      };
      deepStrictEqual(
        {
          read,
          pages,
          microsoft: pages.some(url => /go\.microsoft|aka\.ms/i.test(url)),
          afterDocumentation,
          afterCancel,
        },
        {
          read: [expected, expected],
          pages: [LINKS.compose],
          microsoft: false,
          afterDocumentation: {
            dialog: undefined,
            remoteName: null,
            untouched: true,
          },
          afterCancel: {dialog: undefined, remoteName: null, untouched: true},
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-36 (e36-rebuild): Rebuild Container in a window connected to a container, with a docker that fails the second check with the permission text, shows the three-button dialog in the reloaded window, whose title and indicator are still the container’s and whose container was not touched', async function () {
    needsScripts(this);
    const {name, folder} = await windowOf('e36-rebuild');
    const program = scriptOf('e36-rebuild-docker', [
      `if [ $# -eq 1 ] && [ "$1" = version ] && [ -f ${path.join(variable('HARNESS_RUN_FOLDER'), 'e36-rebuild-fails')} ]; then echo 'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock' >&2; exit 1; fi`,
      'exec docker "$@"',
    ]);
    try {
      await setUserSetting(DOCKER_PATH, program);
      await reopenInContainer(name);
      const before = await devContainersOf(folder);
      writeFileSync(
        path.join(variable('HARNESS_RUN_FOLDER'), 'e36-rebuild-fails'),
        '',
      );
      await reloadingCommand(name, 'remote-containers.rebuildContainer');
      const dialog = await dialogFacts(name, 180_000);
      deepStrictEqual(
        {
          dialog,
          title: await windowTitle(name),
          indicator: (await statusItem(name, 'status.host')).text,
          containers: await devContainersOf(folder),
          before: before.length,
        },
        {
          dialog: {
            message: '',
            details:
              "Current user does not have permission to run 'docker'. Try adding the user to the 'docker' group.",
            buttons: SECOND_CHECK_BUTTONS,
            primary: 'Retry',
            kind: 'error',
          },
          title: `[e36-rebuild [Dev Container: e36-rebuild]]`,
          indicator: 'Opening Remote...',
          containers: before,
          before: 1,
        },
      );
    } finally {
      rmSync(path.join(variable('HARNESS_RUN_FOLDER'), 'e36-rebuild-fails'), {
        force: true,
      });
      await finish(name, folder);
    }
  });

  it('F-0201 AC-30 (e30-restart): after the no-Compose dialog, Compose made to work without changing the setting and the window restarted, Reopen in Container resolves Compose and the window connects', async function () {
    needsScripts(this);
    await setUserSetting(DOCKER_PATH, dockerWithoutPlugin());
    const later = path.join(variable('HARNESS_RUN_FOLDER'), 'e30-later', 'dc');
    await setUserSetting('dev.containers.dockerComposePath', later);
    const folder = composeFolder({name: 'e30-restart', place: 'devcontainer'});
    const first = await openFolderWindow(folder);
    let second: string | undefined;
    try {
      const asked = await triggered(first, 'Cancel');
      scriptAt(later, standaloneLines('1.29.0'));
      await closeWindow(first);
      second = await openFolderWindow(folder);
      await reopenInContainer(second);
      deepStrictEqual(
        {
          asked: asked.details,
          remoteName: (await windowState(second)).remoteName,
          containers: (await devContainersOf(folder)).length > 0,
          dialog: await dialogOf(second),
        },
        {
          asked: `Command not found: '${later}'.`,
          remoteName: 'dev-container',
          containers: true,
          dialog: undefined,
        },
      );
    } finally {
      await closeWindow(first).catch(() => undefined);
      await finish(second ?? first, folder);
    }
  });
});

/** F-0202's dialog for an executable that could not be spawned at the second check (S339). */
const NOT_SPAWNED =
  "The 'docker' command was not found. Make sure Docker is installed.";

describe('the engine checks of a rebuilt or switched container and of Compose files (card #3798, F-0201)', function () {
  this.timeout(900_000);

  /** Skips the row where no script can be the engine's program. */
  function needsScripts(context: Mocha.Context): void {
    if (!RUNS_SCRIPTS) {
      context.skip();
    }
  }

  afterEach(async () => {
    await setUserSetting(DOCKER_PATH, undefined);
    await setUserSetting('dev.containers.dockerComposePath', undefined);
    await removeComposeContainers();
  });

  /** What the reloading window of a rebuild or a switch shows when the program cannot be spawned (the window's name carries the run's engine where it is a named endpoint, as on the Windows job). */
  function notSpawned(
    label: string,
    container = label,
  ): {
    dialog: DialogFacts;
    title: string;
    indicator: string;
  } {
    return {
      dialog: {
        message: '',
        details: NOT_SPAWNED,
        buttons: SECOND_CHECK_BUTTONS,
        primary: 'Retry',
        kind: 'error',
      },
      title: `[${label} [Dev Container: ${container}${engineSuffix()}]]`,
      indicator: 'Opening Remote...',
    };
  }

  /** A window connected to the container of a folder, with its folder. */
  async function connectedWindow(
    label: string,
    configuration: Readonly<Record<string, unknown>> = {},
  ): Promise<{name: string; folder: string}> {
    const opened = await windowOf(label, configuration);
    await reopenInContainer(opened.name);
    return opened;
  }

  it('F-0201 AC-50 (e50-nocache): in a window connected to a container, with the program changed to a missing one, Rebuild Container Without Cache shows the three-button dialog of S339 in the reloaded window, with the container’s title and Opening Remote...', async () => {
    // No script runs here, so Windows runs it too: any failed spawn at the second check is S339 (BR-3), with Retry first there.
    const {name, folder} = await connectedWindow('e50-nocache');
    try {
      await setUserSetting(
        DOCKER_PATH,
        path.join(variable('HARNESS_RUN_FOLDER'), 'e50-no-such-docker'),
      );
      await reloadingCommand(name, 'remote-containers.rebuildContainerNoCache');
      const dialog = await dialogFacts(name, 180_000);
      deepStrictEqual(
        {
          dialog,
          title: await windowTitle(name),
          indicator: (await statusItem(name, 'status.host')).text,
        },
        notSpawned('e50-nocache'),
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-50 (e50-switch): in the same state, Switch Container in a folder with two configurations asks its pick first, and after a pick the reloaded window shows the same dialog of S339', async () => {
    // No script runs here, so Windows runs it too: the reload's own check shows S339 for any failed spawn (7.E14).

    const folder = devContainerFolder('e50-switch', {name: 'Main'});
    const other = path.join(
      folder,
      '.devcontainer',
      'other',
      'devcontainer.json',
    );
    mkdirSync(path.dirname(other), {recursive: true});
    writeFileSync(
      other,
      JSON.stringify({
        name: 'Other',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    const name = await openFolderWindow(folder);
    try {
      const connecting = inWindow(name, 'remote-containers.reopenInContainer');
      await waitForQuickPick(name, 60_000);
      await chooseQuickPickItem(name, 'Main');
      await connecting.catch(() => undefined);
      await connectedToContainer(name, 300_000);
      await setUserSetting(
        DOCKER_PATH,
        path.join(variable('HARNESS_RUN_FOLDER'), 'e50-no-such-docker'),
      );
      const switching = inWindow(name, 'remote-containers.switchContainer');
      switching.catch(() => undefined);
      await waitForQuickPick(name, 60_000);
      const asked = (await quickPickFacts(name))?.placeholder;
      await chooseQuickPickItem(name, 'Other');
      const dialog = await dialogFacts(name, 180_000);
      // The title is not asserted: the reload opens another configuration's authority, and the spec says nothing of the
      // title the window has meanwhile (only Rebuild's, which keeps the container's).
      const expected = notSpawned('e50-switch');
      deepStrictEqual(
        {
          asked,
          dialog,
          indicator: (await statusItem(name, 'status.host')).text,
        },
        {
          asked: 'Select a devcontainer.json file.',
          dialog: expected.dialog,
          indicator: expected.indicator,
        },
      );
    } finally {
      await finish(name, folder);
    }
  });

  it('F-0201 AC-51 (e51-compose-path): a Compose file named tools/dc or ./tools/dc in the folder runs the Compose calls and the window connects; ~/bin/<name>, $HOME/bin/<name>, an absolute path with an argument and a bare name whose file is only in the folder show the no-Compose dialog with the value as written, and none of the files runs', async function () {
    needsScripts(this);
    await setUserSetting(DOCKER_PATH, dockerWithoutPlugin());
    const marker = path.join(variable('HARNESS_RUN_FOLDER'), 'e51-called');
    const connected: Array<[string, string | null, boolean]> = [];
    for (const value of ['tools/dc', './tools/dc']) {
      rmSync(marker, {force: true});
      const folder = composeFolder({
        name: `e51-relative-${String(connected.length)}`,
        place: 'devcontainer',
      });
      scriptAt(
        path.join(folder, 'tools', 'dc'),
        standaloneLines('1.29.0', marker),
      );
      await setUserSetting('dev.containers.dockerComposePath', value);
      const name = await openFolderWindow(folder);
      try {
        await reopenInContainer(name);
        connected.push([
          value,
          (await windowState(name)).remoteName,
          existsSync(marker),
        ]);
      } finally {
        await closeWindow(name).catch(() => undefined);
        await removeComposeContainers();
      }
    }
    rmSync(marker, {force: true});
    const unique = `acceptance-e51-${String(process.pid)}`;
    const homeBin = path.join(os.homedir(), 'bin');
    const madeHomeBin = !existsSync(homeBin);
    const inHome = scriptAt(
      path.join(homeBin, unique),
      standaloneLines('1.29.0', marker),
    );
    const plain = scriptAt(
      path.join(variable('HARNESS_RUN_FOLDER'), 'e51-absolute', 'dc'),
      standaloneLines('1.29.0', marker),
    );
    const folder = composeFolder({name: 'e51-refused', place: 'devcontainer'});
    scriptAt(path.join(folder, 'dc-bare'), standaloneLines('1.29.0', marker));
    const values = [
      `~/bin/${unique}`,
      `$HOME/bin/${unique}`,
      `${plain} --verbose`,
      'dc-bare',
    ];
    const name = await openFolderWindow(folder);
    try {
      const shown: DialogFacts[] = [];
      for (const value of values) {
        await setUserSetting('dev.containers.dockerComposePath', value);
        shown.push(await triggered(name, 'Cancel'));
      }
      deepStrictEqual(
        {
          connected,
          shown,
          started: existsSync(marker),
          remoteName: (await windowState(name)).remoteName,
        },
        {
          connected: [
            ['tools/dc', 'dev-container', true],
            ['./tools/dc', 'dev-container', true],
          ],
          shown: values.map(value => ({
            message: 'Docker Compose required',
            details: `Command not found: '${value}'.`,
            buttons: coreButtons(['Cancel', 'Documentation']),
            primary: 'Documentation',
            kind: 'error',
          })),
          started: false,
          remoteName: null,
        },
      );
    } finally {
      rmSync(inHome, {force: true});
      if (madeHomeBin) {
        rmSync(homeBin, {recursive: true, force: true});
      }
      await finish(name, folder);
    }
  });
});
