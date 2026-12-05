/**
 * @fileoverview The developer command Test Connection (card #4289, F-1202) in a window connected to a dev container: where
 * the palette lists it, what a run shows and writes, what it leaves in Docker, what a paused container makes of it, the
 * user its container shell runs as, and a run whose container exec is held back. The rows run the command by its id
 * (what a key binding does) or from the Command Palette, as each criterion says.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reopenInContainer,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {indicatorMenu} from '../windows/authoring-support.ts';
import {docker, dockerWrapper} from '../windows/dev-containers-view.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  notificationCentre,
  notifications,
  paletteFocus,
  paletteRows,
  paletteRun,
  quickPickOf,
  rememberPage,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';

/** The command and its title in the Command Palette. */
const COMMAND = 'remote-containers.testConnection';
const TITLE = 'Dev Containers Developer: Test Connection';

/** The first local window of the launch. */
const LOCAL = 'local';

/** The words of the log's summary lines: `Roundtrip <n> to container|host took <m> ms`. */
const SUMMARY = /^Roundtrip (\d+) to (container|host) took \d+ ms$/u;

/** The folders the rows keep their calls in, and the file whose presence holds a container exec back. */
function runFile(name: string): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), name);
}

/** The targets of the summary lines among `lines`, in order. */
function targetsOf(lines: readonly string[]): string[] {
  return lines.flatMap(line => SUMMARY.exec(line)?.[2] ?? []);
}

/** What the window shows, besides its log: its title, the toasts and the centre's notifications, a dialog, a quick pick. */
async function shownIn(window: string): Promise<unknown> {
  return {
    title: await windowTitle(window),
    toasts: await notifications(window),
    centre: await notificationCentre(window),
    dialog: await dialogOf(window),
    quickPick: await quickPickOf(window),
  };
}

/** What Docker holds that a run of the command must leave as it is: containers, volumes, networks and images. */
async function dockerObjects(): Promise<string[]> {
  const listings = [
    await docker('ps', '--all', '--format', '{{.ID}} {{.Image}} {{.Names}}'),
    await docker('volume', 'ls', '--quiet'),
    await docker('network', 'ls', '--format', '{{.ID}} {{.Name}}'),
    await docker('images', '--quiet'),
  ];
  // Docker lists images and networks in no fixed order: a run is compared by what it holds.
  return listings.map(listing => listing.split('\n').sort().join('\n'));
}

/** The run's dev container image with a user `user` and the image metadata that sets it as the remote user. */
async function imageWithRemoteUser(user: string): Promise<string> {
  const imageTag = `remote-oss-c1202-user:${variable('HARNESS_RUN_ID')}`;
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c1202-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
      `RUN adduser -D -s /bin/sh ${user}`,
      `LABEL devcontainer.metadata='[{"remoteUser":"${user}"}]'`,
      '',
    ].join('\n'),
  );
  await docker('build', '--tag', imageTag, ...runLabelArguments(), context);
  return imageTag;
}

