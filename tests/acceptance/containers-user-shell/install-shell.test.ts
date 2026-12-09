/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a window whose PATH is what VS Code core resolved from the
 * user's login shell (card #5184, F-1201): the run's home holds a `.bash_profile` that each row writes before it
 * restarts the editor, and the launch does not say it was started from a command line, so core runs that shell.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeWindow,
  relaunchEditor,
  userSettings,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {answerDialog, centreFacts, dialogOf} from '../windows/renderer.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  dialogShown,
  runCommand,
  secondLine,
} from '../containers-user-cli/install-support.ts';

const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home');
const PROFILE = path.join(HOME, '.bash_profile');
const BIN_FOLDER = path.join(HOME, 'bin');
/** The file a profile writes when it has run to its end. */
const FINISHED = path.join(HOME, 'profile-finished');

/** What a profile that puts `~/bin` on the PATH writes, after `delaySeconds` of its own work. */
function profileOf(delaySeconds = 0): string {
  return `${delaySeconds > 0 ? `sleep ${String(delaySeconds)}\n` : ''}export PATH="$HOME/bin:$PATH"\ntouch "$HOME/profile-finished"\n`;
}

/** The setting of core that bounds the resolution of the login shell, in seconds. */
const RESOLUTION_TIMEOUT = 'application.shellEnvironmentResolutionTimeout';

/** The text of the dialog when no folder qualifies. */
const NO_CANDIDATE = 'The devcontainer CLI needs to be included your PATH';

/**
 * The source a notification of the extension carries: VS Code prints the display name of the extension that raised it,
 * which core's own notices (the shell environment's among them) and the other extensions' do not.
 */
const EXTENSION_SOURCE = (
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
  ) as {displayName: string}
).displayName;

/**
 * The notifications the extension raised in window `name` so far, by their source, read from the notification centre,
 * which keeps a notification after its toast went (the containers extension keeps no record of what it shows, unlike
 * Remote - SSH's). Core's own notices, the shell environment's among them, carry no extension's source.
 */
async function extensionNoticesOf(windowName: string): Promise<string[]> {
  return (await centreFacts(windowName))
    .filter(each => each.source.includes(EXTENSION_SOURCE))
    .map(each => each.message);
}

