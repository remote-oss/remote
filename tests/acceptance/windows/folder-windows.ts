/**
 * @fileoverview What the Dev Containers rows share: a local window opened on a folder or a workspace file, a user setting
 * changed and read back, and the containers of a folder removed.
 */

import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {engineEnvironment} from '../../../tools/acceptance-engine.ts';
import {drive} from './display.ts';
import {isUriAddress} from './platform-forms.ts';
import {
  acceptQuickPick,
  chooseQuickPickItem,
  editorTabs,
  quickPickOf,
  rememberPage,
  typeInQuickPick,
  waitForQuickPick,
} from './renderer.ts';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  isOpen,
  listedPagesNow,
  readUserSettings,
  rememberNewPage,
  reopenInContainer,
  settingIn,
  silentWindowState,
  startInWindow,
  userScopeHolds,
  variable,
  waitFor,
  windowEvents,
  windowNames,
  windowState,
  writeSetting,
} from './harness.ts';
import {
  OVERALL_MS,
  settingRound,
  type SettingPollPorts,
  type SettingPollResult,
} from './user-settings.ts';

const execFileAsync = promisify(execFile);

/** How many times window `name` has activated its agent. */
export function activations(name: string): number {
  return windowEvents(name).filter(each => each.event === 'activated').length;
}

/**
 * Closes every live window but `local`: a failed row may have left its window behind, and a fresh window's agent does
 * not activate beside one it holds, so a row's suite starts each row on none of them. Only live windows are closed, and
 * a close that does not finish fails the row, because a close left in the name's channel would close the next window.
 */
export async function closeStrayWindows(): Promise<void> {
  for (const name of windowNames()) {
    if (name !== 'local' && isOpen(name)) {
      await closeWindow(name);
    }
  }
}

/** How many names a window on one folder can take: the folder's name, then with -2, -3, … up to this many. */
const NAMES_PER_FOLDER = 8;

/**
 * Opens a local window on `target` from the local window, and waits for its agent. The agent names the window `name`
 * when no live window holds it, and `name-2`, `name-3`, … otherwise; the call gives the name whose agent activated.
 */
