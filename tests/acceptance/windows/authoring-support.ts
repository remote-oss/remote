/**
 * @fileoverview What the rows of the authoring wizard share: a window on a folder of the run holding the files a row
 * names, the wizard's command started without waiting for it, and the waits on its screen and its files.
 */

import {execFile} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {openFolderWindow} from './folder-windows.ts';
import {
  closeContained,
  connectedToContainer,
  inWindow,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from './harness.ts';
import {
  acceptQuickPick,
  allQuickPickRows,
  chooseQuickPickRow,
  type DetailedQuickPickRow,
  detailedQuickPickRows,
  dialogOf,
  dismissClosing,
  moveQuickPickFocus,
  notificationCentre,
  groupedQuickPickRows,
  type GroupedQuickPickRow,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  quickPickRows,
  type QuickPickRow,
  typeInQuickPick,
  waitForQuickPick,
} from './renderer.ts';
import {runTemplatesReady} from './run-templates.ts';
import {editorFolderOf, harnessFolderOf} from './editor-folder.ts';

/** The command that adds a configuration. */
export const COMMAND = 'remote-containers.createDevContainerFile';

/** The workspace row of the location pick. */
export const WORKSPACE_ROW = 'Add configuration to workspace';

/** The user data row of the location pick. */
export const USER_DATA_ROW = 'Add configuration to user data folder';

/** The placeholder of the location pick. */
const LOCATION_PLACEHOLDER =
  'Where would you like to create your container configuration?';

/** The configuration the wizard writes, relative to the folder. */
export const CONFIGURATION = '.devcontainer/devcontainer.json';

/** The folder of the row `name` with the files `contents` names, made empty first, and the window on it. */
async function windowWith(
  name: string,
  contents: Readonly<Record<string, string>> = {},
): Promise<{window: string; folder: string}> {
  await runTemplatesReady();
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'authoring', name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  for (const [relative, text] of Object.entries(contents)) {
    const file = path.join(folder, relative);
    if (relative.endsWith('/')) {
      mkdirSync(file, {recursive: true});
      continue;
    }
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(file, text);
  }
  return {window: await openFolderWindow(folder), folder};
}

/**
 * Starts the command in `window` and returns once the window has accepted it, without waiting for it to end: it ends
 * only when the wizard does, and a command that reloads the window would leave a poll running past the row.
 */
export function startCommand(window: string, command = COMMAND): Promise<void> {
  return startInWindow(window, command);
}

/** Waits until the pick that follows the location pick shows, which replaces it. */
export function waitForPickAfterLocation(window: string): Promise<void> {
  return waitFor(
    'the pick after the location pick',
    async () => {
      const shown = await quickPickOf(window);
      return (
        shown !== undefined &&
        shown.items.length > 0 &&
        shown.placeholder !== LOCATION_PLACEHOLDER
      );
    },
    30_000,
  );
}

/** Answers the location pick of `window` with the workspace row, and waits for the template pick. */
export async function chooseWorkspace(window: string): Promise<void> {
  await waitFor(
    'the location pick',
    async () =>
      (await quickPickFacts(window))?.placeholder === LOCATION_PLACEHOLDER,
    180_000,
  );
  await chooseQuickPickRow(window, WORKSPACE_ROW);
  await waitForPickAfterLocation(window);
}

/** Starts the wizard in `window`, takes the workspace and picks the From row of `entry`. */
export async function fromEntry(window: string, entry: string): Promise<void> {
  await startCommand(window);
  await chooseWorkspace(window);
  await chooseQuickPickRow(window, `From '${entry}'`);
}

/** Waits for the pick whose placeholder is `placeholder`. */
export function pickShown(window: string, placeholder: string): Promise<void> {
  return waitFor(
    `the pick ${placeholder}`,
    async () => (await quickPickOf(window))?.placeholder === placeholder,
    60_000,
  );
}

/** Waits for the option screen whose placeholder is `placeholder`, and takes its focused item, the template's default. */
export async function takeOptionScreen(
  window: string,
  placeholder: string,
): Promise<void> {
  await waitFor(
    `the option screen ${placeholder}`,
    async () => (await quickPickOf(window))?.placeholder === placeholder,
    60_000,
  );
  await new Promise(resolve => setTimeout(resolve, 500));
  await acceptQuickPick(window);
}

/** The placeholder of the one option screen of the Alpine template. */
export const ALPINE_OPTION = 'Alpine version:';

/** The placeholder of the Select Features screen. */
export const FEATURES_PLACEHOLDER = 'Select additional features to install';

/** The placeholder of the Optional Files/Directories screen. */
export const OPTIONAL_PLACEHOLDER =
  'Include the following optional files/directories';

/** Waits for Optional Files/Directories and presses OK with nothing checked, which leaves every optional file out. */
export async function takeOptionalScreen(window: string): Promise<void> {
  await takeOptionScreen(window, OPTIONAL_PLACEHOLDER);
}

/**
 * Waits for Select Features and presses OK with nothing checked, then takes the optional files of the template; a
 * template that has none (`optional` false) ends the wizard there.
 */
export async function takeFeatureScreen(
  window: string,
  optional = true,
): Promise<void> {
  await takeOptionScreen(window, FEATURES_PLACEHOLDER);
  if (optional) {
    await takeOptionalScreen(window);
  }
}

const execFileAsync = promisify(execFile);

/** The containers made for `folder`, in any state, whether or not the configuration carries a label of the run. */
export async function containersAt(folder: string): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'ps',
    '--all',
    '--quiet',
    '--filter',
    `label=devcontainer.local_folder=${editorFolderOf(folder)}`,
  ]);
  return stdout.split('\n').filter(line => line !== '');
}

