/**
 * @fileoverview Explore a Volume in a Dev Container (card containers-155, part B): a volume is opened in the shared
 * Alpine definition, found again by its labels, untrusted, and left stopped when its window goes. Rows are prefixed
 * `c155-`.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {chmodSync, mkdirSync, writeFileSync} from 'node:fs';
import {promisify} from 'node:util';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  editorProduct,
  hexOf,
  inWindow,
  isOpen,
  isTrusted,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {docker, stateOf} from '../windows/dev-containers-view.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  detailedQuickPickRows,
  dialogOf,
  hasStatusItem,
  notificationProgress,
  pageText,
  statusBarText,
  windowTitle,
  inputBoxOf,
  notifications,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** The window of an explored volume is named after the folder `/volume`. */
const WINDOW = 'volume';

/** The address of the window that explores the volume `volumeName`, as the command or a link opens it. */
function exploreUri(volumeName: string): string {
  return `vscode-remote://dev-container+${hexOf({
    repositoryPath: '',
    volumeName,
    folder: 'volume',
    inspectVolume: true,
  })}/volume`;
}

/** The ids of the containers that carry the label `vsch.local.volume=<volumeName>`, stopped or not. */
async function explorersOf(volumeName: string): Promise<string[]> {
  const output = await docker(
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    '--filter',
    `label=vsch.local.volume=${volumeName}`,
  );
  return output === '' ? [] : output.split('\n');
}

/** Opens the explore window of `volumeName` and waits until it is connected. */
async function explored(volumeName: string): Promise<void> {
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    exploreUri(volumeName),
  );
  await connectedToContainer(WINDOW, 900_000);
}

describe('Explore a Volume in a Dev Container (card containers-155)', function () {
  this.timeout(1_800_000);
  const volumes: string[] = [];

  afterEach(async () => {
    await closeWindow(WINDOW).catch(() => undefined);
    for (const name of volumes.splice(0)) {
      for (const container of await explorersOf(name)) {
        await docker('rm', '-f', container).catch(() => undefined);
      }
      await docker('volume', 'rm', '-f', name).catch(() => undefined);
    }
  });

  it('F-0705 AC-8, AC-11, AC-12, AC-17, AC-29 (c155-explore): a plain volume opens as root with the volume at /volume and no Docker socket, in Restricted Mode, the same volume again runs the same container, and another volume gets its own', async () => {
    const first = runScopedName('c155-first');
    const second = runScopedName('c155-second');
    volumes.push(first, second);
    await docker('volume', 'create', first);
    await docker('volume', 'create', second);
    await explored(first);
    const [container] = await explorersOf(first);
    const inspected = JSON.parse(
      await docker('inspect', container ?? '', '--format', '{{json .}}'),
    ) as {
      Config: {Labels: Record<string, string>};
      Mounts: Array<{Type: string; Name?: string; Destination: string}>;
    };
    const trusted = await isTrusted(WINDOW);
    const metadata = JSON.parse(
      inspected.Config.Labels['devcontainer.metadata'] ?? '[]',
    ) as Array<{remoteUser?: string}>;
    await closeWindow(WINDOW);
    await explored(first);
    const again = await explorersOf(first);
    await closeWindow(WINDOW);
    await explored(second);
    deepStrictEqual(
      {
        mounts: inspected.Mounts.filter(
          mount => mount.Destination === '/volume',
        ).map(mount => [mount.Type, mount.Name]),
        cache: inspected.Mounts.filter(
          mount => mount.Destination === '/vscode',
        ).map(mount => [mount.Type, mount.Name]),
        socket: inspected.Mounts.some(mount =>
          mount.Destination.includes('docker.sock'),
        ),
        remoteUser: metadata.at(-1)?.remoteUser,
        trusted,
        again: again.length === 1 && again[0] === container,
        other: (await explorersOf(second)).length,
      },
      {
        mounts: [['volume', first]],
        cache: [['volume', 'vscode']],
        socket: false,
        remoteUser: 'root',
        trusted: false,
        again: true,
        other: 1,
      },
    );
  });

  it('F-0705 AC-13, AC-32 (c155-stop): when the window goes the container stops within about 30 s and is not removed', async () => {
    const name = runScopedName('c155-stop');
    volumes.push(name);
    await docker('volume', 'create', name);
    await explored(name);
    const [container] = await explorersOf(name);
    await closeWindow(WINDOW);
    await waitFor(
      'the explore container to exit',
      async () => (await stateOf(container ?? '')) === 'exited',
      60_000,
    );
    deepStrictEqual(await stateOf(container ?? ''), 'exited');
  });

  it('F-0705 AC-8b (c155-vscode): exploring the vscode volume itself mounts it at /volume and at /vscode', async () => {
    await docker('volume', 'create', 'vscode');
    try {
      await explored('vscode');
      const [container] = await explorersOf('vscode');
      const mounts = JSON.parse(
        await docker(
          'inspect',
          container ?? '',
          '--format',
          '{{json .Mounts}}',
        ),
      ) as Array<{Type: string; Name?: string; Destination: string}>;
      deepStrictEqual(
        mounts
          .filter(mount => ['/volume', '/vscode'].includes(mount.Destination))
          .map(mount => [mount.Destination, mount.Type, mount.Name])
          .sort(),
        [
          ['/volume', 'volume', 'vscode'],
          ['/vscode', 'volume', 'vscode'],
        ],
      );
    } finally {
      await closeWindow(WINDOW).catch(() => undefined);
      for (const container of await explorersOf('vscode')) {
        await docker('rm', '-f', container).catch(() => undefined);
      }
    }
  });
});

