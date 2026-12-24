/**
 * @fileoverview What the rows that attach to a running container share: the containers they start under a label of
 * their own, the Docker program that lists only those, and their removal.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {dockerWrapper} from './dev-containers-view.ts';
import {setUserSetting} from './folder-windows.ts';
import {
  activationLines,
  activationsIn,
  newlyOpenWindows,
} from './new-windows.ts';
import {chosenUntilClosed, pageOpenedSince} from './pick-retry.ts';
import {
  activeEditorOf,
  containersLog,
  containersLogSince,
  containersLogStampedSince,
  editorProduct,
  inWindow,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  closeWindow,
  isOpen,
  messagesSince,
  openWindowNames,
  reloadWindow,
  recordLines,
  rendererLines,
  windowNames,
  windowEvents,
  windowState,
} from './harness.ts';
import {
  answerDialog,
  answerDialogAt,
  answerFolderDialog,
  chooseQuickPickRow,
  dialogOf,
  editorTabNames,
  notificationCentre,
  pressEscape,
  pageAddresses,
  pageTitles,
  quickPickOf,
  quickPickRows,
  rememberPage,
  rememberPageAt,
  statusItem,
  terminalText,
  typeInTerminal,
  waitForDialog,
  waitForDialogElsewhere,
  waitForQuickPick,
} from './renderer.ts';
import {coreButtons} from './platform-forms.ts';

const execFileAsync = promisify(execFile);

/** The label every container of these rows carries, so that a listing sees these alone. */
const GROUP = 'remote-oss.c162';

/**
 * A program for the Docker setting that lists the running containers of the group `group` and nothing else, and waits
 * `delaySeconds` before each answer.
 */
export function listingOnly(
  name: string,
  group: string,
  delaySeconds = 0,
): string {
  return dockerWrapper(
    name,
    `sleep ${String(delaySeconds)}\nif [ "$1" = ps ]; then shift; exec docker ps --filter label=${GROUP}=${group} "$@"; fi`,
  );
}

/** Runs `docker` with `parameters`. */
export async function docker(...parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', parameters);
  return stdout.trim();
}

/** Starts a container `name` of the group, doing nothing, with the labels `labels` (as `name=value`), the environment variables `envs` (as `name=value`) and the `docker run` arguments `runArguments` besides; gives its full id. */
export async function started(
  name: string,
  group: string,
  image = variable('HARNESS_DEVCONTAINER_IMAGE'),
  labels: readonly string[] = [],
  envs: readonly string[] = [],
  runArguments: readonly string[] = [],
): Promise<string> {
  return docker(
    'run',
    '-d',
    '--name',
    name,
    ...runArguments,
    ...runLabelArguments(),
    '--label',
    `${GROUP}=${group}`,
    ...labels.flatMap(label => ['--label', label]),
    ...envs.flatMap(env => ['-e', env]),
    image,
    'sleep',
    'infinity',
  ).then(started => docker('inspect', '-f', '{{.Id}}', started));
}

/** Removes the containers of the group. */
export async function removeGroup(group: string): Promise<void> {
  const found = await docker(
    'ps',
    '-aq',
    '--filter',
    `label=${GROUP}=${group}`,
  );
  if (found !== '') {
    await docker('rm', '-f', ...found.split('\n'));
  }
}

/** The command that opens the picker of the running containers. */
const ATTACH_COMMAND = 'remote-containers.attachToRunningContainer';

/**
 * Chooses the row `label` of the picker of the window `local`, again while the picker still lists it and no attach has
 * begun (#4802). Local's picker can go on listing the row after a choice that took effect, once the window it opened has
 * the focus, so a pick that lists the row does not by itself say the Enter was lost: the choice took effect when the
 * renderer has a page it did not have at the choice, and choosing again then opens a second window; a log line does not
 * say which window resolves.
 */
async function chosenRow(label: string): Promise<void> {
  const pagesBefore = await pageAddresses();
  await chosenUntilClosed(
    () => chooseQuickPickRow('local', label),
    async () =>
      !pageOpenedSince(pagesBefore, await pageAddresses()) &&
      ((await quickPickOf('local'))?.items.includes(label) ?? false),
  );
}