/**
 * Removes the containers made for `folder`. The configuration a wizard writes carries no label of the run, so the
 * run's own clean-up does not find them, and one left behind holds the `vscode` volume.
 */
export async function removeContainersAt(folder: string): Promise<void> {
  const found = await containersAt(folder);
  if (found.length > 0) {
    await execFileAsync('docker', ['rm', '--force', ...found]);
  }
}

/** The marker a slot of the store of user data holds beside its configuration. */
export const MARKER = '.devcontainer/.devcontainer-internal.json';

/** The text of the marker of a slot that belongs to `folder`. */
export function markerText(folder: string): string {
  return `// Maintained by the Dev Container extension\n${JSON.stringify({rootFolder: editorFolderOf(folder)})}\n`;
}

/** Picks the custom template `mini` of the run's registry in the pick open in `window`. */
export async function chooseMini(window: string): Promise<void> {
  await waitForQuickPick(window);
  await typeInQuickPick(
    window,
    `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/custom/mini`,
  );
  await waitFor(
    'the custom row',
    async () =>
      (await detailedQuickPickRows(window)).some(each =>
        each.label.startsWith("Use '"),
      ),
    10_000,
  );
  await acceptQuickPick(window);
  await takeOptionScreen(window, 'Greeting:');
  await takeFeatureScreen(window);
}

/** Waits until the engine has made a container for `folder`, which is what the reload does by itself. */
export function containerMade(folder: string): Promise<void> {
  return waitFor(
    `a container for ${folder}`,
    async () => (await containersAt(folder)).length > 0,
    240_000,
  );
}

/** The label `label` of the container of `folder`, read from the engine. */
export async function labelOfContainer(
  folder: string,
  label: string,
): Promise<string> {
  const [container = ''] = await containersAt(folder);
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '-f',
    `{{index .Config.Labels "${label}"}}`,
    container,
  ]);
  return harnessFolderOf(stdout.trim());
}

/**
 * What choosing the user data folder in the location pick open in `window` for the empty folder `target` ends with,
 * once the picks are finished and the container is made: the folder's own configuration files, the marker the slot of
 * the store holds, the labels the container carries, and the window, which reloaded under the folder's name into the
 * container and is connected to it.
 */