describe('Install devcontainer CLI after core has resolved a login shell (card #5184, F-1201)', function () {
  this.timeout(600_000);
  let folder = '';
  let name = '';

  before(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'c3828-shell-'));
    mkdirSync(HOME, {recursive: true});
  });

  afterEach(async () => {
    await closeWindow(name).catch(() => undefined);
    rmSync(BIN_FOLDER, {recursive: true, force: true});
    rmSync(PROFILE, {force: true});
  });

  after(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  /**
   * Restarts the editor on the profile now on the disk, so that core resolves it, opens the folder in a window, and tells
   * whether the profile had finished when the editor's first window answered.
   */
  async function restarted(reason: string): Promise<boolean> {
    rmSync(FINISHED, {force: true});
    await relaunchEditor({}, reason);
    const finished = existsSync(FINISHED);
    name = await openFolderWindow(folder);
    return finished;
  }

  it('F-1201 AC-19 (c3828-profile-edit): a profile edited on the disk changes nothing until the window restarts: the next run still says the link is there, and the restart then finds no folder', async () => {
    mkdirSync(BIN_FOLDER, {recursive: true});
    writeFileSync(PROFILE, profileOf());
    await restarted('a profile that puts ~/bin on the PATH');
    void runCommand(name);
    const offer = await dialogShown(
      name,
      'The devcontainer CLI needs to be in your PATH',
    );
    await answerDialog(name, 'Create');
    await dialogShown(
      name,
      `The devcontainer CLI has been symlinked in ${BIN_FOLDER}`,
    );
    await answerDialog(name, 'OK');
    const [command = ''] = readdirSync(BIN_FOLDER);
    const shown = [];
    for (const edited of [false, true]) {
      if (edited) {
        writeFileSync(PROFILE, 'export PATH="$PATH"\n');
      }
      void runCommand(name);
      shown.push(
        await dialogShown(
          name,
          `The devcontainer CLI is already symlinked in ${BIN_FOLDER}`,
        ),
      );
      await answerDialog(name, 'OK');
    }
    await closeWindow(name);
    await restarted('the edited profile');
    void runCommand(name);
    const restartedOffer = await dialogShown(name, NO_CANDIDATE);
    await answerDialog(name, 'Cancel');
    deepStrictEqual(
      [offer.details, shown[0], shown[1], restartedOffer],
      [
        [`Create a symlink in ${BIN_FOLDER}?`],
        {
          message: `The devcontainer CLI is already symlinked in ${BIN_FOLDER}`,
          details: secondLine(command),
          buttons: ['OK'],
          primary: 'OK',
          kind: 'info',
        },
        shown[0],
        {
          message: '',
          details: [NO_CANDIDATE],
          buttons: coreButtons(['Cancel', 'Copy CLI Path']),
          primary: 'Copy CLI Path',
          kind: 'info',
        },
      ],
    );
  });

  it('F-1201 AC-57 (c3828-shell-timeout): a profile that outlasts core’s timeout leaves the window without ~/bin, so the command shows the no-candidate dialog, adds no notification of the extension’s in the window’s history and creates nothing', async () => {
    mkdirSync(BIN_FOLDER, {recursive: true});
    const plain = Date.now();
    writeFileSync(PROFILE, profileOf());
    spawnSync('bash', ['-ilc', 'true'], {
      env: {HOME, SHELL: '/bin/bash', PATH: process.env.PATH ?? ''},
    });
    const plainMilliseconds = Date.now() - plain;
    console.log(
      `c3828: the plain profile resolved in ${String(plainMilliseconds)} ms`,
    );
    writeFileSync(PROFILE, profileOf(8));
    await keepingSettings(async () => {
      await userSettings({[RESOLUTION_TIMEOUT]: 3});
      await restarted('a profile that outlasts the timeout of 3 s');
      void runCommand(name);
      const shown = await dialogShown(name, NO_CANDIDATE);
      await answerDialog(name, 'Cancel');
      const history = await extensionNoticesOf(name);
      deepStrictEqual(
        [
          plainMilliseconds < 1500,
          shown.buttons,
          shown.primary,
          history,
          readdirSync(BIN_FOLDER),
        ],
        [
          true,
          coreButtons(['Cancel', 'Copy CLI Path']),
          'Copy CLI Path',
          [],
          [],
        ],
      );
    });
  });

  // AC-58's When, the command run while core is still resolving, is covered by convergence (athena's ruling on #5211,
  // comment 7567492149): the window agent and every extension start only after core has resolved the shell
  // environment, so no command of the extension can run inside the profile's 8 s. Measured: `restarted` reads that the
  // profile had written its marker when the editor's first window answered; it did, in job 148709779161 (run
  // 48417412462, head d303a186c), where this row's `finished` is true.
  it('F-1201 AC-58 (c3828-shell-waiting): the When is covered by convergence, extensions starting after core’s resolution (measured); with core’s timeout above the profile’s run time, the editor’s first window answers only after the profile has finished, no notification of the extension is in its history before the command is run, and the command then offers to link in ~/bin', async () => {
    mkdirSync(BIN_FOLDER, {recursive: true});
    writeFileSync(PROFILE, profileOf(8));
    await keepingSettings(async () => {
      await userSettings({[RESOLUTION_TIMEOUT]: 30});
      const finished = await restarted('a profile that runs for 8 s');
      const before = [await dialogOf(name), await extensionNoticesOf(name)];
      void runCommand(name);
      const offer = await dialogShown(
        name,
        'The devcontainer CLI needs to be in your PATH',
      );
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        [finished, before, offer.details, await extensionNoticesOf(name)],
        [true, [undefined, []], [`Create a symlink in ${BIN_FOLDER}?`], []],
      );
    });
  });
});