/** Waits until the open picker of the window `local` lists a row named `label` (the picker lists every running container). */
async function listedInPicker(label: string): Promise<void> {
  await waitForQuickPick('local', 60_000);
  await waitFor(
    `the picker to list ${label}`,
    async () =>
      (await quickPickRows('local')).some(entry => entry.label === label),
    60_000,
  );
}

/**
 * Opens the picker of Attach to Running Container... in the window `local`, accepts the warning when it comes, and waits
 * until a row named `label` is listed (the picker lists every running container, so it is not the one row).
 */
export async function openedPickerListing(label: string): Promise<void> {
  await startInWindow('local', ATTACH_COMMAND);
  await waitForDialog('local', 60_000).then(
    () => answerDialog('local', 'Got It'),
    () => undefined,
  );
  await listedInPicker(label);
}

/** Picks the row `label` after `change` has altered the container behind it. */
export async function pickedAfter(
  label: string,
  change: () => Promise<unknown>,
): Promise<void> {
  await openedPickerListing(label);
  await change();
  await chooseQuickPickRow('local', label);
}

/** What the dialog of an attach that fails to place the server reads: its detail and its buttons (F-0601 7.E4). */
export const ATTACH_FAILED = [
  'An error occurred attaching to the container.',
  coreButtons(['Close Remote', 'More Actions...', 'Retry']),
];

/**
 * Answers the failed attach's dialog at `address` with Close Remote, and waits for the empty window it reloads the failed
 * one as, under a name that is not in `known` (the windows open when the dialog showed). The cleanup must see that window,
 * or the next row or file takes it for the window its own attach opens.
 */
export async function closedRemoteAt(
  address: string,
  known: readonly string[],
): Promise<void> {
  await answerDialogAt(address, 'Close Remote');
  await waitFor(
    'the empty window Close Remote opens',
    () =>
      Promise.resolve(openWindowNames().some(each => !known.includes(each))),
    60_000,
  );
}

/** Picks the container `name` after it started, and gives the dialog of the new window (7.E4), answered with Close Remote. */
export async function attachFailure(name: string): Promise<unknown[]> {
  const before = windowNames();
  const earlierPages = await pageAddresses();
  try {
    await pickedAfter(`/${name}`, () => Promise.resolve());
    const {dialog, address} = await waitForDialogElsewhere(
      'local',
      240_000,
      earlierPages,
    );
    await closedRemoteAt(address, windowNames());
    return [dialog.details, dialog.buttons];
  } finally {
    await closedSince(before);
  }
}

/**
 * Closes the windows that opened since `before` and are open, as far as their agents name them. A window whose
 * agent has already reported its one deactivation — the product's attach-failure cleanup stops the extension host
 * of F-0601 AC-13's window while its page stays (card #4442's measurement) — is left alone: `closeWindow` on it
 * waits its full minute for a second deactivation that never comes.
 */
export async function closedSince(before: readonly string[]): Promise<void> {
  for (const name of windowNames().filter(
    each => !before.includes(each) && isOpen(each),
  )) {
    await closeWindow(name).catch(() => undefined);
  }
}

/** Opens the picker as above and picks the row `label`. */
export async function pickedContainerAmong(label: string): Promise<void> {
  await openedPickerListing(label);
  await chosenRow(label);
}

/**
 * Picks the row `label` of the picker as `pickedContainerAmong` does, and gives the text of the dialog that came before the
 * picker, which it answers with Got It: the warning of the first attach of a profile, or none when no dialog came. A pick
 * that finds the picker open at once waits for no dialog.
 */
export async function pickedContainerReporting(
  label: string,
): Promise<string | undefined> {
  await startInWindow('local', ATTACH_COMMAND);
  await waitFor(
    'the warning or the picker',
    async () =>
      (await dialogOf('local')) !== undefined ||
      (await quickPickOf('local')) !== undefined,
    60_000,
  );
  const warning = (await dialogOf('local'))?.message;
  if (warning !== undefined) {
    await answerDialog('local', 'Got It');
  }
  await listedInPicker(label);
  await chosenRow(label);
  return warning;
}

/** The attach configuration file of the container `name`, in the extension's global storage of the run. */
export function attachFileOf(name: string): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    'nameConfigs',
    `${name}.json`,
  );
}