const execFileAsync = promisify(execFile);

/** The command of the picker, and its placeholder. */
const EXPLORE = 'remote-containers.inspectVolume';
const PLACEHOLDER = 'Select the volume to inspect with Visual Studio Code';

/** The names of every volume of the daemon, as Docker lists them. */
async function volumeNames(): Promise<string[]> {
  const output = await docker('volume', 'ls', '-q');
  return output === '' ? [] : output.split('\n');
}

/** The windows there are besides the local one, whose agent reports once a command has reached it. */
function otherWindows(): string[] {
  return windowNames().filter(name => name !== 'local');
}

/** Opens the picker in the local window and waits until it lists its rows. */
async function openPicker(window = 'local') {
  await startInWindow(window, EXPLORE);
  return waitForQuickPick(window, 60_000);
}

describe('the picker of Explore a Volume in a Dev Container (card containers-155, part C)', function () {
  this.timeout(600_000);
  const volumes: string[] = [];

  afterEach(async () => {
    await setUserSetting(
      'remote.serverDownloadBaseUrl',
      `${variable('HARNESS_DOWNLOADS_LOCAL')}/ok`,
    );
    await pressEscape('local').catch(() => undefined);
    for (const name of volumes.splice(0)) {
      await docker('volume', 'rm', '-f', name).catch(() => undefined);
    }
  });

  it('F-0705 AC-1, AC-2, AC-4 (c155-picker): the picker has the placeholder and no title, lists every volume as a folder icon and its name with the date it was created, sorted with digit runs by value and other characters by code, the first focused and no entry to create a volume, and Escape closes it with no window or container made', async () => {
    const scope = runScopedName('c155-pick');
    const names = ['vol-10', 'vol-2', 'A', 'a', 'b-x', 'b.x', 'b_x'].map(
      each => `${scope}-${each}`,
    );
    for (const name of names) {
      await docker('volume', 'create', name);
      volumes.push(name);
    }
    const windows = otherWindows();
    await openPicker();
    const facts = await quickPickFacts('local');
    const inputBox = await inputBoxOf('local');
    const rows = await detailedQuickPickRows('local');
    await pressEscape('local');
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    const ours = rows.filter(entry => entry.label.trim().startsWith(scope));
    const created = await Promise.all(
      names.map(async name => [
        name,
        await docker('volume', 'inspect', '-f', '{{.CreatedAt}}', name),
      ]),
    );
    deepStrictEqual(
      [
        [facts?.placeholder, inputBox?.title],
        rows.map(entry => entry.label.trim()).sort(),
        ours.map(entry => entry.label.trim().slice(scope.length + 1)),
        ours.map(entry => entry.icons.includes('codicon-folder')),
        ours.map(entry => entry.description),
        rows.map(entry => entry.focused),
        rows.some(entry => /create/i.test(entry.label)),
        await quickPickOf('local'),
        otherWindows(),
      ],
      [
        [PLACEHOLDER, ''],
        (await volumeNames()).sort(),
        ['A', 'a', 'b-x', 'b.x', 'b_x', 'vol-2', 'vol-10'],
        ours.map(() => true),
        ['A', 'a', 'b-x', 'b.x', 'b_x', 'vol-2', 'vol-10'].map(each => {
          const date = created.find(
            ([name]) => name === `${scope}-${each}`,
          )?.[1];
          return `created at ${new Date(date ?? '').toDateString()}`;
        }),
        rows.map((unused, index) => index === 0),
        false,
        undefined,
        windows,
      ],
    );
  });

  it('F-0705 AC-3 (c155-empty): with no volume the picker opens with the same placeholder and no entry, and no message or dialog follows', async () => {
    await docker('volume', 'prune', '-a', '-f');
    const left = await volumeNames();
    if (left.length > 0) {
      throw new Error(
        `volumes the daemon still holds, in use: ${left.join(', ')}`,
      );
    }
    await startInWindow('local', EXPLORE);
    await waitFor(
      'the empty picker',
      async () => (await quickPickOf('local'))?.placeholder === PLACEHOLDER,
      60_000,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      [
        await quickPickOf('local'),
        await notifications('local'),
        await dialogOf('local'),
      ],
      [{placeholder: PLACEHOLDER, items: []}, [], undefined],
    );
  });

  it('F-0705 AC-33 (c155-focus-out): the picker closes when focus moves to the editor, with no container created and no window changed', async () => {
    const name = runScopedName('c155-blur');
    await docker('volume', 'create', name);
    volumes.push(name);
    const windows = otherWindows();
    await openPicker();
    void inWindow('local', 'workbench.action.focusFirstEditorGroup').catch(
      () => undefined,
    );
    await waitFor(
      'the picker to close',
      async () => (await quickPickOf('local')) === undefined,
      30_000,
    );
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      [
        otherWindows(),
        await docker(
          'ps',
          '-a',
          '-q',
          '--filter',
          `label=vsch.local.volume=${name}`,
        ),
      ],
      [windows, ''],
    );
  });

  /** Writes the program `name` of the run, a shell script of `lines`, and gives its path. */
  function scriptOf(name: string, lines: readonly string[]): string {
    const file = path.join(variable('HARNESS_RUN_FOLDER'), name);
    writeFileSync(file, `#!/bin/sh\n${lines.join('\n')}\n`);
    chmodSync(file, 0o755);
    return file;
  }

  it('F-0705 AC-16 (c155-daemon-down): with the Docker daemon unreachable in a local window the command shows F-0202’s dialog and nothing of its own, and Cancel leaves no picker, notification or window', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const windows = otherWindows();
    await setUserSetting(
      'dev.containers.dockerPath',
      scriptOf('c155-daemon-down', [
        "echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?' >&2",
        'exit 1',
      ]),
    );
    try {
      await startInWindow('local', EXPLORE);
      const dialog = await waitForDialog('local', 60_000);
      const facts = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons].sort(),
      };
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          facts,
          await quickPickOf('local'),
          await notifications('local'),
          await dialogOf('local'),
          otherWindows(),
        ],
        [
          {
            message: 'Docker returned an error.',
            details: 'Make sure the Docker daemon is running.',
            buttons: ['Cancel', 'Show Log'],
          },
          undefined,
          [],
          undefined,
          windows,
        ],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0705 AC-36 (c155-slow-listing): with a daemon that takes 10 s to list its volumes no picker, notification or dialog shows until the listing is in, an Escape pressed meanwhile does not prevent it, and then the filled picker appears', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const name = runScopedName('c155-slow');
    await docker('volume', 'create', name);
    volumes.push(name);
    await setUserSetting(
      'dev.containers.dockerPath',
      scriptOf('c155-slow-listing', [
        'if [ "$1" = volume ]; then sleep 10; fi',
        'exec docker "$@"',
      ]),
    );
    try {
      await startInWindow('local', EXPLORE);
      const waiting: unknown[] = [];
      for (let reading = 0; reading < 3; reading += 1) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        waiting.push([
          await quickPickOf('local'),
          await notifications('local'),
          await dialogOf('local'),
        ]);
      }
      await pressEscape('local');
      const picker = await waitForQuickPick('local', 60_000);
      deepStrictEqual(
        [
          waiting,
          picker.placeholder,
          picker.items.some(label => label.trim() === name),
        ],
        [
          [
            [undefined, [], undefined],
            [undefined, [], undefined],
            [undefined, [], undefined],
          ],
          PLACEHOLDER,
          true,
        ],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0705 AC-5, AC-6, AC-7b (c155-connect): a volume picked reconnects the same window, which at once shows the title of the volume and Connecting to Dev Container with indeterminate progress, then Installing server with determinate progress, and ends with Inspect Volume in the title and the status bar, Restricted Mode with its banner, and no notification', async () => {
    const name = runScopedName('c155-connect');
    await docker('volume', 'create', name);
    volumes.push(name);
    // A connect installs a server only on a miss in the shared vscode volume, and installs it slowly from the run's slow host.
    await execFileAsync('docker', [
      'run',
      '--rm',
      '-v',
      'vscode:/vscode',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sh',
      '-c',
      `rm -rf /vscode/*/bin/*/${editorProduct().commit}`,
    ]);
    const downloads = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-slow');
    mkdirSync(downloads, {recursive: true});
    await setUserSetting('remote.serverDownloadFolder', downloads);
    await setUserSetting(
      'remote.serverDownloadBaseUrl',
      `${variable('HARNESS_DOWNLOADS_LOCAL')}/slow`,
    );
    // The pick reuses the window that ran the command, so the row runs it in a folder window of its own.
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c155-trigger');
    mkdirSync(folder, {recursive: true});
    const trigger = await openFolderWindow(folder);
    await openPicker(trigger);
    await chooseQuickPickRow(trigger, ` ${name}`);
    await waitFor(
      'the explore window',
      () => Promise.resolve(isOpen(WINDOW)),
      120_000,
    );
    const titles: string[] = [];
    const toasts = new Set<string>();
    const limit = Date.now() + 600_000;
    let indicator = '';
    while (indicator !== 'Inspect Volume' && Date.now() < limit) {
      const title = await windowTitle(WINDOW).catch(() => undefined);
      if (title !== undefined && titles.at(-1) !== title) {
        titles.push(title);
      }
      const toast = await notificationProgress(
        WINDOW,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        toasts.add(`${toast.message} | ${toast.progress}`);
      }
      indicator = await statusBarText(WINDOW, 'status.host').catch(() => '');
    }
    await connectedToContainer(WINDOW, 300_000);
    await new Promise(resolve => setTimeout(resolve, 8000));
    const text = await pageText(WINDOW);
    deepStrictEqual(
      [
        titles,
        [...toasts],
        await statusBarText(WINDOW, 'status.host'),
        await isTrusted(WINDOW),
        await hasStatusItem(WINDOW, 'status.workspaceTrust'),
        ['Manage', 'Learn More'].map(label => text.includes(label)),
        await notifications(WINDOW),
      ],
      [
        ['[volume]', '[volume [Inspect Volume]]'],
        [
          'Connecting to Dev Container (show log) | infinite',
          'Connecting to Dev Container (show log): Installing server | discrete',
          'Connecting to Dev Container (show log): Starting server | discrete',
        ],
        'Inspect Volume',
        false,
        true,
        [true, true],
        [],
      ],
    );
  });
});
