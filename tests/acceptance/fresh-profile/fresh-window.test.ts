/**
 * @fileoverview A fresh window (card coverage-32): the keybinding's remote-internal command activates the extension in
 * a window where it is not active yet, and nothing of the run's state changes; the Remotes view and the host picker, in
 * a fresh window, write nothing of the extension, and a connect leaves the picker's order as it was.
 */

import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import {userInfo} from 'node:os';
import path from 'node:path';
import {
  appendScript,
  closeWindow,
  connectedEmpty,
  inWindow,
  nextEmptyWindow,
  recordLines,
  remoteSshActive,
  variable,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {stateEntries} from '../windows/explorer-commands.ts';

/** How long a wait for the fresh window lasts, in milliseconds. */
const WAIT_MILLISECONDS = 60_000;

/** The entries under `folder`, recursively as [relative path, size]; 'missing' when the folder is not there. */
function keptEntries(folder: string): 'missing' | Array<[string, number]> {
  if (!existsSync(folder)) {
    return 'missing';
  }
  const entries: Array<[string, number]> = [];
  function walk(subFolder: string, prefix: string): void {
    for (const entry of readdirSync(subFolder, {withFileTypes: true})) {
      const fullPath = path.join(subFolder, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, `${prefix}${entry.name}/`);
      } else {
        entries.push([`${prefix}${entry.name}`, statSync(fullPath).size]);
      }
    }
  }
  walk(folder, '');
  return entries;
}

/** The account's own ssh config by its name, size and mtime, never its contents; 'missing' when it is not there. */
function accountConfig():
  {name: string; size: number; mtimeMs: number} | 'missing' {
  const config = path.join(userInfo().homedir, '.ssh', 'config');
  return existsSync(config)
    ? {
        name: 'config',
        size: statSync(config).size,
        mtimeMs: statSync(config).mtimeMs,
      }
    : 'missing';
}

/** Waits for window `name` to activate its agent, for up to a minute. */
async function agentActivated(name: string): Promise<void> {
  const deadline = Date.now() + WAIT_MILLISECONDS;
  while (!windowEvents(name).some(each => each.event === 'activated')) {
    if (Date.now() > deadline) {
      throw new Error(`window ${name} did not activate its agent`);
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

/** The extension's identifier, under which its global state is kept. */
const EXTENSION_ID = 'remote-oss.remote-ssh';

/** How long after a window closes its state has reached the profile's database: the editor writes it as the window shuts down. */
const FLUSH_MILLISECONDS = 5_000;

/** The host the row connects: the second alias of the harness account, which the picker lists after `harness`, so that a picker that moved the host it connected to the top would change its order. */
const SECOND_HOST = 'harness-second';

/** The question of the host picker. */
const HOST_QUESTION = 'Select configured SSH host or enter user@host';

/** What the extension may not change in a fresh profile: the run's SSH configuration and `settings.json` bytes, the extension's global-storage folder, the account's own `~/.ssh/config` and the extension's entry of the global state, key and value. */
async function profileFacts() {
  return {
    sshConfig: readFileSync(variable('HARNESS_SSH_CONFIG')),
    settings: readFileSync(
      path.join(variable('HARNESS_USER_DATA'), 'User', 'settings.json'),
    ),
    storage: keptEntries(
      path.join(
        variable('HARNESS_USER_DATA'),
        'User',
        'globalStorage',
        EXTENSION_ID,
      ),
    ),
    account: accountConfig(),
    state: await stateEntries(EXTENSION_ID),
  };
}

/** Opens a window on a new folder of the run named `name` from the local window, and waits for its agent. */
async function openFreshWindow(name: string): Promise<string> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  await inWindow('local', 'acceptance.agent.openWindow', `file://${folder}`);
  await agentActivated(name);
  return folder;
}

/** The items of the host picker of window `name`, opened and dismissed, or opened and answered with the host `label`. */
async function pickedItems(
  name: string,
  label?: string,
): Promise<string[] | undefined> {
  appendScript([
    {
      surface: 'hostPick',
      match: HOST_QUESTION,
      answer: label === undefined ? 'dismiss' : {label},
      window: name,
    },
  ]);
  await inWindow(name, 'opensshremotes.openEmptyWindow');
  return recordLines('hostPick', name).at(-1)?.items;
}

describe('a remote-internal command in a fresh window (F-2202)', function () {
  this.timeout(180000);

  it("F-2202 AC-24: a keybinding's remote-internal.getConfiguredHostnames activates the extension in a fresh window and changes nothing", async () => {
    const facts = await profileFacts();

    const folder = await openFreshWindow('fr1');

    const before = await windowState('fr1');
    const activeBefore = await remoteSshActive('fr1');
    await inWindow('fr1', 'remote-internal.getConfiguredHostnames');
    await windowState('fr1');
    const activeAfter = await remoteSshActive('fr1');
    await inWindow('fr1', 'acceptance.agent.writeFile', 'usable.txt', 'usable');

    deepStrictEqual(
      [
        [before.remoteName, activeBefore],
        activeAfter,
        await profileFacts(),
        readFileSync(path.join(folder, 'usable.txt'), 'utf8'),
      ],
      [[null, false], true, facts, 'usable'],
    );

    await closeWindow('fr1');
  });

  it('F-2202 AC-23 (c2202-fresh-profile): in a fresh profile the view and the picker write no file, setting, storage folder or state entry of the extension, and a connect leaves the picker’s order unchanged', async () => {
    const before = await profileFacts();
    await openFreshWindow('fr2');
    await inWindow('fr2', 'workbench.view.remote');
    const firstItems = await pickedItems('fr2');
    await closeWindow('fr2');
    await new Promise(resolve => setTimeout(resolve, FLUSH_MILLISECONDS));
    const after = await profileFacts();
    await openFreshWindow('fr3');
    const name = await nextEmptyWindow(async () => {
      await pickedItems('fr3', SECOND_HOST);
    });
    await connectedEmpty(name, SECOND_HOST, 120_000);
    await closeWindow(name);
    const thirdItems = await pickedItems('fr3');
    await closeWindow('fr3');
    deepStrictEqual(
      {facts: after, order: thirdItems},
      {facts: {...before, storage: 'missing', state: []}, order: firstItems},
    );
  });
});