/**
 * Picks the container `name` in the attach picker of window `local`, and gives the new window once it is attached. A
 * window is new when its name is among the open windows now and was not before: a closed window's name may come back.
 */
export function attachedWindow(
  name: string,
  known: readonly string[] = openWindowNames(),
  opened?: (window: string) => Promise<void>,
): Promise<string> {
  return attachedAfter(() => pickedContainerAmong(`/${name}`), known, opened);
}

/**
 * Waits until the attached window `attached` is connected. The window's remote name is known when it opens; its
 * connection is made when the log says how long it took, after `mark` lines of the containers log. A row that reads or
 * closes the window before then reads a window that has not applied the attach files, or closes it mid-attach. A window
 * that reloads has its reconnect after the reload: take `mark` before the reload.
 */
export async function connectedWindow(
  attached: string,
  mark: number,
): Promise<void> {
  try {
    await waitFor(
      'the new window to connect as an attached container',
      async () =>
        (await windowState(attached)).remoteName === 'attached-container' &&
        containersLogSince(mark).some(line =>
          /^Resolving Remote: \d+ ms$/.test(line),
        ),
      240_000,
    );
  } catch (caught) {
    const remotes = await Promise.all(
      openWindowNames().map(async each => [
        each,
        (await windowState(each).catch(() => undefined))?.remoteName,
      ]),
    );
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; window ${attached}, the open windows with their remote names ${JSON.stringify(remotes)}, the Dev Containers log since the attach ${JSON.stringify(containersLogStampedSince(mark).slice(-25))}, the activations and deactivations of every window seen, with their times ${JSON.stringify(windowNames().flatMap(each => activationLines(each, windowEvents(each))))}, the pages now ${JSON.stringify(await pageTitles().catch((reading: unknown) => [`unreadable: ${String(reading)}`]))}`,
      {cause: caught},
    );
  }
}

/** Whether the line of the window's renderer log says its extension host socket connected: the window's transport is made when this comes. */
export function transportConnectedLine(line: string): boolean {
  return /Creating a socket \(renderer-ExtensionHost-[^)]+\) was successful/.test(
    line,
  );
}

/** The milliseconds `transportConnected` waits for a window's transport by default: two minutes, the bound one unit row pins, so a shorter bound cannot pass unnoticed (card #4999). */
export const TRANSPORT_WAIT_MILLISECONDS = 120_000;

/**
 * Waits until the window `window` has its transport connected: its extension host socket made it, as the window's
 * renderer log says. A container removed or stopped before this ends dies while the window has no connection to lose,
 * and the editor's reconnect dialog — the only path that reaches one — never opens (card #4999). `reads` gives the
 * window's renderer log lines and `milliseconds` how long to wait, so that a unit row can give others.
 */
export async function transportConnected(
  window: string,
  reads: () => string[] = () => rendererLines(window),
  milliseconds = TRANSPORT_WAIT_MILLISECONDS,
): Promise<void> {
  await waitFor(
    `the window ${window} to connect its transport`,
    () => reads().some(transportConnectedLine),
    milliseconds,
  );
}

/**
 * What the attach that opened no window left to read, for the failure to name: the windows open before it, the pages
 * now and before, what the windows told the user, the picker's rows, the Dev Containers log, and each window's
 * activations and deactivations (a name whose activations do not outnumber its deactivations is not open).
 */
async function missingWindowFacts(
  before: readonly string[],
  pagesBefore: number,
  recorded: number,
  mark: number,
): Promise<string> {
  function counted(name: string, event: string): number {
    return windowEvents(name).filter(each => each.event === event).length;
  }
  return [
    `the windows open before ${JSON.stringify(before)}`,
    `the pages now ${JSON.stringify(await pageTitles().catch((caught: unknown) => [`unreadable: ${String(caught)}`]))}, ${String(pagesBefore)} before`,
    `what the windows told the user since the attach ${JSON.stringify(messagesSince(recorded))}`,
    `the rows of local's quick pick now ${JSON.stringify((await quickPickRows('local').catch(() => [])).map(each => each.label))}`,
    `the Dev Containers log since the attach ${JSON.stringify(containersLogStampedSince(mark).slice(-25))}`,
    `every window seen, with its activations and deactivations ${JSON.stringify(windowNames().map(each => [each, counted(each, 'activated'), counted(each, 'deactivated')]))}`,
    `each window's activations and deactivations with their times ${JSON.stringify(windowNames().flatMap(each => activationLines(each, windowEvents(each))))}`,
  ].join('; ');
}