export async function userDataOutcomeOf(
  window: string,
  target: string,
): Promise<{
  folderFiles: string[];
  marker: string;
  configFile: string;
  localFolder: string;
  remoteName: string | null;
}> {
  await chooseQuickPickRow(window, USER_DATA_ROW);
  await waitForPickAfterLocation(window);
  await chooseMini(window);
  const slot = path.join(storeRoot(), path.basename(target));
  await written(path.join(slot, CONFIGURATION));
  await containerMade(target);
  const reloadedName = path.basename(target);
  await connectedToContainer(reloadedName);
  return {
    folderFiles: existing(target, '.devcontainer', '.devcontainer.json'),
    marker: readFileSync(path.join(slot, MARKER), 'utf8'),
    configFile: await labelOfContainer(target, 'devcontainer.config_file'),
    localFolder: await labelOfContainer(target, 'devcontainer.local_folder'),
    remoteName: (await windowState(reloadedName)).remoteName,
  };
}

/** What `userDataOutcomeOf` gives when the user data folder was chosen for `target`, and the picks were finished: the folder unchanged, the slot's marker and the label that names the slot's configuration. */
export function expectedUserDataOutcome(target: string): {
  folderFiles: string[];
  marker: string;
  configFile: string;
  localFolder: string;
  remoteName: string | null;
} {
  return {
    folderFiles: [],
    marker: markerText(target),
    configFile: path.join(storeRoot(), path.basename(target), CONFIGURATION),
    localFolder: target,
    remoteName: 'dev-container',
  };
}

/**
 * Runs `body` over a window with the files, closes the window after, and removes the containers made for its folder. A
 * window that a row left with unsaved changes is closed through core's save prompt with Don't Save, so it does not stay
 * open for the rows after it. `closeContained` waits as long as `closeWindow` did for each close, and ends the window's
 * extension host when two closes fail; it throws only for a host it refuses to end, which this catch swallows.
 */
export async function withWindow(
  name: string,
  contents: Readonly<Record<string, string>>,
  body: (window: string, folder: string) => Promise<void>,
): Promise<void> {
  const {window, folder} = await windowWith(name, contents);
  try {
    await body(window, folder);
  } finally {
    await closeContained(window, dismissClosing).catch(() => undefined);
    await removeContainersAt(folder).catch(() => undefined);
  }
}

/** What a written configuration holds that the rows read: its Features, and its keys in the order written. */
export type WrittenConfiguration = Record<string, unknown> & {
  features?: Record<string, unknown>;
};

/** The configuration a row's wizard wrote into `folder`, once it is there, its commented lines and trailing commas dropped. */
export async function configurationOf(
  folder: string,
): Promise<WrittenConfiguration> {
  const file = path.join(folder, CONFIGURATION);
  await written(file);
  await new Promise(resolve => setTimeout(resolve, 1000));
  const text = readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('//'))
    .join('\n')
    .replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(text) as WrittenConfiguration;
}

/** Waits until `file` exists. */
export function written(file: string): Promise<void> {
  return waitFor(`${file} to be written`, () => existsSync(file), 60_000);
}

/** The start of the reopen notice of a configuration in the store of user data. */
const STORED_NOTICE_START = 'There is a Dev Container configuration';

/**
 * Waits until the run of the command in `window` that wrote the stored `file` has ended. The file is written before the
 * run opens its preview and offers to reopen, and a command started meanwhile is refused as already running; the
 * reopen notice is the run's last step, so it is shown once the command can run again.
 */
export async function writtenToStore(
  window: string,
  file: string,
): Promise<void> {
  await written(file);
  await waitFor(
    'the run that wrote the file to end with its reopen notice',
    async () =>
      (await notificationCentre(window)).some(text =>
        text.startsWith(STORED_NOTICE_START),
      ),
    60_000,
  );
}

