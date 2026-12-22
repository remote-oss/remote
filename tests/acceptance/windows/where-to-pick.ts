import {mkdirSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  expectedUserDataOutcome,
  removeContainersAt,
  userDataOutcomeOf,
} from './authoring-support.ts';
import {closeWindow, inWindow, variable, waitFor} from './harness.ts';
import {
  answerFolderDialog,
  detailedQuickPickRows,
  folderDialogFacts,
  folderDialogOpen,
  pressEscape,
  quickPickFacts,
  quickPickRows,
} from './renderer.ts';

/** The title of the where-to pick of a folder that has no dev container configuration. */
const WHERE_TO_TITLE = 'Add Dev Container Configuration Files';

/** What the where-to pick of F-0403 AC-4 reads: its title and placeholder, no Back button, and its two rows with their second lines and the focus. */
export const WHERE_TO_PICK = {
  facts: {
    title: WHERE_TO_TITLE,
    placeholder: 'Where would you like to create your container configuration?',
    titleButtons: [],
    multiSelect: false,
  },
  rows: [
    [
      'Add configuration to workspace',
      'This allows you to share the configuration with others via source control',
      true,
    ],
    [
      'Add configuration to user data folder',
      'This avoids having outgoing changes in your workspace folder',
      false,
    ],
  ],
};

/** The folder pick of Open Folder in Container, started in window `name` and not awaited: the dialog it opens answers it. */
export async function folderPickIn(name: string): Promise<void> {
  const running = inWindow(name, 'remote-containers.openFolder');
  running.catch(() => undefined);
  await waitFor('the folder dialog', () => folderDialogOpen(name), 60_000);
  await new Promise(resolve => setTimeout(resolve, 1000));
}

/** The value of the folder dialog of window `name` once two reads a second apart agree: the dialog first shows a parent of its start for a moment. */
async function settledStart(name: string): Promise<string> {
  async function read(): Promise<string> {
    let value = '';
    await waitFor(
      'the folder dialog to show its value',
      async () => {
        value =
          (await folderDialogFacts(name).catch(() => undefined))?.value ?? '';
        return value !== '';
      },
      15_000,
    );
    return value;
  }
  let value = await read();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    const next = await read();
    if (next === value) {
      return value;
    }
    value = next;
  }
  return value;
}

/** The labels of the indicator menu of window `name`. */
async function indicatorMenuOf(name: string): Promise<string[]> {
  void inWindow(name, 'workbench.action.remote.showMenu').catch(
    () => undefined,
  );
  await waitFor(
    'the indicator menu',
    async () => (await quickPickRows(name).catch(() => [])).length > 0,
    30_000,
  );
  const labels = (await quickPickRows(name)).map(entry => entry.label);
  await pressEscape(name);
  return labels;
}

/**
 * Runs Open Folder in Container in window `name` on a new folder with no configuration, and gives what the window
 * shows on the way: its indicator menu, where the folder dialog started, and the where-to pick that answering it gives.
 * The pick is dismissed; with `userData` it is answered with the user data folder instead and the picks finished, and
 * `outcome` is what that left on disk and in the engine, with `expected` what it should be.
 */
export async function whereToPickIn(
  name: string,
  folderName: string,
  userData = false,
): Promise<{
  menu: string[];
  start: string;
  facts: unknown;
  rows: Array<[string, string | undefined, boolean]>;
  outcome?: unknown;
  expected?: unknown;
}> {
  const target = path.join(variable('HARNESS_RUN_FOLDER'), folderName);
  mkdirSync(target, {recursive: true});
  const menu = await indicatorMenuOf(name);
  await folderPickIn(name);
  const start = await settledStart(name);
  await answerFolderDialog(name, target);
  await waitFor(
    'the where-to pick',
    async () => (await quickPickFacts(name))?.title === WHERE_TO_TITLE,
    60_000,
  );
  const facts = await quickPickFacts(name);
  const rows = (await detailedQuickPickRows(name)).map(
    entry =>
      [entry.label, entry.detail, entry.focused] as [
        string,
        string | undefined,
        boolean,
      ],
  );
  if (!userData) {
    await pressEscape(name);
    return {menu, start, facts, rows};
  }
  return {
    menu,
    start,
    facts,
    rows,
    outcome: await userDataOutcomeOf(name, target),
    expected: expectedUserDataOutcome(target),
  };
}

/** Closes the window `name`, which the user data outcome reloaded into the container of the folder `folderName` of the run under that folder's name, and removes the containers made for the folder. */
export async function closedAfterOutcome(
  name: string,
  folderName: string,
): Promise<void> {
  const target = path.join(variable('HARNESS_RUN_FOLDER'), folderName);
  await closeWindow(name).catch(() => undefined);
  await closeWindow(path.basename(target)).catch(() => undefined);
  await removeContainersAt(target);
}

/**
 * The folder dialog of Open Folder in Container starts at the local home directory, which the dialog writes with the
 * client's separator closing it: a backslash on Windows (#5417), a slash elsewhere.
 */
export const LOCAL_HOME_START = `${os.homedir()}${path.sep}`;