/**
 * Runs `attach`, which starts an attach from window `local`, and gives the new window once it is attached. `opened`
 * runs as the window appears, before its connect ends, for a record that has to cover the connect.
 */
export async function attachedAfter(
  attach: () => Promise<void>,
  before: readonly string[] = openWindowNames(),
  opened?: (window: string) => Promise<void>,
): Promise<string> {
  const mark = containersLog().length;
  const recorded = recordLines().length;
  const pagesBefore = await pageAddresses();
  const openAtStart = openWindowNames();
  const activationsAtStart = new Map(
    windowNames().map(name => [name, activationsIn(windowEvents(name))]),
  );
  // A window that takes the name of one open at the start has the name's agent activate again, and the attach has
  // opened a page that was not there before; a reload activates the agent too, and opens no page.
  let pageOpened = false;
  function newWindows(): string[] {
    return newlyOpenWindows(
      openWindowNames(),
      before,
      openAtStart,
      name =>
        pageOpened &&
        activationsIn(windowEvents(name)) > (activationsAtStart.get(name) ?? 0),
    );
  }
  await attach();
  try {
    await waitFor(
      'a new window',
      async () => {
        pageOpened = (await pageAddresses()).some(
          address => !pagesBefore.includes(address),
        );
        return newWindows().length > 0;
      },
      120_000,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${await missingWindowFacts(before, pagesBefore.length, recorded, mark).catch((reading: unknown) => `its facts could not be read: ${String(reading)}`)}`,
      {cause: caught},
    );
  }
  const [attached = ''] = newWindows();
  await opened?.(attached);
  await connectedWindow(attached, mark);
  // A window an earlier row left open and no name remembers carries the same `[]` title as this
  // window's, and the page choice cannot tell the two apart, so the page this attach opened is
  // the one the list did not hold before, and the row remembers it by its address.
  const fresh = (await pageAddresses()).filter(
    address => !pagesBefore.includes(address),
  );
  const [freshPage] = fresh;
  if (fresh.length === 1 && freshPage !== undefined) {
    await rememberPageAt(attached, freshPage);
  } else {
    await rememberPage(attached);
  }
  return attached;
}

/**
 * Picks the container `name` in the attach picker and waits for a window that is open now and none of `open`, then for it
 * to connect as an attached container (`connectedWindow`: the attach has applied its files), remembers its page and gives
 * its name. A window that opens the folder of a window closed earlier has that window's name again, so it is told by
 * being open and not by being new.
 */
export async function attachedWindowOpening(
  name: string,
  open: readonly string[],
): Promise<string> {
  const mark = containersLog().length;
  const pagesBefore = await pageAddresses();
  await pickedContainerAmong(`/${name}`);
  let attached = '';
  await waitFor(
    'a window to open',
    () => {
      attached = openWindowNames().find(each => !open.includes(each)) ?? '';
      return Promise.resolve(attached !== '');
    },
    120_000,
  );
  await connectedWindow(attached, mark);
  // A window with no folder is titled `[]` like the local window and any other folder-less page the list holds, and
  // the page choice cannot tell them apart, so the page this attach opened is the one the list did not hold before,
  // and the window remembers it by its address.
  const fresh = (await pageAddresses()).filter(
    address => !pagesBefore.includes(address),
  );
  const [freshPage] = fresh;
  if (fresh.length === 1 && freshPage !== undefined) {
    await rememberPageAt(attached, freshPage);
  } else {
    await rememberPage(attached);
  }
  return attached;
}

/**
 * Waits for the window that a folder opened in the attached window `previous` becomes: the window reloads, and the new one
 * takes the folder's name once its agent activates. It is open and none of `known`.
 */
export async function reopenedWindow(
  previous: string,
  known: readonly string[],
): Promise<string> {
  let found = '';
  await waitFor(
    `the window that replaces ${previous}`,
    () => {
      found =
        openWindowNames().find(
          name => name !== previous && !known.includes(name),
        ) ?? '';
      return Promise.resolve(found !== '');
    },
    180_000,
  );
  return found;
}

/**
 * Closes the windows that are open and none of `known`, until none is: a window that is still starting when a row ends
 * is closed once its agent has activated, so that the next row does not open its folder in it. The window `local` is
 * never closed: a list `known` that a row took before its agent had activated, as the first row of a part does, does
 * not hold it, and closing it fails every later row of the part at `openLocalWindow` (#5557).
 */
export async function closedWindowsBut(
  known: readonly string[],
): Promise<void> {
  const kept = [...known, 'local'];
  await waitFor(
    'the rows’ windows to close',
    async () => {
      for (const name of openWindowNames().filter(
        each => !kept.includes(each),
      )) {
        await closeWindow(name).catch(() => undefined);
      }
      return openWindowNames().every(name => kept.includes(name));
    },
    300_000,
  );
}

/** What the remote user's machine settings in the container `name` hold: none while the file is missing. */
export async function machineSettingsOf(
  name: string,
  user = 'root',
): Promise<Record<string, unknown> | undefined> {
  const home = user === 'root' ? '/root' : `/home/${user}`;
  const text = await docker(
    'exec',
    name,
    'sh',
    '-c',
    `cat ${home}/${editorProduct().serverDataFolderName}/data/Machine/settings.json 2>/dev/null || true`,
  );
  return text === ''
    ? undefined
    : (JSON.parse(text) as Record<string, unknown>);
}

/** Core's own progress while a window activates its extensions: it is listed for a moment after any connect. */
const CORE_ACTIVATION_PROGRESS = 'Activating Extensions...';

/**
 * What window `name` shows of its own accord once it has connected: the modal dialog, if any, and the notification
 * centre once core's activation progress has left it, within 30 s.
 */
export async function noticesOf(
  name: string,
): Promise<{dialog: string | undefined; notices: string[]}> {
  let notices: string[] = [];
  await waitFor(
    `core's ${CORE_ACTIVATION_PROGRESS} to leave the notification centre of ${name}`,
    async () => {
      notices = await notificationCentre(name);
      return !notices.includes(CORE_ACTIVATION_PROGRESS);
    },
    30_000,
  );
  return {dialog: (await dialogOf(name))?.message, notices};
}

/**
 * Opens the remote machine settings of window `window` and waits until the window reports them as its active editor: a
 * title that names the folder says nothing of it, and a key sent before the editor is there goes to whatever editor
 * is active, or to none. The settings editor shows no tab of its own in the page.
 */
export async function openedRemoteSettings(window: string): Promise<void> {
  await inWindow(window, 'workbench.action.openRemoteSettingsFile');
  await waitFor(
    'the remote machine settings to open',
    async () =>
      (await activeEditorOf(window))?.endsWith('settings.json') ?? false,
    60_000,
  );
}

/** The folder of the files of `kind` (`imageConfigs` or `nameConfigs`) in the extension's global storage. */
export function attachStorage(kind: string): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    kind,
  );
}