/** How many times the download host's request log asks for the template and Feature index. */
export function indexRequests(): number {
  const logFile = variable('HARNESS_DOWNLOADS_LOG');
  return (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '')
    .split('\n')
    .filter(line => line.includes('devcontainer-index.json')).length;
}

/** The files named `relatives` under `folder`, those that exist. */
export function existing(folder: string, ...relatives: string[]): string[] {
  return relatives.filter(relative => existsSync(path.join(folder, relative)));
}

/**
 * Closes the screen of `window` with Escape, the input focused first because the focus may sit elsewhere, and waits
 * until it is gone; the editor takes a moment to hide it, so Escape is pressed again if it is still there after 3 s.
 */
export async function closeScreen(window: string): Promise<void> {
  const trail: unknown[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await typeInQuickPick(window, '');
    await pressEscape(window);
    await new Promise(resolve => setTimeout(resolve, 3000));
    const left = await quickPickOf(window);
    trail.push(left === undefined ? 'closed' : left.items.slice(0, 3));
    if (left === undefined) {
      return;
    }
  }
  throw new Error(`the pick did not close: ${JSON.stringify(trail)}`);
}

/** The id that names one of the run's own templates in its registry, which the wizard takes as a custom id. */
export function labId(name: string): string {
  return `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/custom/${name}:1`;
}

/** Runs the wizard in `window` and takes the template `name` of the run's registry by its id; its first screen follows. */
export async function startedWith(window: string, name: string): Promise<void> {
  await startCommand(window);
  await chooseWorkspace(window);
  await typeInQuickPick(window, labId(name));
  await new Promise(resolve => setTimeout(resolve, 1500));
  await acceptQuickPick(window);
}

/** Waits until the pick shows the screen whose placeholder is `placeholder`, and gives its rows. */
export async function screenWith(
  window: string,
  placeholder: string,
): Promise<QuickPickRow[]> {
  await waitFor(
    `the screen ${placeholder}`,
    async () => (await quickPickOf(window))?.placeholder === placeholder,
    60_000,
  );
  await new Promise(resolve => setTimeout(resolve, 500));
  return quickPickRows(window);
}

/** Takes the focused row of each screen of `placeholders`, in turn. */
export async function takenThrough(
  window: string,
  placeholders: readonly string[],
): Promise<void> {
  for (const placeholder of placeholders) {
    await screenWith(window, placeholder);
    await acceptQuickPick(window);
  }
}

/** The placeholders of the string option screens of the options-lab template, in order. */
export const STRING_SCREENS = ['Flavour:', 'Channel:', 'Motto:'] as const;

/** The placeholder of the boolean option screen of the options-lab template. */
export const BOOLEAN_SCREEN =
  "Select the options for the 'Options Lab' dev container";

/** The store of the launch's profile: where the extension keeps the configurations that are not in a workspace. */
export function storeRoot(): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    'configs',
  );
}

/** Removes the slots of the run, so that a row starts with no configuration in the store. */
export function emptyStore(): void {
  rmSync(storeRoot(), {recursive: true, force: true});
}

/** The names of the slots in the store. */
export function slotNames(): string[] {
  return existsSync(storeRoot()) ? readdirSync(storeRoot()).sort() : [];
}

/** The rows of the pick open in `window` as the rows of this card are compared: label, description, second line. */
export async function rowsOf(
  window: string,
): Promise<Array<[string, string, string, boolean]>> {
  return (await detailedQuickPickRows(window)).map(each => [
    each.label,
    each.description,
    each.detail,
    each.focused,
  ]);
}

/** Answers the location pick of `window` with the user data row and waits for the pick that follows it. */
export async function chooseUserData(window: string): Promise<void> {
  await waitForQuickPick(window);
  await chooseQuickPickRow(window, USER_DATA_ROW);
  await waitForPickAfterLocation(window);
}

/** Runs the command in `window` for the user data folder and picks the template labelled `label`. */
export async function writeToStore(
  window: string,
  label = 'Alpine',
): Promise<void> {
  await startCommand(window);
  await chooseUserData(window);
  await chooseQuickPickRow(window, label);
  await takeOptionScreen(window, ALPINE_OPTION);
  await takeFeatureScreen(window);
}