async function openLocalWindow(target: string, name: string): Promise<string> {
  const candidates = [
    name,
    ...[...Array(NAMES_PER_FOLDER - 1).keys()].map(
      position => `${name}-${String(position + 2)}`,
    ),
  ];
  const before = candidates.map(candidate => activations(candidate));
  const pagesBefore = await listedPagesNow();
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    target === 'memfs:/' ? target : pathToFileURL(target).href,
  );
  const taken = {name};
  try {
    await waitFor(
      `a window named ${name} to activate its agent`,
      () => {
        const grown = candidates.find(
          (candidate, position) =>
            activations(candidate) > (before[position] ?? 0),
        );
        if (grown !== undefined) {
          taken.name = grown;
        }
        return grown !== undefined;
      },
      60_000,
    );
  } catch (caught) {
    const screen = await displayTitles().catch(
      (failure: unknown) => `no list: ${String(failure)}`,
    );
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; opening ${target}; the candidates' activations before: ${JSON.stringify(before)}; the windows now: ${windowTable(candidates)}; the display's windows: ${screen}`,
      {cause: caught},
    );
  }
  await rememberNewPage(taken.name, pagesBefore);
  return taken.name;
}

/** The titles of the windows the display shows, as `xdotool` lists them. */
async function displayTitles(): Promise<string> {
  const targets = (await drive('search', '--name', '.')).split('\n');
  const titles: string[] = [];
  for (const target of targets) {
    titles.push(await drive('getwindowname', target).catch(() => '?'));
  }
  return titles.filter(title => title !== '').join(' / ');
}

/** Every window the agents have reported: whether it is open, how often it activated and deactivated, and its last two events. */
function windowTable(candidates: readonly string[]): string {
  return windowNames()
    .filter(each => candidates.includes(each) || isOpen(each))
    .map(each => {
      const events = windowEvents(each);
      const last = events
        .slice(-2)
        .map(event => JSON.stringify({...event, logFolder: undefined}))
        .join(' ');
      return `${each} open=${String(isOpen(each))} activated=${String(events.filter(event => event.event === 'activated').length)} deactivated=${String(events.filter(event => event.event === 'deactivated').length)} last=${last}`;
    })
    .join(' | ');
}

/** Opens a local window on `folder` and waits for its agent; the window is named after the folder, with a number when another live window has that name. */
export function openFolderWindow(folder: string): Promise<string> {
  return openLocalWindow(folder, path.basename(folder));
}

/** Runs Reopen in Container in window `name`, picks the configuration the picker lists as `configuration`, and resolves once the window is connected to its container. */
export async function reopenedThroughPick(
  name: string,
  configuration: string,
): Promise<void> {
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  await waitForQuickPick(name, 60_000);
  await chooseQuickPickItem(name, configuration);
  await running.catch(() => undefined);
  await connectedToContainer(name, 300_000);
}

/**
 * Opens a local window on the `.code-workspace` file `workspaceFile` and waits for its agent. The window is named
 * after the workspace's first folder, as the agent names every window with folders, so the file must list one.
 */
export function openWorkspaceWindow(workspaceFile: string): Promise<string> {
  const listed = (
    JSON.parse(readFileSync(workspaceFile, 'utf8')) as {
      folders?: Array<{path?: string}>;
    }
  ).folders?.[0]?.path;
  if (listed === undefined) {
    throw new Error(`${workspaceFile} lists no folder to name its window by`);
  }
  return openLocalWindow(
    workspaceFile,
    path.basename(path.resolve(path.dirname(workspaceFile), listed)),
  );
}

/** The name of a window whose first folder is the in-memory `memfs:/` of the window agent. */
const MEMORY_WINDOW = 'memfs';

/**
 * Opens a local window on the in-memory folder `memfs:/` and waits for its agent: the window of the folder itself, or,
 * with `workspaceFile`, the window of that saved `.code-workspace` file, which lists the folder. The agent of the
 * window serves the folder, empty until `writeMemoryFile` puts a file in it.
 */
export function openMemoryWindow(workspaceFile?: string): Promise<string> {
  return openLocalWindow(workspaceFile ?? 'memfs:/', MEMORY_WINDOW);
}

/** Writes `text` to `file` (an absolute path in the folder) of the in-memory folder served by window `name`. */
export function writeMemoryFile(
  name: string,
  file: string,
  text: string,
): Promise<void> {
  return inWindow(name, 'acceptance.agent.memoryWrite', file, text);
}

/**
 * What a poll of a window in the wait for a setting reports: its outcome, and its form when it is still waited on,
 * skipped, or cut by the deadline.
 */
interface settingPoll {
  name: string;
  outcome: SettingPollResult['outcome'];
  answered: boolean;
  form: string;
}

/** `promise` or `null` once `milliseconds` are up, whichever is first: a read bounded by the wait's remaining time. */
function within(
  milliseconds: number,
  promise: Promise<unknown>,
): Promise<unknown> {
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      resolve(null);
    }, milliseconds);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The form a poll of the setting `settingId` in window `name` gives the wait, by its outcome. */
function pollForm(
  name: string,
  settingId: string,
  outcome: settingPoll['outcome'],
  report: [unknown, boolean] | null,
): string {
  if (outcome === 'skip') {
    return `acceptance: setUserSetting: ${name} did not answer its read of ${settingId} within 10 s; not waited for`;
  }
  if (outcome === 'deadline') {
    return `${name}'s read of ${settingId} was cut short by the 30 s deadline`;
  }
  if (outcome === 'wait') {
    return report === null
      ? `${name} has not answered its read of ${settingId}`
      : `${name} still reads ${JSON.stringify(report[0])} for ${settingId}`;
  }
  if (report === null) {
    return '';
  }
  return `${name} reads ${JSON.stringify(report[0])}, in the user scope: ${String(report[1])}`;
}