/** The file name of an image as the extension writes it. */
export function attachFileNameOf(image: string): string {
  return `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`;
}

/** Opens a terminal in window `name`, as a user does. */
export async function openedTerminal(name: string): Promise<void> {
  await inWindow(name, 'workbench.action.terminal.new');
  await waitFor(
    `the shell of the terminal of ${name} to show its prompt`,
    async () => (await terminalText(name)).trim() !== '',
    60_000,
  );
  await new Promise(resolve => setTimeout(resolve, 1000));
}

/**
 * What the shell of the terminal of window `name` prints for `expression` (shell text), after `label`: the line the
 * terminal shows once the command has run, not the echo of the typed command.
 */
export async function printedInTerminal(
  name: string,
  label: string,
  expression: string,
): Promise<string> {
  await typeInTerminal(name, `printf '${label}:%s\\n' "${expression}"\n`);
  let found = '';
  await waitFor(
    `the line ${label}: in the terminal of ${name}`,
    async () => {
      const line = (await terminalText(name))
        .split('\n')
        .map(each => each.trim())
        .find(each => each.startsWith(`${label}:`) && !each.includes('printf'));
      found = line?.slice(label.length + 1) ?? '';
      return line !== undefined;
    },
    60_000,
  );
  return found;
}

/** Waits until window `name` shows `file` as a preview tab, as the tab names itself. */
export async function previewOf(name: string, file: string): Promise<void> {
  await waitFor(
    `${file} to open as a preview tab`,
    async () =>
      (await editorTabNames(name))
        .flat()
        .some(label => label === `${file}, preview`),
    60_000,
  );
}

