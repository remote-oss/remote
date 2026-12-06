/**
 * @fileoverview When the Remotes view's SSH group re-reads the configuration (card #3870, F-2202): at once for a change
 * of `remote.SSH.configFile` or a save in the editor the gear opened, only on Refresh for any other write, and a list
 * with no entry shows an empty group and a picker with its two fixed rows.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closePick,
  pickShown,
  sshFile,
  sshFolder,
  viewWindow,
} from '../windows/explorer-home.ts';
import {hostLabels, listing, VIEW} from '../windows/explorer-rows.ts';
import {
  closeWindow,
  readUserSettings,
  restoreUserSettings,
  startInWindow,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {
  answerInputBox,
  chooseQuickPickRow,
  editorTabs,
  notifications,
  quickPickRows,
  rowAction,
  titleAction,
  viewRows,
} from '../windows/renderer.ts';

const GROUP = 'SSH';
const GEAR = 'Open SSH Config File';
const ADD_ROW = 'Add New SSH Host...';
const CONFIGURE_ROW = 'Configure SSH Hosts...';
const CONNECT = 'opensshremotes.openEmptyWindow';

/** How long a change of the setting or a save in the gear's editor has to show in the group, in milliseconds. */
const LIVE_MILLISECONDS = 3_000;

/** How long a write the group does not follow leaves the rows as they were, in milliseconds. */
const UNCHANGED_MILLISECONDS = 10_000;

/** Waits up to `milliseconds` for the group of `window` to list exactly `hosts`; whether it did. */
async function listsWithin(
  window: string,
  hosts: readonly string[],
  milliseconds: number,
): Promise<boolean> {
  return waitFor(
    `window ${window} to list ${hosts.join(', ')}`,
    async () =>
      JSON.stringify(await hostLabels(window)) === JSON.stringify(hosts),
    milliseconds,
  ).then(
    () => true,
    () => false,
  );
}

/** Opens `file` in window `window` through Quick Open, asked again while its tab is not there, and waits for the tab. */
async function openByQuickOpen(window: string, file: string): Promise<void> {
  const label = path.basename(file);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await startInWindow(window, 'workbench.action.quickOpen');
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await answerInputBox(window, file);
    const opened = await waitFor(
      `window ${window} to open ${file}`,
      async () =>
        (await editorTabs(window)).some(entry => entry.label === label),
      15_000,
    ).then(
      () => true,
      () => false,
    );
    if (opened) {
      return;
    }
  }
  throw new Error(`window ${window} did not open ${file} through Quick Open`);
}

/** The rows of the Connect to Host picker of `window` and the focused one, the picker then closed. */
async function connectPicker(
  window: string,
): Promise<{rows: string[]; focused: string | undefined}> {
  await startInWindow(window, CONNECT);
  const shown = await pickShown(window);
  const focused = (await quickPickRows(window)).find(
    each => each.focused,
  )?.label;
  await closePick(window);
  return {rows: shown.rows, focused};
}

