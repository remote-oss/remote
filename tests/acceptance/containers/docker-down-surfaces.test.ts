import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {existsSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  answerDialog,
  dialogOf,
  notificationButtons,
  notificationCentre,
  terminalFocused,
  terminalText,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  terminalNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {type DockerStandIn, standInDocker} from '../windows/docker-stand-in.ts';
import {sampling} from '../windows/sampling.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';

const execFileAsync = promisify(execFile);

const STARTING = 'Starting Docker';
const READING = 'Reading Dev Container Configuration';
const ENGINE_ERROR = 'Docker returned an error.';

/** The start of the notification that says the folder holds a configuration. */
const NOTICE_START = 'Folder contains a Dev Container configuration file.';

/** The line the stand-in's failing version query prints. */
const ENGINE_LINE = 'failed to connect to the docker API';

/** Whether the terminal's `text` holds `line`, though the terminal's width breaks a long line into rows anywhere. */
function holdsLine(text: string, line: string): boolean {
  return text.replaceAll(/\s/g, '').includes(line.replaceAll(/\s/g, ''));
}

/** What the engine holds, what the folder holds and what the extension's global storage holds, as a row reads them to see that nothing changed. */
interface Surfaces {
  containers: string[];
  images: string[];
  volumes: string[];
  networks: string[];
  tree: string[];
  storage: string[];
}

/** The lines `docker` prints for `parameters`, sorted. */
async function engineLines(...parameters: string[]): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', parameters);
  return stdout
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The folder of the extension's global storage in the run's user data. */
const GLOBAL_STORAGE = path.join(
  variable('HARNESS_USER_DATA'),
  'User',
  'globalStorage',
  'remote-oss.remote-containers',
);

/**
 * What the extension writes to its global storage whenever a command starts, with the daemon up or down: the CLI's
 * compile cache, and the shutdown helper's registry and log (athena's ruling on card #5567, F-0202 AC-14). Any other
 * name in the storage fails the row.
 */
const BOOKKEEPING = [
  /^cli-compile-cache(\/|$)/,
  /^instance-registry(\/remote-containers\.shutdown(\/.*)?)?$/,
  /^shutdown-helper\.log$/,
];

/** The path, size and modification time of everything below `folder` that `leftOut` does not name; none when the folder is not there. */
function treeOf(folder: string, leftOut: readonly RegExp[] = []): string[] {
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder, {recursive: true, encoding: 'utf8'})
    .filter(entry => !leftOut.some(pattern => pattern.test(entry)))
    .sort()
    .map(entry => {
      const stat = statSync(path.join(folder, entry));
      return `${entry} ${String(stat.size)} ${String(stat.mtimeMs)}`;
    });
}

/** What the real engine holds, and `folder`'s files. */
async function surfacesOf(folder: string): Promise<Surfaces> {
  return {
    containers: await engineLines('ps', '-aq', '--no-trunc'),
    images: await engineLines('images', '-q', '--no-trunc'),
    volumes: await engineLines('volume', 'ls', '-q'),
    networks: await engineLines('network', 'ls', '-q'),
    tree: treeOf(folder),
    storage: treeOf(GLOBAL_STORAGE, BOOKKEEPING),
  };
}

/** The text and buttons of the folder notification of window `name`, once it shows. */
async function folderNotice(
  name: string,
): Promise<{text: string | undefined; buttons: string[]}> {
  await waitFor(
    'the folder notification',
    async () =>
      (await notificationCentre(name)).some(text =>
        text.startsWith(NOTICE_START),
      ),
    60_000,
  );
  return {
    text: (await notificationCentre(name)).find(text =>
      text.startsWith(NOTICE_START),
    ),
    buttons: await notificationButtons(name, NOTICE_START),
  };
}

