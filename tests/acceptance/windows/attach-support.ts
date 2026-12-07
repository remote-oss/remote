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
  editorProduct,
  inWindow,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  closeWindow,
  inWindow,
  openWindowNames,
  reloadWindow,
  windowNames,
  windowEvents,
  windowState,
} from './harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  editorTabNames,
  notificationCentre,
  pageAddresses,
  quickPickRows,
  rememberPage,
  rememberPageAt,
  statusItem,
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

/** Starts a container `name` of the group, doing nothing, with the labels `labels` and the environment `environment` (both as `name=value`) besides; gives its full id. */
export async function started(
  name: string,
  group: string,
  image = variable('HARNESS_DEVCONTAINER_IMAGE'),
  labels: readonly string[] = [],
  envs: readonly string[] = [],
): Promise<string> {
  return docker(
    'run',
    '-d',
    '--name',
    name,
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
  await chooseQuickPickRow('local', label);
}

/** Opens the picker as above and picks the one row `label`. */
export async function pickedContainer(label: string): Promise<void> {
  await openedPicker();
  await chooseQuickPickRow('local', label);
}

/**
 * Picks the container `name` in the attach picker, waits for the new window that attaches to it (none of `before`),
 * remembers its page, and gives its name.
 */
export async function attachedWindow(
  name: string,
  before: readonly string[],
): Promise<string> {
  const pagesBefore = await pageAddresses();
  await pickedContainer(`/${name}`);
  await waitFor(
    'a new window',
    () => Promise.resolve(windowNames().length > before.length),
    120_000,
  );
  const [attached = ''] = windowNames().filter(each => !before.includes(each));
  await waitFor(
    'the new window to connect as an attached container',
    async () =>
      (await windowState(attached)).remoteName === 'attached-container',
    240_000,
  );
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
  const pagesBefore = await pageAddresses();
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
