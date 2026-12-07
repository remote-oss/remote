/**
 * @fileoverview The rows of F-2301 that need the editor's own pick (audit #3861): the host pick of "Connect to Host..."
 * as the quick pick the window draws, read through the renderer and driven by the keys a user presses, and the picks
 * and the error that "Configure SSH Hosts..." and a configuration file that does not parse lead to. The launch
 * gives the editor a home of the run's own and no script, so the extension shows its real pickers.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  nextEmptyWindow,
  readUserSettings,
  restoreUserSettings,
  startInWindow,
  userSettings,
  variable,
  waitFor,
  windowNames,
  windowState,
  withoutActivity,
} from '../windows/harness.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {runFromPalette} from '../windows/palette.ts';
import {
  answerDialog,
  detailedQuickPickRows,
  groupedQuickPickRows,
  inputBoxOf,
  notifications,
  pressEnter,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  typeInQuickPick,
  waitForDialogReading,
  waitForQuickPick,
  chooseQuickPickRow,
} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {harnessBlock} from '../ssh-agents/support.ts';

/** The command of "Connect to Host...". */
const CONNECT = 'opensshremotes.openEmptyWindow';

/** The placeholder of the host pick, and the labels of its two fixed rows as the pick draws them. */
const HOST_QUESTION = 'Select configured SSH host or enter user@host';
const ADD_ROW = 'Add New SSH Host...';
const CONFIGURE_ROW = 'Configure SSH Hosts...';

/** The home the launch gives the editor, and the file the rows write the hosts to. */
const HOME = path.join(variable('HARNESS_RUN_FOLDER'), 'home-pickers');
const CONFIG = path.join(HOME, 'pick-config');

/** Writes the file of the rows: each of `aliases` as a host that reaches the harness host as `harness` does. */
function writeHosts(aliases: readonly string[], extra = ''): string {
  mkdirSync(HOME, {recursive: true});
  const lines = harnessBlock().lines;
  writeFileSync(
    CONFIG,
    `${aliases.map(alias => `Host ${alias}\n${lines.join('\n')}\n`).join('')}${extra}`,
  );
  return CONFIG;
}

/** Opens the host pick of window `local` and waits for it to list its rows. */
async function openPick(): Promise<void> {
  await startInWindow('local', CONNECT);
  await waitForQuickPick('local');
}

/** What the window shows of itself and the windows there are, to compare before and after. */
async function standing() {
  return {
    state: withoutActivity(await windowState('local')),
    windows: windowNames(),
    notices: await notifications('local'),
  };
}