describe('What a daemon that is down leaves alone (card #5567, F-0202)', function () {
  this.timeout(600_000);

  let docker: DockerStandIn;

  beforeEach(async () => {
    docker = standInDocker('down-surfaces');
    docker.steer({});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    docker.remove();
  });

  it('F-0202 AC-4 (c5567-show-log): Show Log on the dialog closes it and shows the Dev Containers terminal tab with the check’s log, with no reload', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5567-show-log', {
      name: 'C5567 Show Log',
    });
    const name = await openFolderWindow(folder);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    await waitForDialog(name);
    const before = activations(name);
    await answerDialog(name, 'Show Log');
    await running.catch(() => undefined);
    await waitFor(
      'the Dev Containers terminal focused',
      async () =>
        (await terminalNames(name)).includes('Dev Containers') &&
        (await terminalFocused(name)),
      30_000,
    );
    // The row below reads whether the line came; a wait that ends without it leaves the read to say so.
    await waitFor(
      'the check’s log in the terminal',
      async () => holdsLine(await terminalText(name), ENGINE_LINE),
      10_000,
    ).catch(() => undefined);
    const terminal = await terminalText(name);
    deepStrictEqual(
      {
        terminals: await terminalNames(name),
        focused: await terminalFocused(name),
        logged: holdsLine(terminal, ENGINE_LINE) ? true : terminal,
        dialog: await dialogOf(name),
        reloaded: activations(name) !== before,
      },
      {
        terminals: ['Dev Containers'],
        focused: true,
        logged: true,
        dialog: undefined,
        reloaded: false,
      },
    );
    await closeWindow(name);
  });

  it('F-0202 AC-14 (c5567-nothing-touched): a failing fresh-open check and a failing resolve-time check create, change and remove no container, image, volume or network and write no file of the folder', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('c5567-untouched', {
      name: 'C5567 Untouched',
    });
    try {
      const name = await openFolderWindow(folder);
      const before = await surfacesOf(folder);
      docker.steer({down: ''});
      const fresh = inWindow(name, 'remote-containers.reopenInContainer');
      fresh.catch(() => undefined);
      await waitForDialog(name);
      await answerDialog(name, 'Cancel');
      await fresh.catch(() => undefined);
      const afterFresh = await surfacesOf(folder);
      docker.steer({'down-resolve': ''});
      const resolving = inWindow(name, 'remote-containers.reopenInContainer');
      resolving.catch(() => undefined);
      await waitForDialog(name, 300_000);
      await closeWindow(name);
      deepStrictEqual(
        {afterFresh, afterResolve: await surfacesOf(folder)},
        {afterFresh: before, afterResolve: before},
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0202 AC-17 (c5567-quick-fail): a check that fails at once shows its dialog with no Starting Docker or Reading Dev Container Configuration notification before it', async function () {
    skipUntilEngineFakes(this);
    docker.steer({down: ''});
    const folder = devContainerFolder('c5567-quick', {name: 'C5567 Quick'});
    const name = await openFolderWindow(folder);
    const sampler = sampling(name);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name);
    const samples = await sampler.stop();
    await answerDialog(name, 'Cancel');
    await running.catch(() => undefined);
    deepStrictEqual(
      {
        progress: samples
          .flatMap(sample => sample.toasts.map(toast => toast.message))
          .filter(
            text => text.startsWith(STARTING) || text.startsWith(READING),
          ),
        dialog: dialog.message,
      },
      {progress: [], dialog: ENGINE_ERROR},
    );
    await closeWindow(name);
  });

  it('F-0202 AC-20 (c5567-folder-notification): the notification of a trusted folder with a configuration is the same with the daemon down as with a healthy one, and no dialog shows', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('c5567-notice', {name: 'C5567 Notice'});
    const readings: Array<{
      text: string | undefined;
      buttons: string[];
      dialog: string | undefined;
    }> = [];
    for (const files of [{}, {down: ''}]) {
      docker.steer(files);
      const name = await openFolderWindow(folder);
      const notice = await folderNotice(name);
      readings.push({
        ...notice,
        dialog: (await dialogOf(name))?.message,
      });
      await closeWindow(name);
    }
    const [healthy] = readings;
    deepStrictEqual(readings, [
      {...healthy, dialog: undefined},
      {...healthy, dialog: undefined},
    ]);
  });
});