/** The files under `folder`, named with `/` separators, relative and sorted. */
export function filesIn(folder: string): string[] {
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry =>
      path
        .relative(folder, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/'),
    )
    .sort();
}

/** The item of the command in the remote indicator's menu and the palette. */
export const ADD_ITEM = 'Add Dev Container Configuration Files...';

/** The rows of the remote indicator's menu in window `name`, each with the separator that opens its group. */
export async function indicatorRows(
  name: string,
): Promise<GroupedQuickPickRow[]> {
  void inWindow(name, 'workbench.action.remote.showMenu').catch(
    () => undefined,
  );
  await waitFor(
    'the indicator menu',
    async () =>
      (await quickPickOf(name)) !== undefined &&
      (await quickPickRows(name).catch(() => [])).length > 0,
    30_000,
  );
  const rows = await groupedQuickPickRows(name);
  await pressEscape(name);
  return rows;
}

/** The labels of the group of the menu `rows` that the separator `separator` opens, up to the next separator. */
export function groupOf(
  rows: readonly GroupedQuickPickRow[],
  separator: string,
): string[] {
  const start = rows.findIndex(entry => entry.separator === separator);
  if (start < 0) {
    return [];
  }
  const next = rows.findIndex(
    (entry, index) =>
      index > start && entry.separator !== undefined && entry.separator !== '',
  );
  return rows
    .slice(start, next < 0 ? undefined : next)
    .map(entry => entry.label);
}

/** The items the remote indicator's menu can have from this extension, whichever group of the menu they stand in. */
const OWN_MENU_ITEMS: readonly string[] = [
  'Open Container Configuration File',
  'New Dev Container...',
  'Attach to Running Container...',
  'Clone Repository in Container Volume...',
  'Open Folder in Container...',
  'Add Dev Container Configuration Files...',
  'Reopen in Container',
  'Configure Container Features...',
  'Rebuild Container',
  'Reopen Folder Locally',
];

/**
 * Our part of the remote indicator's menu `rows`: the run of our items that starts at the first of them, whatever the
 * separator above it says, and the items of ours that stand anywhere else in the menu. The rest is VS Code core's and
 * the other remote extensions': the Install section, the totals and the focus are read in core's own code
 * (`remoteIndicator.ts:745-763`, editor limitation #5811).
 */
export function ownMenuPartOf(rows: readonly GroupedQuickPickRow[]): {
  group: string[];
  elsewhere: string[];
} {
  const start = rows.findIndex(entry => OWN_MENU_ITEMS.includes(entry.label));
  const group: string[] = [];
  for (const [index, entry] of rows.slice(Math.max(start, 0)).entries()) {
    if (
      start < 0 ||
      !OWN_MENU_ITEMS.includes(entry.label) ||
      (index > 0 && entry.separator !== undefined && entry.separator !== '')
    ) {
      break;
    }
    group.push(entry.label);
  }
  return {
    group,
    elsewhere: rows
      .map(entry => entry.label)
      .filter(
        (label, index) =>
          OWN_MENU_ITEMS.includes(label) &&
          (start < 0 || index < start || index >= start + group.length),
      ),
  };
}

/** The labels of the remote indicator's menu in window `name`. */
export async function indicatorMenu(name: string): Promise<string[]> {
  return (await indicatorRows(name)).map(entry => entry.label);
}

/** Where `ADD_ITEM` is in `menu`, between which neighbours. */
export function neighboursOf(
  menu: readonly string[],
): Array<string | undefined> {
  const index = menu.indexOf(ADD_ITEM);
  return index < 0 ? [] : [menu[index - 1], menu[index + 1]];
}

/**
 * Runs the command in `window` as a user does, from the command palette, without waiting for it: core then shows its
 * own dialog when the command fails, which a command started through the harness's agent does not (the agent receives
 * the error).
 */