describe('when the SSH group re-reads the configuration (card #3870, F-2202)', function () {
  this.timeout(300_000);
  let savedSettings: string | undefined;

  beforeEach(async () => {
    savedSettings = readUserSettings();
    rmSync(sshFolder(), {recursive: true, force: true});
    await userSettings({'remote.SSH.configFile': ''});
  });

  afterEach(() => {
    restoreUserSettings(savedSettings);
    rmSync(sshFolder(), {recursive: true, force: true});
  });

  it('F-2202 AC-21 (live): the setting set, changed and removed by a write to settings.json, and a save in the editor the gear opened, each show the new list within 3 s with no Refresh', async () => {
    const first = sshFile('first-cfg', ['Host first-one']);
    const second = sshFile('second-cfg', ['Host second-one']);
    const window = await viewWindow('live-setting');
    try {
      await userSettings({'remote.SSH.configFile': first});
      const applied = await listsWithin(
        window,
        ['first-one'],
        LIVE_MILLISECONDS,
      );
      await userSettings({'remote.SSH.configFile': second});
      const changed = await listsWithin(
        window,
        ['second-one'],
        LIVE_MILLISECONDS,
      );
      await userSettings({'remote.SSH.configFile': ''});
      const removed = await waitFor(
        `window ${window} to drop second-one`,
        async () => !(await hostLabels(window)).includes('second-one'),
        LIVE_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      );
      await userSettings({'remote.SSH.configFile': second});
      await listing(window, ['second-one']);
      await rowAction(window, VIEW, GROUP, GEAR);
      await pickShown(window);
      await chooseQuickPickRow(window, second);
      await waitFor(
        `window ${window} to open ${second}`,
        async () =>
          (await editorTabs(window)).some(
            entry => entry.label === 'second-cfg',
          ),
        30_000,
      );
      await startInWindow(window, 'type', {text: 'Host typed-one\n'});
      await startInWindow(window, 'workbench.action.files.save');
      const saved = await listsWithin(
        window,
        ['typed-one', 'second-one'],
        LIVE_MILLISECONDS,
      );
      deepStrictEqual(
        [applied, changed, removed, saved, await notifications(window)],
        [true, true, true, true, []],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-2202 AC-32 (kept): a file named by the setting and changed by an external write, or saved from a tab Quick Open made, leaves the rows as they were for 10 s, the picker opened afterwards shows the new list, and Refresh shows it in the group', async () => {
    const file = sshFile('named-cfg', ['Host kept-one']);
    await userSettings({'remote.SSH.configFile': file});
    const window = await viewWindow('live-kept');
    try {
      await listing(window, ['kept-one']);
      writeFileSync(file, 'Host kept-one\nHost external-one\n');
      await new Promise(resolve => setTimeout(resolve, UNCHANGED_MILLISECONDS));
      const afterWrite = await hostLabels(window);
      await openByQuickOpen(window, file);
      await startInWindow(window, 'type', {text: 'Host quick-one\n'});
      await startInWindow(window, 'workbench.action.files.save');
      await waitFor(
        `${file} to hold the typed host`,
        () => readFileSync(file, 'utf8').includes('Host quick-one'),
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, UNCHANGED_MILLISECONDS));
      const afterSave = await hostLabels(window);
      const picked = await connectPicker(window);
      await titleAction(window, VIEW, 'Refresh');
      const refreshed = await listsWithin(
        window,
        ['quick-one', 'kept-one', 'external-one'],
        10_000,
      );
      deepStrictEqual(
        [afterWrite, afterSave, picked.rows.slice(0, 3), refreshed],
        [
          ['kept-one'],
          ['kept-one'],
          ['quick-one', 'kept-one', 'external-one'],
          true,
        ],
      );
    } finally {
      await closeWindow(window);
    }
  });

  it('F-2202 AC-33 (no-entry): files that yield only `Host *` and `Host *.corp !x` give a picker of Add New SSH Host... (focused) and Configure SSH Hosts... alone, and an expanded SSH group with no rows and no message', async () => {
    const file = sshFile('wild-cfg', ['Host *', 'Host *.corp !x']);
    await userSettings({'remote.SSH.configFile': file});
    const window = await viewWindow('live-empty');
    try {
      await waitFor(
        `window ${window} to draw the SSH group`,
        async () =>
          (await viewRows(window, VIEW))?.some(
            entry => entry.label === GROUP,
          ) === true,
        30_000,
      );
      const picked = await connectPicker(window);
      const rows = (await viewRows(window, VIEW)) ?? [];
      deepStrictEqual(
        [
          picked.rows.map(entry => entry.split(' | ')[0]?.trim()),
          picked.focused?.trim(),
          rows.filter(entry => entry.level === 2),
          rows.find(entry => entry.label === GROUP)?.expanded,
          await notifications(window),
        ],
        [[ADD_ROW, CONFIGURE_ROW], ADD_ROW, [], true, []],
      );
    } finally {
      await closeWindow(window);
    }
  });
});