describe('the host pick of Connect to Host... as the editor draws it (audit #3861, F-2301)', function () {
  this.timeout(600_000);
  let saved: string | undefined;

  before(() => {
    saved = readUserSettings();
  });

  after(() => {
    restoreUserSettings(saved);
  });

  beforeEach(async () => {
    await closeAllButLocal();
    await pressEscape('local').catch(() => undefined);
  });

  it('F-2301 AC-4 (c3861-shape): the pick is a single-select with no title, no separator and no button, the placeholder of the spec, the aliases as labels in file order, Add New SSH Host... with a plus icon, then Configure SSH Hosts..., and the first row focused', async () => {
    await userSettings({
      'remote.SSH.configFile': writeHosts(['alpha', 'beta']),
      ...PLATFORMS,
    });
    await openPick();
    const facts = await quickPickFacts('local');
    const inputBox = await inputBoxOf('local');
    const grouped = await groupedQuickPickRows('local');
    const rows = await detailedQuickPickRows('local');
    await pressEscape('local');
    deepStrictEqual(
      [
        [facts?.titleButtons, facts?.multiSelect, facts?.placeholder],
        [inputBox?.title, inputBox?.placeholder],
        grouped.map(each => each.separator),
        rows.map(each => [
          each.label.trim(),
          each.description,
          each.detail,
          each.buttons,
          each.icons.includes('codicon-plus'),
          each.focused,
        ]),
      ],
      [
        [[], false, HOST_QUESTION],
        ['', HOST_QUESTION],
        ['', '', '', ''],
        [
          ['alpha', '', '', [], false, true],
          ['beta', '', '', [], false, false],
          [ADD_ROW, '', '', [], true, false],
          [CONFIGURE_ROW, '', '', [], false, false],
        ],
      ],
    );
  });

  it('F-2301 AC-6 (c3861-enter): Enter on the focused first row of an empty input closes the pick and opens a new window with no folder on ssh-remote+<alias>, and the window that ran the command stays as it was', async () => {
    await userSettings({
      'remote.SSH.configFile': writeHosts(['alpha', 'beta']),
      ...PLATFORMS,
    });
    const before = await standing();
    await openPick();
    const next = await nextEmptyWindow(() => pressEnter('local'));
    await waitFor(
      'the pick to close',
      async () => (await quickPickOf('local')) === undefined,
      10_000,
    );
    deepStrictEqual(
      [
        (await windowState(next)).remoteAuthority,
        (await windowState(next)).folders,
        {...(await standing()), windows: before.windows},
      ],
      ['ssh-remote+alpha', [], before],
    );
  });

  it('F-2301 AC-19 (c3861-escape): Escape closes the pick, opens no window and shows no message', async () => {
    await userSettings({
      'remote.SSH.configFile': writeHosts(['alpha', 'beta']),
      ...PLATFORMS,
    });
    const before = await standing();
    await openPick();
    await pressEscape('local');
    await waitFor(
      'the pick to close',
      async () => (await quickPickOf('local')) === undefined,
      10_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(await standing(), before);
  });

  it('F-2301 AC-30 (c3861-alias-typed): the text of a configured alias lists the alias row first and focused, then the typed row, and Enter opens the window of the alias', async () => {
    await userSettings({
      'remote.SSH.configFile': writeHosts(['alpha', 'beta']),
      ...PLATFORMS,
    });
    await openPick();
    await typeInQuickPick('local', 'alpha');
    await waitFor(
      'the rows of the typed text',
      async () =>
        (await detailedQuickPickRows('local')).some(each =>
          each.label.includes('➤'),
        ),
      10_000,
    );
    const rows = (await detailedQuickPickRows('local')).map(each => [
      each.label.trim(),
      each.focused,
    ]);
    const next = await nextEmptyWindow(() => pressEnter('local'));
    deepStrictEqual(
      [rows, (await windowState(next)).remoteAuthority],
      [
        [
          ['alpha', true],
          ['➤ alpha', false],
          [ADD_ROW, false],
          [CONFIGURE_ROW, false],
        ],
        'ssh-remote+alpha',
      ],
    );
  });

  it('F-2301 AC-18 (c3861-configure-empty): with no configuration file set, Configure SSH Hosts... opens the pick of the file to update, and Escape there closes it without bringing the host pick back', async () => {
    await userSettings({'remote.SSH.configFile': '', ...PLATFORMS});
    const before = await standing();
    await openPick();
    await chooseQuickPickRow('local', CONFIGURE_ROW);
    await waitFor(
      'the pick of the file',
      async () =>
        (await quickPickOf('local'))?.placeholder ===
        'Select SSH configuration file to update',
      30_000,
    );
    await pressEscape('local');
    await waitFor(
      'the pick to close',
      async () => (await quickPickOf('local')) === undefined,
      10_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [await quickPickOf('local'), await standing()],
      [undefined, before],
    );
  });

  it('F-2301 AC-35 (c3861-configure-set): with a configuration file set, Configure SSH Hosts... opens the pick of that file with Settings and Help, and Escape there closes it without bringing the host pick back or opening a window', async () => {
    const file = writeHosts(['alpha']);
    await userSettings({'remote.SSH.configFile': file, ...PLATFORMS});
    const before = await standing();
    await openPick();
    await chooseQuickPickRow('local', CONFIGURE_ROW);
    await waitFor(
      'the pick of the custom file',
      async () =>
        (await quickPickOf('local'))?.placeholder ===
        'Edit custom SSH configuration file',
      30_000,
    );
    const rows = (await detailedQuickPickRows('local')).map(each => [
      each.label.trim(),
      each.description,
    ]);
    await pressEscape('local');
    await waitFor(
      'the pick to close',
      async () => (await quickPickOf('local')) === undefined,
      10_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [rows, await quickPickOf('local'), await standing()],
      [
        [
          [file, ''],
          ['Settings', 'specify a custom configuration file'],
          ['Help', 'about SSH configuration files'],
        ],
        undefined,
        before,
      ],
    );
  });

  it('F-2301 AC-24 (c3861-unparsable): a configuration file with an unterminated quote in a Host line shows no pick, and the palette’s command gives core’s modal error with the parser’s detail and OK', async () => {
    const file = writeHosts(
      ['alpha'],
      'Host "broken\n  HostName broken.invalid\n',
    );
    await userSettings({'remote.SSH.configFile': file, ...PLATFORMS});
    await runFromPalette('local', 'Remote-SSH: Connect to Host...');
    const dialog = await waitForDialogReading('local', 30_000);
    const pick = await quickPickOf('local');
    await answerDialog('local', 'OK');
    deepStrictEqual(
      [dialog.message, dialog.details, dialog.buttons, pick],
      [
        "Command 'Remote-SSH: Connect to Host...' resulted in an error",
        `${file}: unterminated quote after Host`,
        ['OK'],
        undefined,
      ],
    );
  });
});