describe('the developer command Test Connection in a dev container window (card #4289, F-1202)', function () {
  this.timeout(600_000);

  /** The file the recording wrapper lists each docker call in, and the file that holds a container exec back. */
  const calls = runFile('c1202-calls');
  const hold = runFile('c1202-hold');
  let wrapper = '';
  let window = '';
  let containerId = '';
  const folders: string[] = [];

  /** The calls the wrapper recorded, one a line. */
  function recorded(): string[] {
    try {
      return readFileSync(calls, 'utf8')
        .split('\n')
        .filter(line => line !== '');
    } catch {
      return [];
    }
  }

  /** Opens a dev container window on a folder named `name` with `configuration`, and gives the window and the container. */
  async function connectedOn(
    name: string,
    configuration: Readonly<Record<string, unknown>> = {},
  ): Promise<{window: string; containerId: string; folder: string}> {
    const folder = devContainerFolder(name, {name, ...configuration});
    folders.push(folder);
    const opened = await openFolderWindow(folder);
    await reopenInContainer(opened);
    const [found = ''] = await devContainersOf(folder);
    return {window: opened, containerId: found, folder};
  }

  before(async () => {
    await rememberPage(LOCAL);
    // Every docker call is recorded, and a container exec ending in `sh` waits while the hold file exists.
    wrapper = dockerWrapper(
      'c1202-docker',
      `printf '%s\\n' "$*" >>'${calls}'
if [ -e '${hold}' ] && [ "$1" = exec ]; then
  for LAST in "$@"; do :; done
  if [ "$LAST" = sh ]; then
    while [ -e '${hold}' ]; do sleep 1; done
  fi
fi`,
    );
    await setUserSetting('dev.containers.dockerPath', wrapper);
    ({window, containerId} = await connectedOn('c1202'));
  });

  after(async () => {
    try {
      unlinkSync(hold);
    } catch {
      // The hold is not there once a row has released it.
    }
    await setUserSetting('dev.containers.dockerPath', undefined);
    for (const folder of folders) {
      await removeContainers(folder);
    }
  });

  it('F-1202 AC-1 (c1202-palette): the command is listed first and focused when the palette is filtered by Test Connection', async () => {
    const {labels, focused} = await paletteFocus(window, 'Test Connection');
    deepStrictEqual([labels[0], focused], [TITLE, TITLE]);
  });

  it('F-1202 AC-3 (c1202-local-palette): a local window, one with a dev container configuration not opened included, lists no Test Connection and nothing under Dev Containers Developer', async () => {
    const folder = devContainerFolder('c1202-local', {name: 'c1202-local'});
    folders.push(folder);
    const opened = await openFolderWindow(folder);
    try {
      const rows = [
        await paletteRows(LOCAL, 'Test Connection'),
        await paletteRows(LOCAL, 'Dev Containers Developer'),
        await paletteRows(opened, 'Test Connection'),
        await paletteRows(opened, 'Dev Containers Developer'),
      ].map(listed => listed.filter(label => label.includes(TITLE)));
      deepStrictEqual(rows, [[], [], [], []]);
    } finally {
      await closeWindow(opened);
    }
  });

  it('F-1202 AC-6 (c1202-indicator): the remote indicator menu of the window does not hold Test Connection', async () => {
    const items = await indicatorMenu(window);
    deepStrictEqual(
      items.filter(label => label.includes('Test Connection')),
      [],
    );
  });

  it('F-1202 AC-4, AC-5, AC-9 (c1202-run): a run changes nothing the window shows and nothing in Docker, logs three round trips to the container and three to the host, and a second run appends the same six', async () => {
    const before = {
      shown: await shownIn(window),
      docker: await dockerObjects(),
    };
    const firstMark = containersLog().length;
    await inWindow(window, COMMAND);
    const first = containersLog().slice(firstMark);
    const secondMark = containersLog().length;
    await inWindow(window, COMMAND);
    const second = containersLog().slice(secondMark);
    // Time for a late dialog, notification or title change to show.
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      {
        shown: await shownIn(window),
        docker: await dockerObjects(),
        first: targetsOf(first),
        second: targetsOf(second),
        total: targetsOf(containersLog().slice(firstMark)),
      },
      {
        shown: before.shown,
        docker: before.docker,
        first: ['container', 'container', 'container', 'host', 'host', 'host'],
        second: ['container', 'container', 'container', 'host', 'host', 'host'],
        total: [
          ...Array<string>(3).fill('container'),
          ...Array<string>(3).fill('host'),
          ...Array<string>(3).fill('container'),
          ...Array<string>(3).fill('host'),
        ],
      },
    );
  });

  it('F-1202 AC-12 (c1202-not-connected-part): in a local window, empty or with a folder, the command by its id logs Not connected. and nothing else, twice, and creates nothing in Docker', async () => {
    const folder = devContainerFolder('c1202-folder', {name: 'c1202-folder'});
    folders.push(folder);
    const opened = await openFolderWindow(folder);
    try {
      const before = await dockerObjects();
      const results: string[][] = [];
      for (const target of [LOCAL, opened, LOCAL, opened]) {
        const mark = containersLog().length;
        await inWindow(target, COMMAND);
        results.push(
          containersLog()
            .slice(mark)
            .filter(line => line !== ''),
        );
      }
      await new Promise(resolve => setTimeout(resolve, 3000));
      // The folder window's own toast of a folder with a configuration comes and goes; the runs add no other, no
      // dialog and no quick pick.
      const shown = [await shownIn(LOCAL), await shownIn(opened)] as Array<{
        dialog: unknown;
        quickPick: unknown;
        toasts: string[];
        centre: string[];
      }>;
      deepStrictEqual(
        {
          results,
          dialogs: shown.map(each => [each.dialog, each.quickPick]),
          strangers: shown.flatMap(each =>
            [...each.toasts, ...each.centre].filter(
              text =>
                !text.startsWith(
                  'Folder contains a Dev Container configuration',
                ),
            ),
          ),
          docker: await dockerObjects(),
        },
        {
          results: Array.from({length: 4}, () => ['Not connected.']),
          dialogs: [
            [undefined, undefined],
            [undefined, undefined],
          ],
          strangers: [],
          docker: before,
        },
      );
    } finally {
      await closeWindow(opened);
    }
  });

  it('F-1202 AC-7, AC-8 (c1202-paused): with the container paused the palette run ends in core’s modal error naming Docker’s text and a single OK, and once it is unpaused the next run completes with no dialog', async () => {
    let dialog: Awaited<ReturnType<typeof waitForDialog>> | undefined;
    const fullId = await docker('inspect', '--format', '{{.Id}}', containerId);
    await docker('pause', containerId);
    try {
      void paletteRun(window, 'Test Connection').catch(() => undefined);
      dialog = await waitForDialog(window, 60_000);
      await answerDialog(window, 'OK');
    } finally {
      await docker('unpause', containerId);
    }
    const mark = containersLog().length;
    await inWindow(window, COMMAND);
    deepStrictEqual(
      {
        message: dialog.message,
        names: dialog.details.includes(
          `Error response from daemon: Container ${fullId} is paused, unpause the container before exec`,
        ),
        buttons: dialog.buttons,
        after: await dialogOf(window),
        rerun: targetsOf(containersLog().slice(mark)).length,
      },
      {
        message: `Command '${TITLE}' resulted in an error`,
        names: true,
        buttons: ['OK'],
        after: undefined,
        rerun: 6,
      },
    );
  });

  it('F-1202 AC-16 (c1202-user): the container shell opens as the user the window resolved: the image’s remote user by default, root when the configuration says so', async () => {
    const users: string[] = [];
    const expected: string[] = [];
    const image = await imageWithRemoteUser('vscode');
    for (const [name, configuration] of [
      ['c1202-user', {image}],
      ['c1202-root', {image, remoteUser: 'root'}],
    ] as const) {
      const connected = await connectedOn(name, configuration);
      const mark = recorded().length;
      try {
        await inWindow(connected.window, COMMAND);
        const call = recorded()
          .slice(mark)
          .find(
            line => line.startsWith('exec -i --user ') && line.endsWith(' sh'),
          );
        users.push(call?.split(' ')[3] ?? '');
        expected.push(
          'remoteUser' in configuration
            ? 'root'
            : await docker(
                'inspect',
                '--format',
                '{{index .Config.Labels "devcontainer.metadata"}}',
                connected.containerId,
              ).then(metadata => {
                const entries = JSON.parse(metadata) as Array<{
                  remoteUser?: string;
                }>;
                return (
                  entries.map(entry => entry.remoteUser).findLast(Boolean) ??
                  'root'
                );
              }),
        );
      } finally {
        await closeWindow(connected.window);
        await removeContainers(connected.folder);
      }
    }
    deepStrictEqual([users, users[0] !== 'root'], [expected, true]);
  });

  it('F-1202 AC-19 (c1202-held): while the container exec is held back no dialog or notification shows for 60 s, the palette and other commands keep working, a second run does not break the first, and once the exec is released both runs complete', async () => {
    writeFileSync(hold, '');
    const mark = containersLog().length;
    void inWindow(window, COMMAND).catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 5000));
    void inWindow(window, COMMAND).catch(() => undefined);
    const quiet: unknown[] = [];
    for (let second = 0; second < 66; second += 6) {
      quiet.push(await shownIn(window));
      await new Promise(resolve => setTimeout(resolve, 6000));
    }
    const palette = (await paletteRows(window, 'Test Connection')).includes(
      TITLE,
    );
    const during = targetsOf(containersLog().slice(mark));
    unlinkSync(hold);
    await waitFor(
      'both runs to log their six round trips',
      () =>
        Promise.resolve(targetsOf(containersLog().slice(mark)).length >= 12),
      120_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      {
        quiet: quiet.every(
          reading =>
            (reading as {dialog: unknown}).dialog === undefined &&
            (reading as {toasts: string[]}).toasts.length === 0,
        ),
        palette,
        during,
        done: targetsOf(containersLog().slice(mark)).length,
        after: await dialogOf(window),
      },
      {quiet: true, palette: true, during: [], done: 12, after: undefined},
    );
  });
});