/** Reloads the attached window `name`, waits for it to connect as an attached container again, and remembers its page. */
export async function reloadedAttached(name: string): Promise<void> {
  await reloadWindow(name);
  await waitFor(
    `${name} to connect as an attached container again`,
    async () => (await windowState(name)).remoteName === 'attached-container',
    240_000,
  );
  await rememberPage(name);
}

/**
 * Reloads the attached window `name` and gives the name of the reloaded window, once it connects as an attached
 * container again, with its page remembered. A window with a folder gets its own name back; one without a folder never
 * does, and is the window that opened since.
 */
export async function reloadedAttachedWindow(name: string): Promise<string> {
  const known = openWindowNames();
  const before = windowEvents(name).filter(
    each => each.event === 'activated',
  ).length;
  void inWindow(name, 'workbench.action.reloadWindow').catch(() => undefined);
  let reloaded = '';
  await waitFor(
    `the window ${name} to reload`,
    () => {
      const fresh = openWindowNames().find(
        each => each !== name && !known.includes(each),
      );
      const same =
        windowEvents(name).filter(each => each.event === 'activated').length >
        before;
      reloaded = fresh ?? (same ? name : '');
      return Promise.resolve(reloaded !== '');
    },
    180_000,
  );
  await waitFor(
    `${reloaded} to connect as an attached container again`,
    async () =>
      (await windowState(reloaded)).remoteName === 'attached-container',
    240_000,
  );
  await rememberPage(reloaded);
  return reloaded;
}

