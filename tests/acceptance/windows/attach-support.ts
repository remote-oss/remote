/**
 * @fileoverview What the rows that attach to a running container share: the containers they start under a label of
 * their own, the Docker program that lists only those, and their removal.
 */

import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {dockerWrapper} from './dev-containers-view.ts';
import {newlyOpenWindows} from './new-windows.ts';
import {chosenUntilClosed} from './pick-retry.ts';
import {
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
  messagesSince,
  openWindowNames,
  recordLines,
  windowEvents,
  windowNames,
  windowState,
} from './harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  notificationCentre,
  pageAddresses,
  pageTitles,
  quickPickOf,
  quickPickRows,
  rememberPage,
  rememberPageAt,
  terminalText,
  typeInTerminal,
  waitForDialog,
  waitForQuickPick,
} from './renderer.ts';

const execFileAsync = promisify(execFile);

/** The label every container of these rows carries, so that a listing sees these alone. */
const GROUP = 'remote-oss.c162';

/** A program for the Docker setting that lists the running containers of the group `group` and nothing else. */
export function listingOnly(name: string, group: string): string {
  return dockerWrapper(
    name,
    `if [ "$1" = ps ]; then shift; exec docker ps --filter label=${GROUP}=${group} "$@"; fi`,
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

/** Chooses the row `label` of the picker of the window `local`, again while the picker still lists it (#4802). */
async function chosenRow(label: string): Promise<void> {
  await chosenUntilClosed(
    () => chooseQuickPickRow('local', label),
    async () => (await quickPickOf('local'))?.items.includes(label) ?? false,
  );
}

/** Runs the attach command in the window `local`, accepts the warning when it comes, and waits for the one row. */
export async function openedPicker(): Promise<void> {
  await startInWindow('local', ATTACH_COMMAND);
  await waitForDialog('local', 60_000).then(
    () => answerDialog('local', 'Got It'),
    () => undefined,
  );
  await waitForQuickPick('local', 60_000);
  await waitFor(
    'the picker to fill',
    async () => (await quickPickRows('local')).length === 1,
    30_000,
  );
}

/**
 * Opens the picker of Attach to Running Container... in the window `local`, accepts the warning when it comes, waits until
 * a row named `label` is listed (the picker lists every running container, so it is not the one row), and picks it.
 */
export async function pickedContainerAmong(label: string): Promise<void> {
  await startInWindow('local', ATTACH_COMMAND);
  await waitForDialog('local', 60_000).then(
    () => answerDialog('local', 'Got It'),
    () => undefined,
  );
  await waitForQuickPick('local', 60_000);
  await waitFor(
    `the picker to list ${label}`,
    async () =>
      (await quickPickRows('local')).some(entry => entry.label === label),
    60_000,
  );
  await chosenRow(label);
}

/** Opens the picker as above and picks the one row `label`. */
export async function pickedContainer(label: string): Promise<void> {
  await openedPicker();
  await chosenRow(label);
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
): Promise<string> {
  return attachedAfter(() => pickedContainer(`/${name}`), known);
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
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; window ${attached}, the open windows ${JSON.stringify(openWindowNames())}`,
      {cause: caught},
    );
  }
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
  ].join('; ');
}

/** Runs `attach`, which starts an attach from window `local`, and gives the new window once it is attached. */
export async function attachedAfter(
  attach: () => Promise<void>,
  before: readonly string[] = openWindowNames(),
): Promise<string> {
  const mark = containersLog().length;
  const recorded = recordLines().length;
  const pagesBefore = await pageAddresses();
  const openAtStart = openWindowNames();
  function opened(): string[] {
    return newlyOpenWindows(openWindowNames(), before, openAtStart);
  }
  await attach();
  try {
    await waitFor(
      'a new window',
      () => Promise.resolve(opened().length > 0),
      120_000,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${await missingWindowFacts(before, pagesBefore.length, recorded, mark).catch((reading: unknown) => `its facts could not be read: ${String(reading)}`)}`,
      {cause: caught},
    );
  }
  const [attached = ''] = opened();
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
 * to connect as an attached container, remembers its page and gives its name. A window that opens the folder of a window
 * closed earlier has that window's name again, so it is told by being open and not by being new.
 */
export async function attachedWindowOpening(
  name: string,
  open: readonly string[],
): Promise<string> {
  await pickedContainer(`/${name}`);
  let attached = '';
  await waitFor(
    'a window to open',
    () => {
      attached = openWindowNames().find(each => !open.includes(each)) ?? '';
      return Promise.resolve(attached !== '');
    },
    120_000,
  );
  await waitFor(
    'the window to connect as an attached container',
    async () =>
      (await windowState(attached)).remoteName === 'attached-container',
    240_000,
  );
  await rememberPage(attached);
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
 * is closed once its agent has activated, so that the next row does not open its folder in it.
 */
export async function closedWindowsBut(
  known: readonly string[],
): Promise<void> {
  await waitFor(
    'the rows’ windows to close',
    async () => {
      for (const name of openWindowNames().filter(
        each => !known.includes(each),
      )) {
        await closeWindow(name).catch(() => undefined);
      }
      return openWindowNames().every(name => known.includes(name));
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