/**
 * The `pollSetting` ports of window `name` reading the setting `settingId`: its open state, and its read, the pair of
 * `settingIn` and `userScopeHolds`, bounded by the wait's remaining time.
 */
function settingPorts(name: string, settingId: string): SettingPollPorts {
  return {
    isOpen: () => isOpen(name),
    read: milliseconds =>
      within(
        milliseconds,
        Promise.all([
          settingIn(name, settingId).catch(() => 'unreadable'),
          userScopeHolds(name, settingId).catch(() => false),
        ]),
      ) as Promise<[unknown, boolean] | null>,
  };
}

/**
 * Sets a user setting from the local window, or removes it for `undefined`, and waits until every open window reads
 * the result, so that a command in any open window cannot run on the old value (the c74 race of card #3546): a window
 * that reads the old value still holds the wait; an open window that does not answer within its own 10 s bound is
 * skipped for the rest of the wait and named in a log line; a window that closed is dropped; and the 30 s overall
 * bound stays, a read it cuts being reported as cut rather than as unanswered.
 */
export async function setUserSetting(
  settingId: string,
  value: unknown,
): Promise<void> {
  await writeSetting(settingId, value);
  const names = windowNames().filter(isOpen);
  const waitStart = Date.now();
  const skipped = new Set<string>();
  const answered = new Set<string>();
  let last: settingPoll[] = names.map(name => ({
    name,
    outcome: 'wait',
    answered: false,
    form: pollForm(name, settingId, 'wait', null),
  }));
  try {
    await waitFor(
      `every open window to read ${settingId} ${
        value === undefined ? 'removed' : `as ${JSON.stringify(value)}`
      }`,
      async () => {
        const round = await settingRound(
          names,
          name => settingPorts(name, settingId),
          value,
          Date.now() - waitStart,
          answered,
          skipped,
        );
        last = round.polls.map(poll => ({
          name: poll.name,
          outcome: poll.outcome,
          answered: poll.answered,
          form:
            poll.outcome === 'drop'
              ? ''
              : pollForm(poll.name, settingId, poll.outcome, poll.report),
        }));
        for (const poll of round.newlySkipped) {
          process.stderr.write(
            `${pollForm(poll.name, settingId, poll.outcome, poll.report)}\n`,
          );
          // A window whose agent finished and then accepted nothing shows its state at the timeout (#3734), so a
          // window that closed, crashed or reloaded is told apart from an agent that stopped polling.
          if (windowEvents(poll.name).at(-1)?.event === 'done') {
            process.stderr.write(
              `acceptance: ${await silentWindowState(poll.name)}\n`,
            );
          }
        }
        return round.done;
      },
      OVERALL_MS,
    );
  } catch (caught) {
    // The last poll's results name each window still waited on or cut by the deadline, and the file's holding tells a
    // late read from a write that did not land.
    const forms = last
      .filter(poll => poll.outcome === 'wait' || poll.outcome === 'deadline')
      .map(poll => poll.form);
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${[
        ...forms,
        `the user settings file holds ${JSON.stringify(readUserSettings())}`,
      ].join('; ')}`,
      {cause: caught},
    );
  }
}

/** Connects a window on a new folder named `label` with `configuration`, and gives the window, its container and the folder; a window that fails to connect is closed. */
export async function connectedWindow(
  label: string,
  configuration: Readonly<Record<string, unknown>> = {},
): Promise<{name: string; containerId: string; folder: string}> {
  const folder = devContainerFolder(label, {name: label, ...configuration});
  const name = await openFolderWindow(folder);
  try {
    await reopenInContainer(name);
  } catch (failure) {
    // A window that did not connect is closed here, since the row has no name to close it by.
    await closeWindow(name).catch(() => undefined);
    throw failure;
  }
  const [containerId = ''] = await devContainersOf(folder);
  return {name, containerId, folder};
}

/** Opens `file` of window `name`'s folder by quick open, and waits for it to be in an editor. */
export async function openedByQuickOpen(
  name: string,
  file: string,
): Promise<void> {
  await startInWindow(name, 'workbench.action.quickOpen');
  await typeInQuickPick(name, file);
  await waitFor(
    'the file in the quick open list',
    async () =>
      (await quickPickOf(name))?.items.some(item => item.includes(file)) ===
      true,
    30_000,
  );
  await acceptQuickPick(name);
  await waitFor(
    'the file in an editor',
    async () =>
      (await editorTabs(name)).some(editor =>
        editor.label.startsWith(path.parse(file).name),
      ),
    30_000,
  );
}

/** Removes every container of the run made for `folder`, on the run's engine (#4476). */
export async function removeContainers(folder: string): Promise<void> {
  const containerIds = await devContainersOf(folder);
  if (containerIds.length > 0) {
    await execFileAsync('docker', ['rm', '-f', ...containerIds], {
      env: engineEnvironment(process.env),
    });
  }
}

/** Runs `docker` with the arguments and gives what it printed. */
export type DockerRunner = (
  dockerArguments: readonly string[],
) => Promise<{stdout: string}>;

/** Runs the real `docker`. */
function realDocker(
  dockerArguments: readonly string[],
): Promise<{stdout: string}> {
  return execFileAsync('docker', dockerArguments);
}

/**
 * Removes every container carrying the run's label, and no other: a developer's own containers on the same daemon are
 * left, so the rows that read the daemon's containers fail there instead of removing them.
 */
export async function removeRunContainers(
  runId = variable('HARNESS_RUN_ID'),
  docker: DockerRunner = realDocker,
): Promise<void> {
  const {stdout} = await docker([
    'ps',
    '--all',
    '--quiet',
    '--filter',
    `label=remote-oss.acceptance.run=${runId}`,
  ]);
  const containerIds = stdout.split('\n').filter(line => line !== '');
  if (containerIds.length > 0) {
    await docker(['rm', '-f', ...containerIds]);
  }
}

/**
 * Closes the windows the earlier rows left open, then removes the containers of the run. The rows of a view read the
 * rows the view draws, and a list that outgrows the view's panel draws only the first of them, so each starts with no
 * container left by an earlier row. The windows go first: one left open would try to reconnect to a container removed
 * under it.
 */
export async function clearEarlierRows(): Promise<void> {
  for (const name of windowNames()) {
    if (name !== 'local' && isOpen(name)) {
      // Best effort: a window that does not close belongs to a row that has failed already, and must not fail this one.
      await closeWindow(name).catch(() => undefined);
    }
  }
  await removeRunContainers();
}

/**
 * Opens an untitled workspace: a window of the local folder `first` (a memory-folder window when none), then each of
 * `others`, a local folder by path or a virtual one by address. `track` is given the window as soon as it opens, so the
 * caller closes it even when a later step fails. Gives the window once it holds an `untitled:` workspace.
 */
export async function openUntitledWorkspace(
  first: string | undefined,
  others: readonly string[],
  track: (window: string) => void,
): Promise<string> {
  const window =
    first === undefined
      ? await openMemoryWindow()
      : await openFolderWindow(first);
  track(window);
  // Making the workspace untitled restarts the window's extension host, so its agent is gone for a while and the page
  // can only be found by the id remembered now.
  await rememberPage(window);
  let count = 1;
  for (const other of others) {
    if (isUriAddress(other)) {
      await inWindow(
        window,
        'acceptance.agent.updateWorkspaceFolders',
        count,
        0,
        [other],
      );
    } else {
      await inWindow(window, 'acceptance.agent.addFolder', other);
    }
    count += 1;
    await waitFor(
      `window ${window} to list ${String(count)} folders`,
      async () =>
        (await windowState(window).catch(() => undefined))?.folders.length ===
        count,
      60_000,
    );
  }
  await waitFor(
    `window ${window} to become an untitled workspace`,
    async () =>
      (
        await windowState(window).catch(() => undefined)
      )?.workspaceFile?.startsWith('untitled:') === true,
    60_000,
  );
  return window;
}