export async function runFromPalette(window: string): Promise<void> {
  const item = `Dev Containers: ${ADD_ITEM}`;
  await startInWindow(window, 'workbench.action.showCommands');
  await waitForQuickPick(window, 30_000);
  await typeInQuickPick(window, `>${item}`);
  await waitFor(
    'the command in the palette',
    async () => ((await quickPickOf(window))?.items ?? [])[0] === item,
    30_000,
  );
  await acceptQuickPick(window);
}

/** The bound on the hosted runners for the words "immediately" and "no perceptible delay" of F-0804 (AC-16, AC-24). */
export const IMMEDIATE_MILLISECONDS = 2000;

/**
 * Whether the window shows no pick and no dialog from some read after `since` (a time from `Date.now()`) to the
 * mark `milliseconds` after it: it reads every 50 ms to the mark, a first clear read must come, and a screen shown
 * again after it makes the answer false, however long it stays and whenever it is hidden.
 */
export async function clearThrough(
  window: string,
  since: number,
  milliseconds: number,
): Promise<boolean> {
  let cleared = false;
  while (Date.now() - since < milliseconds) {
    const shown =
      (await quickPickOf(window)) !== undefined ||
      (await dialogOf(window)) !== undefined;
    if (!shown) {
      cleared = true;
    } else if (cleared) {
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return cleared;
}

/**
 * The milliseconds from the first read that shows the screen whose placeholder is `placeholder` to the first read
 * that draws a row of it, reading every 50 ms; the screen's whole list, which its virtualized rendering does not draw
 * at once, then has to hold `label`.
 */
export async function listedAfterShown(
  window: string,
  placeholder: string,
  label: string,
): Promise<number> {
  const deadline = Date.now() + 60_000;
  let shownAt: number | undefined;
  while (Date.now() < deadline) {
    if ((await quickPickOf(window))?.placeholder === placeholder) {
      shownAt ??= Date.now();
      if ((await quickPickRows(window)).length > 0) {
        const milliseconds = Date.now() - shownAt;
        if (
          (await allQuickPickRows(window)).some(each => each.label === label)
        ) {
          return milliseconds;
        }
        throw new Error(`the screen ${placeholder} did not list ${label}`);
      }
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`the screen ${placeholder} did not list a row`);
}

/** Runs the command in `window` from the palette and waits for the location pick. */
export async function startFromPalette(window: string): Promise<void> {
  await runFromPalette(window);
  await waitFor(
    'the location pick',
    async () =>
      (await quickPickRows(window).catch(() => [])).some(
        entry => entry.label === WORKSPACE_ROW,
      ),
    30_000,
  );
}

/**
 * Opens the screen in `window` and gives its whole rows, leaving it open with its focus as it opened: the screen's
 * list is virtualized, so the rows are read back from the list walked by the pick's focus.
 */
export async function screenOf(
  window: string,
): Promise<DetailedQuickPickRow[]> {
  await startCommand(window);
  await chooseWorkspace(window);
  return allQuickPickRows(window);
}

/** Types `text` into the screen of `window` and gives the rows once the list has followed. */
export async function typed(
  window: string,
  text: string,
): Promise<DetailedQuickPickRow[]> {
  await typeInQuickPick(window, text);
  await new Promise(resolve => setTimeout(resolve, 1000));
  return detailedQuickPickRows(window);
}

/** The label of the row that has the focus. */
export function focusedLabel(
  rows: readonly DetailedQuickPickRow[],
): string | undefined {
  return rows.find(each => each.focused)?.label;
}

/** The label of the row with the focus after the arrow key `key` was pressed in `window`. */
export async function focusAfter(
  window: string,
  key: 'ArrowUp' | 'ArrowDown',
): Promise<string | undefined> {
  await moveQuickPickFocus(window, key);
  await new Promise(resolve => setTimeout(resolve, 500));
  return focusedLabel(await detailedQuickPickRows(window));
}
