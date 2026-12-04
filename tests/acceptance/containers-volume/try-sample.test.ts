/**
 * @fileoverview Try a Dev Container Sample (card containers-158, part B's first rows): the palette command, the picker
 * of the eight samples, and the question a window in Restricted Mode is asked before anything is cloned. Rows are
 * prefixed `c158-`. The rows that clone wait for the sample repositories, which a local git server serves.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {
  isTrusted,
  windowNames,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  detailedQuickPickRows,
  dialogOf,
  inputBoxOf,
  notifications,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.trySample';
const TITLE = 'Dev Containers: Try a Dev Container Sample...';
const PLACEHOLDER = 'Select a sample repository to clone in a container volume';
const QUESTION = 'Do you want to continue with trying a sample Dev Container?';

/** The samples, in the order of the picker, with the address each shows beneath it. */
const SAMPLES: Array<[string, string]> = [
  ['C++', 'https://github.com/remote-oss/vscode-remote-try-cpp'],
  ['Go', 'https://github.com/remote-oss/vscode-remote-try-go'],
  ['Java', 'https://github.com/remote-oss/vscode-remote-try-java'],
  ['.NET', 'https://github.com/remote-oss/vscode-remote-try-dotnet'],
  ['Node', 'https://github.com/remote-oss/vscode-remote-try-node'],
  ['PHP', 'https://github.com/remote-oss/vscode-remote-try-php'],
  ['Python', 'https://github.com/remote-oss/vscode-remote-try-python'],
  ['Rust', 'https://github.com/remote-oss/vscode-remote-try-rust'],
];

/** The names of the Docker volumes that exist. */
async function volumeNames(): Promise<string[]> {
  const output = await docker('volume', 'ls', '-q');
  return output === '' ? [] : output.split('\n').sort();
}

/** The ids of the containers that exist, stopped or not. */
async function containerIds(): Promise<string[]> {
  const output = await docker('ps', '-a', '-q', '--no-trunc');
  return output === '' ? [] : output.split('\n').sort();
}

/** The windows there are besides the local one. */
function otherWindows(): string[] {
  return windowNames().filter(name => name !== 'local');
}

/** A folder window of the run, which opens in Restricted Mode in this launch. */
async function restrictedWindow(label: string): Promise<string> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return openFolderWindow(folder);
}

describe('Try a Dev Container Sample (card containers-158)', function () {
  this.timeout(600_000);

  it('F-0808 AC-1, AC-10 (c158-picker): the palette lists the command, the picker has the placeholder and no title, the eight samples in order each with its address beneath its label and nothing at the right or before it, the first focused, and Escape closes it with no volume, container or window made', async () => {
    const volumes = await volumeNames();
    const containers = await containerIds();
    const windows = otherWindows();
    const listed = await paletteItems('local', TITLE);
    await pressEscape('local');
    await startInWindow('local', COMMAND);
    await waitForQuickPick('local', 60_000);
    const facts = await quickPickFacts('local');
    const inputBox = await inputBoxOf('local');
    const rows = await detailedQuickPickRows('local');
    await pressEscape('local');
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [
        listed.filter(label => label === TITLE),
        [facts?.placeholder, inputBox?.title],
        rows.map(entry => [entry.label.trim(), entry.detail]),
        rows.map(entry => [entry.description, entry.icons]),
        rows.map(entry => entry.focused),
        await volumeNames(),
        await containerIds(),
        otherWindows(),
        await dialogOf('local'),
      ],
      [
        [TITLE],
        [PLACEHOLDER, ''],
        SAMPLES,
        SAMPLES.map(() => ['', []]),
        SAMPLES.map((unused, index) => index === 0),
        volumes,
        containers,
        windows,
        undefined,
      ],
    );
  });

  it('F-0808 AC-21 (c158-restricted-part): in a window in Restricted Mode the pick is followed by a modal warning with Continue and Cancel and no detail, Cancel leaves the window, volumes and containers as they were, and the next pick asks again', async () => {
    const name = await restrictedWindow('c158-restricted');
    const volumes = await volumeNames();
    const containers = await containerIds();
    const windows = otherWindows();
    const asked: Array<{
      message: string;
      details: string;
      buttons: string[];
    }> = [];
    try {
      const restricted = await isTrusted(name);
      for (let round = 0; round < 2; round += 1) {
        await startInWindow(name, COMMAND);
        await waitForQuickPick(name, 60_000);
        await chooseQuickPickRow(name, 'Go');
        const dialog = await waitForDialog(name, 60_000);
        asked.push({
          message: dialog.message,
          details: dialog.details,
          buttons: [...dialog.buttons].sort(),
        });
        await answerDialog(name, 'Cancel');
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
      deepStrictEqual(
        [
          restricted,
          asked,
          await dialogOf(name),
          await quickPickOf(name),
          await notifications(name),
          (await windowState(name)).folders.length,
          await volumeNames(),
          await containerIds(),
          otherWindows(),
        ],
        [
          false,
          [
            {message: '', details: QUESTION, buttons: ['Cancel', 'Continue']},
            {message: '', details: QUESTION, buttons: ['Cancel', 'Continue']},
          ],
          undefined,
          undefined,
          [],
          1,
          volumes,
          containers,
          windows,
        ],
      );
    } finally {
      await pressEscape(name).catch(() => undefined);
    }
  });
});
