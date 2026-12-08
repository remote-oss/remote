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
  containersLog,
  containersLogSince,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
  closeWindow,
  inWindow,
  openWindowNames,
  windowState,
} from './harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  pressEscape,
  pageAddresses,
  quickPickRows,
  rememberPage,
  rememberPageAt,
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

/** Runs `attach`, which starts an attach from window `local`, and gives the new window once it is attached. */
export async function attachedAfter(
  attach: () => Promise<void>,
  before: readonly string[] = openWindowNames(),
): Promise<string> {
  const mark = containersLog().length;
  const pagesBefore = await pageAddresses();
  await attach();
  await waitFor(
    'a new window',
    () =>
      Promise.resolve(openWindowNames().some(each => !before.includes(each))),
    120_000,
  );
  const [attached = ''] = openWindowNames().filter(
    each => !before.includes(each),
  );
  // The window's remote name is known when it opens; its connection is made when the log says how long it took.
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

/** The folder of the image files in the extension's global storage. */
function imageFolder(): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    'imageConfigs',
  );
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
  const window = await attachedWindow(name);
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

/** The value of the setting `key` that the machine settings of the container `name` hold once they hold it. */
export async function machineSettingOf(
  name: string,
  key: string,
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
      return text.includes(key);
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
