/**
 * @fileoverview Dev Containers: Install devcontainer CLI in a Remote - SSH window (card #5186, F-1201 AC-16, AC-1): the
 * command is the editor's, so its dialogs are the local machine's and nothing is made on the SSH host.
 *
 * Linux: the host is a Linux container of the job's own engine, and the editor's PATH is the run's ssh-only folder, so no
 * folder of the user's is on it.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {
  logged,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {
  clipboardTextOf,
  closeWindow,
  inWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {runFromPalette} from '../windows/palette.ts';
import {answerDialog} from '../windows/renderer.ts';
import {
  dialogShown,
  type Shown,
} from '../containers-user-cli/install-support.ts';

const FOLDER = 'c5186-ssh';

/** The command's title in the palette. */
const TITLE = 'Dev Containers: Install devcontainer CLI';

/** The folder of the launchers in the extension's global storage on this machine, which Copy CLI Path puts on the clipboard. */
const LOCAL_CLI_BIN = path.join(
  variable('HARNESS_USER_DATA'),
  'User',
  'globalStorage',
  'remote-oss.remote-containers',
  'cli-bin',
);

/** What the host holds of the launcher's kind: the user folders the command offers, and any file named devcontainer in the account's home. */
const HOST_SCRIPT =
  'ls -A ~/bin ~/.local/bin 2>&1; find ~ -xdev -name "devcontainer*" 2>/dev/null';

describe('Install devcontainer CLI in a Remote - SSH window (card #5186, F-1201)', function () {
  this.timeout(600_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    await logged('install-remote: the run PATH back', putRunEnvironmentBack);
    await logged('install-remote: the ssh-only folder', writeSshOnlyFolder);
    host = await logged('install-remote: the engine host', sshEngineHost);
  });

  after(async () => {
    await closeWindow(FOLDER).catch(() => undefined);
    await host?.stop();
  });

  it('F-1201 AC-16 (c5186-ssh): the command is the same on an SSH host as in a dev container, in WSL and in a tunnel (WSL and tunnel by convergence: ui-kind, manifest row F-0101.BR-3); run from the palette in an SSH window it asks with the editor’s own dialogs, Copy CLI Path puts this machine’s cli-bin folder on the clipboard, and the host gains nothing', async () => {
    const engineHost = host;
    if (engineHost === undefined) {
      throw new Error('the engine host did not start');
    }
    await engineHost.open(FOLDER);
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(FOLDER, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      240_000,
    );
    const before = await engineHost.inHost('sh', '-c', HOST_SCRIPT);
    const shown: Shown[] = [];
    await runFromPalette(FOLDER, TITLE);
    shown.push(
      await dialogShown(
        FOLDER,
        'The devcontainer CLI needs to be included your PATH',
      ),
    );
    await answerDialog(FOLDER, 'Copy CLI Path');
    shown.push(
      await dialogShown(
        FOLDER,
        'The devcontainer CLI path has been copied to the clipboard',
      ),
    );
    const copied = await clipboardTextOf(FOLDER);
    await answerDialog(FOLDER, 'OK');
    deepStrictEqual(
      [
        (await windowState(FOLDER)).remoteName,
        [copied, existsSync(copied)],
        shown.map(each => [each.message, each.buttons.length]),
        await engineHost.inHost('sh', '-c', HOST_SCRIPT),
      ],
      [
        'ssh-remote',
        [LOCAL_CLI_BIN, true],
        [
          ['', 2],
          ['The devcontainer CLI path has been copied to the clipboard', 1],
        ],
        before,
      ],
    );
  });
});