/** Writes the attach file of the container name `name`: `content` as it is when it is text, as JSON otherwise. */
export function writeNameFile(name: string, content: unknown): void {
  mkdirSync(attachStorage('nameConfigs'), {recursive: true});
  writeFileSync(
    path.join(attachStorage('nameConfigs'), `${name}.json`),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

/** Writes the attach file of the image `image`, in the same way. */
export function writeImageFile(image: string, content: unknown): void {
  mkdirSync(attachStorage('imageConfigs'), {recursive: true});
  writeFileSync(
    path.join(attachStorage('imageConfigs'), attachFileNameOf(image)),
    typeof content === 'string' ? content : JSON.stringify(content),
  );
}

/** Makes the picker list the container `name` of `group` alone, attaches to it in a new window and gives the window. */
export async function attachedToIn(
  group: string,
  name: string,
): Promise<string> {
  await setUserSetting('dev.containers.dockerPath', listingOnly(name, group));
  return attachedWindowOpening(name, openWindowNames());
}

/** What `docker exec` prints for `script` run in the container `name` as `user`. */
export function inContainer(
  name: string,
  script: string,
  user = 'root',
): Promise<string> {
  return docker('exec', '--user', user, name, 'sh', '-c', script);
}

/** The ports the status bar says are forwarded in `window`, once `ready` holds for them. */
export async function forwardedWhen(
  window: string,
  ready: (ports: string[]) => boolean,
): Promise<string[]> {
  let ports: string[] = [];
  await waitFor(
    'the status bar to list the forwarded ports',
    async () => {
      const label = (await statusItem(window, 'status.forwardedPorts'))
        .ariaLabel;
      ports = label.includes(':')
        ? label
            .slice(label.indexOf(':') + 1)
            .split(',')
            .map(text => text.trim())
        : [];
      return ready(ports);
    },
    60_000,
  );
  return ports;
}

/** The folder of the image files in the extension's global storage. */
function imageFolder(): string {
  return attachStorage('imageConfigs');
}

/**
 * Starts the container `name` of the group `group` with `label` as its image metadata label, writes `file` as the attach
 * file of its image, attaches to it, and gives the window, the container's id and the image file.
 */
export async function attachedWithFile(
  name: string,
  group: string,
  label: readonly unknown[],
  file: Readonly<Record<string, unknown>>,
  opened?: (window: string) => Promise<void>,
): Promise<{window: string; containerId: string; imageFile: string}> {
  const containerId = await started(
    name,
    group,
    variable('HARNESS_DEVCONTAINER_IMAGE'),
    [`devcontainer.metadata=${JSON.stringify(label)}`],
  );
  await setUserSetting('dev.containers.dockerPath', listingOnly(name, group));
  const image = await docker('inspect', '--format', '{{.Config.Image}}', name);
  const imageFile = path.join(
    imageFolder(),
    `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`,
  );
  mkdirSync(imageFolder(), {recursive: true});
  writeFileSync(imageFile, JSON.stringify(file));
  const window = await attachedWindow(name, openWindowNames(), opened);
  return {window, containerId, imageFile};
}

/** What every row that attaches does after itself in the local window: closes what is open and gives the Docker setting back. */
export async function leftAttachRow(): Promise<void> {
  await pressEscape('local').catch(() => undefined);
  await setUserSetting('dev.containers.dockerPath', undefined);
}

/** The remote user's machine settings file in the container, as the server of the profile keeps it. */
const MACHINE_SETTINGS =
  '/root/.vscodium-server-insiders/data/Machine/settings.json';

/**
 * The value of the setting `key` that the machine settings of the container `name` hold once they hold it, and once
 * `until` accepts it: the settings a connect leaves out (`requireLocalPort`) are written when the declared forwards
 * have settled, so a read of those waits for them.
 */
export async function machineSettingOf(
  name: string,
  key: string,
  until: (value: unknown) => boolean = () => true,
): Promise<unknown> {
  let text = '';
  await waitFor(
    `the machine settings to hold ${key}`,
    async () => {
      text = await docker(
        'exec',
        name,
        'sh',
        '-c',
        `cat ${MACHINE_SETTINGS} 2>/dev/null || true`,
      );
      return (
        text.includes(key) &&
        until((JSON.parse(text) as Record<string, unknown>)[key])
      );
    },
    60_000,
  );
  return (JSON.parse(text) as Record<string, unknown>)[key];
}

/** How many terminal command files this process has named, so each call reads its own. */
let terminalWrites = 0;

/**
 * Runs `command` in a new terminal of window `window` and gives what it prints, read from the file the command writes
 * in container `container`. The terminal is a user's: a new one opens and the command is typed into it; the file it
 * names is this call's own, so successive calls do not read one another's output.
 */
export async function terminalOutput(
  window: string,
  container: string,
  command: string,
): Promise<string> {
  terminalWrites += 1;
  const file = `/tmp/term-output-${String(terminalWrites)}`;
  await inWindow(window, 'workbench.action.terminal.new');
  await inWindow(window, 'workbench.action.terminal.sendSequence', {
    text: `${command} > ${file}\n`,
  });
  let text = '';
  let typed = 1;
  const started = Date.now();
  await waitFor(
    `the terminal of ${window} to write ${file}`,
    async () => {
      text = await docker('exec', container, 'cat', file).catch(() => '');
      // The shell of a new terminal may not be ready when the command is typed, and keys
      // typed before it are lost; the wait types the command again every 15 seconds while
      // the file stays empty. Typing it again is harmless: the file holds one run's output.
      if (text === '' && typed < 3 && Date.now() - started >= typed * 15_000) {
        typed += 1;
        await inWindow(window, 'workbench.action.terminal.sendSequence', {
          text: `${command} > ${file}\n`,
        });
      }
      return text !== '';
    },
    60_000,
  );
  await docker('exec', container, 'rm', '-f', file).catch(() => undefined);
  return text.trim();
}

/**
 * The environment of a new terminal of window `window` in container `container`, as the pairs its `env` prints: the
 * terminal is the user's, so what it holds is what the attach gave a terminal of that window.
 */
export async function terminalEnvironment(
  window: string,
  container: string,
): Promise<Record<string, string>> {
  const text = await terminalOutput(window, container, 'env');
  return Object.fromEntries(
    text
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}

/** Opens the folder `folder` in the attached window `window` with the folder dialog. */
export async function openFolderIn(
  window: string,
  folder: string,
): Promise<void> {
  void inWindow(window, 'workbench.action.files.openFolder').catch(
    () => undefined,
  );
  await answerFolderDialog(window, folder);
}
