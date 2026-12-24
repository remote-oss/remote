import {deepStrictEqual} from 'node:assert';
import {type ChildProcess, execFile, spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  detailedQuickPickRows,
  dialogOf,
  dialogText,
  pageTitles,
  notificationCentre,
  pressEscape,
  rowMenuAction,
  type ShownDialog,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {cliReadsImageWithoutPull} from '../windows/platform-forms.ts';
import {
  docker,
  pickedContainerReporting,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {stateOf, VIEW, viewed} from '../windows/dev-containers-view.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

const execFileAsync = promisify(execFile);

/** Proof only (card #6051): whether the dialog a window shows is printed whole. */
const PROBE = {on: false};

/** Proof only (card #6051): the container events seen since the last report. */
const PROBE_EVENTS: string[] = [];

/** Proof only (card #6051): follows the engine's container events into PROBE_EVENTS. */
function startEventWatcher(): ChildProcess {
  const watcher = spawn('docker', [
    'events',
    '--filter',
    'type=container',
    '--format',
    '{{json .}}',
  ]);
  watcher.stdout.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      try {
        const event = JSON.parse(line) as {
          Action?: string;
          timeNano?: number;
          Actor?: {Attributes?: Record<string, string>};
        };
        PROBE_EVENTS.push(
          `${new Date((event.timeNano ?? 0) / 1_000_000).toISOString()} ${String(event.Action).slice(0, 60)} name=${String(event.Actor?.Attributes?.name)} signal=${String(event.Actor?.Attributes?.signal)}`,
        );
      } catch {
        PROBE_EVENTS.push(`unparsed ${line.slice(0, 80)}`);
      }
    }
  });
  return watcher;
}

/** Proof only (card #6051): prints the events since the last report and the end of the shutdown helper's log. */
async function printProbe(label: string): Promise<void> {
  process.stderr.write(
    `c6051-events[${label}]: ${JSON.stringify(PROBE_EVENTS.splice(0))}\n`,
  );
  try {
    const {stdout} = await execFileAsync('find', [
      '/tmp/colima',
      '-name',
      'shutdown-helper.log',
    ]);
    const [found = ''] = stdout.split('\n').filter(Boolean);
    process.stderr.write(
      `c6051-helper[${label}]: ${JSON.stringify(readFileSync(found, 'utf8').split('\n').slice(-80))}\n`,
    );
  } catch (caught) {
    process.stderr.write(
      `c6051-helper[${label}]: unreadable ${String(caught).slice(0, 80)}\n`,
    );
  }
}

/** The key the dev container format gives the GPU requirement, which is shorter than a name may be. */
const GPU_KEY = 'gpu';

const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** Starts Reopen in Container and gives the dialog the host requirements raise, with the command still pending. */
async function dialogOfReopen(name: string): Promise<{
  dialog: ShownDialog;
  running: Promise<unknown>;
}> {
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  running.catch(() => undefined);
  return {dialog: await waitForDialog(name, 120_000), running};
}

/** Waits until window `name` is on the dev container authority and the folder's container exists: the authority comes first, while the window still resolves. */
async function waitForContainer(name: string, folder: string): Promise<void> {
  await waitFor(
    `the container of ${folder}`,
    async () =>
      (await windowState(name)).remoteName === 'dev-container' &&
      (await devContainersOf(folder)).length === 1,
    300_000,
  );
}

/**
 * The message of the first dialog that one of the windows `names` shows before `done` settles, which it answers with
 * Escape and does not wait further for; none when `done` settles first, and then a failure of `done` is thrown.
 */
async function dialogBefore(
  names: readonly string[],
  done: Promise<unknown>,
): Promise<string[]> {
  const progress = {settled: false};
  done.then(
    () => {
      progress.settled = true;
    },
    () => {
      progress.settled = true;
    },
  );
  while (!progress.settled) {
    for (const name of names) {
      const shown = await dialogOf(name).catch(() => undefined);
      if (shown !== undefined) {
        if (PROBE.on) {
          process.stderr.write(
            `c6051-dialog: window=${name} shown=${JSON.stringify(shown)} text=${JSON.stringify(await dialogText(name).catch(() => 'unreadable'))} titles=${JSON.stringify(await pageTitles().catch(() => []))} windows=${JSON.stringify(windowNames())}\n`,
          );
        }
        await pressEscape(name);
        return [shown.message];
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await done;
  return [];
}

/** What a reopen of a folder with `requirements` shows: the dialogs seen while it connects, the host-requirements notices, its log lines that name the requirements, and its containers. */
async function quietReopen(
  label: string,
  requirements: Record<string, unknown>,
): Promise<unknown[]> {
  const folder = devContainerFolder(label, {
    name: label,
    hostRequirements: requirements,
  });
  try {
    const mark = containersLog().length;
    const name = await openFolderWindow(folder);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialogs = await dialogBefore([name], waitForContainer(name, folder));
    await running.catch(() => undefined);
    const notices = (await notificationCentre(name)).filter(text =>
      text.includes('host requirements'),
    );
    const lines = containersLog()
      .slice(mark)
      .filter(line => /host ?requirement|\bstorage\b/i.test(line));
    const containers = (await devContainersOf(folder)).length;
    await closeWindow(name);
    return [dialogs, notices, lines, containers];
  } finally {
    await removeContainers(folder);
  }
}

/** A folder whose requirements the daemon cannot meet, opened once in its container with Continue; gives the connected window. */
async function connectedAnyway(folder: string): Promise<string> {
  const name = await openFolderWindow(folder);
  const {running} = await dialogOfReopen(name);
  await answerDialog(name, 'Continue');
  await running;
  await waitForContainer(name, folder);
  return name;
}

/** The host-requirements notices of window `name`. */
async function requirementNotices(name: string): Promise<string[]> {
  return (await notificationCentre(name)).filter(text =>
    text.includes('host requirements'),
  );
}

/** Runs `command` in the connected window `name` of `folder` and gives the dialogs seen until the window is connected to a new container, and whether the container is a new one. */
async function rebuiltBy(
  name: string,
  folder: string,
  command: string,
): Promise<[string[], boolean]> {
  const [before = ''] = await devContainersOf(folder);
  await startInWindow(name, command);
  const dialogs = await dialogBefore(
    [name],
    waitFor(
      `a new container of ${folder}`,
      async () => {
        const containerIds = await devContainersOf(folder);
        return containerIds.length === 1 && containerIds[0] !== before;
      },
      300_000,
    ).then(() => connectedToContainer(name, 300_000)),
  );
  const [after = ''] = await devContainersOf(folder);
  return [dialogs, after !== before];
}

/** What the window that opened the container of `containerId` shows: the dialogs seen until it is connected, its host-requirements notices and the container's state; the notices are not read once a dialog stood. */
async function connectedWindowOf(
  names: readonly string[],
  window: string,
  containerId: string,
): Promise<[string[], string[], string]> {
  const dialogs = await dialogBefore(
    names,
    waitFor(
      `window ${window}`,
      () => Promise.resolve(windowNames().includes(window)),
      120_000,
    ).then(() => connectedToContainer(window)),
  );
  return [
    dialogs,
    dialogs.length > 0 ? [] : await requirementNotices(window),
    await stateOf(containerId),
  ];
}

/** The limits a container's host configuration holds, as the engine reports them. */
async function limitsOf(containerId: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{.HostConfig.NanoCpus}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}}',
    containerId,
  ]);
  return stdout.trim();
}

describe('Host requirements rows (card containers-202, F-0206)', function () {
  this.timeout(600_000);

  it('F-0206 AC-3, AC-5, AC-6 (c202-cancel): requirements no runner meets show the dialog with the daemon’s figures and the configuration’s CPUs, Cancel leaves the window local with no container, and the same command shows it again', async () => {
    const folder = devContainerFolder('c202-cancel', {
      name: 'C202 Cancel',
      hostRequirements: {cpus: 4096},
    });
    const name = await openFolderWindow(folder);
    const shown: ShownDialog[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const {dialog, running} = await dialogOfReopen(name);
      shown.push(dialog);
      await answerDialog(name, 'Cancel');
      await running;
    }
    deepStrictEqual(
      {
        messages: shown.map(dialog => dialog.message),
        details: shown.map(dialog =>
          /^Docker daemon: CPUs \d+, RAM [\d.]+gb(, GPU)?\s*devcontainer\.json: CPUs 4096$/.test(
            dialog.details,
          ),
        ),
        buttons: shown.map(dialog => [...dialog.buttons].sort()),
        remoteName: (await windowState(name)).remoteName,
        containers: await devContainersOf(folder),
      },
      {
        messages: [MESSAGE, MESSAGE],
        details: [true, true],
        buttons: [
          ['Cancel', 'Continue'],
          ['Cancel', 'Continue'],
        ],
        remoteName: null,
        containers: [],
      },
    );
    await closeWindow(name);
  });

  it('F-0206 AC-4 (c202-continue): Continue creates the container and connects, with no CPU or memory limit applied', async () => {
    const folder = devContainerFolder('c202-continue', {
      name: 'C202 Continue',
      hostRequirements: {cpus: 4096},
    });
    try {
      const name = await openFolderWindow(folder);
      const {running} = await dialogOfReopen(name);
      await answerDialog(name, 'Continue');
      await running;
      await waitForContainer(name, folder);
      const [containerId = ''] = await devContainersOf(folder);
      deepStrictEqual(
        {
          containers: (await devContainersOf(folder)).length,
          limits: await limitsOf(containerId),
        },
        {containers: 1, limits: '0 0 0'},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-23 (c217-pull-first): BR-13, an image whose details its registry cannot give is pulled before the dialog shows its label’s requirements, and Cancel leaves the image pulled and no container', async () => {
    const reference = `${variable('HARNESS_REGISTRY').replace('127.0.0.1', 'localhost')}/c217-pull-first:${String(Date.now())}`;
    const context = await mkdtemp(path.join(tmpdir(), 'c217-'));
    await writeFile(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"hostRequirements":{"cpus":1024}}]'\n`,
    );
    await execFileAsync('docker', ['build', '--tag', reference, context]);
    await execFileAsync('docker', ['push', reference]);
    await execFileAsync('docker', ['image', 'rm', reference]);
    const folder = devContainerFolder('c217-pull-first', {
      name: 'C217 Pull First',
      image: reference,
    });
    try {
      const name = await openFolderWindow(folder);
      const since = Math.floor(Date.now() / 1000);
      const {dialog, running} = await dialogOfReopen(name);
      const {stdout: pulls} = await execFileAsync('docker', [
        'events',
        '--since',
        String(since),
        '--until',
        String(Math.floor(Date.now() / 1000) + 1),
        '--filter',
        'type=image',
        '--filter',
        'event=pull',
        '--format',
        '{{.Actor.ID}}',
      ]);
      await answerDialog(name, 'Cancel');
      await running;
      const local = await execFileAsync('docker', [
        'image',
        'inspect',
        '--format',
        '{{.Id}}',
        reference,
      ]).then(
        () => true,
        () => false,
      );
      deepStrictEqual(
        {
          pulledBeforeDialog: pulls.split('\n').includes(reference),
          cpus: dialog.details.endsWith('devcontainer.json: CPUs 1024'),
          local,
          containers: await devContainersOf(folder),
        },
        {pulledBeforeDialog: true, cpus: true, local: true, containers: []},
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
      await execFileAsync('docker', [
        'image',
        'rm',
        '--force',
        reference,
      ]).catch(() => undefined);
      await rm(context, {recursive: true, force: true});
    }
  });

  it('F-0206 AC-37 (c217-hub): BR-13, an image the registry gives its details for: the pull and the requirements dialog are ordered by the platform’s form, and a cancelled dialog leaves no container', async () => {
    const reference = 'alpine:3.22';
    await execFileAsync('docker', ['image', 'rm', reference]).catch(
      () => undefined,
    );
    const folder = devContainerFolder('c217-hub', {
      name: 'C217 Hub',
      image: reference,
      hostRequirements: {cpus: 4096},
    });
    try {
      const name = await openFolderWindow(folder);
      const since = Math.floor(Date.now() / 1000);
      const {dialog, running} = await dialogOfReopen(name);
      const {stdout: pulls} = await execFileAsync('docker', [
        'events',
        '--since',
        String(since),
        '--until',
        String(Math.floor(Date.now() / 1000) + 1),
        '--filter',
        'type=image',
        '--filter',
        'event=pull',
        '--format',
        '{{.Actor.ID}}',
      ]);
      await answerDialog(name, 'Cancel');
      await running;
      const readsWithoutPull = cliReadsImageWithoutPull();
      deepStrictEqual(
        {
          pulled: pulls.trim() !== '',
          cpus: dialog.details.endsWith('devcontainer.json: CPUs 4096'),
          containers: await devContainersOf(folder),
        },
        {
          pulled: !readsWithoutPull,
          cpus: true,
          containers: [],
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-52 (c217-pull-fails): BR-13, an image the registry cannot give and that cannot be pulled raises no host requirements dialog and creates no container, and the connect goes on to the error dialog of F-0410', async () => {
    const reference = `${variable('HARNESS_REGISTRY').replace('127.0.0.1', 'localhost')}/c217-missing:1`;
    const folder = devContainerFolder('c217-pull-fails', {
      name: 'C217 Pull Fails',
      image: reference,
      hostRequirements: {cpus: 4096},
    });
    try {
      const name = await openFolderWindow(folder);
      const {dialog, running} = await dialogOfReopen(name);
      const containers = (await devContainersOf(folder)).length;
      const shown = {
        message: dialog.message,
        details: dialog.details,
        buttons: [...dialog.buttons].sort(),
        containers,
      };
      await pressEscape(name);
      await running;
      await closeWindow(name);
      deepStrictEqual(shown, {
        containers: 0,
        message: '',
        details: 'An error occurred setting up the container.',
        buttons: [...recoveryButtons()].sort(),
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-9, AC-18, AC-35 (c202-lines): the configuration’s part lists CPUs, RAM, disk and GPU in that order, in gibibytes with one decimal', async () => {
    const folder = devContainerFolder('c202-lines', {
      name: 'C202 Lines',
      hostRequirements: {
        cpus: 4096,
        memory: '70000mb',
        storage: '70000mb',
        [GPU_KEY]: true,
      },
    });
    const name = await openFolderWindow(folder);
    const {dialog, running} = await dialogOfReopen(name);
    await answerDialog(name, 'Cancel');
    await running;
    deepStrictEqual(
      /devcontainer\.json: (.+)$/.exec(dialog.details)?.[1],
      'CPUs 4096, RAM 68.4gb, disk 68.4gb, GPU',
    );
    await closeWindow(name);
  });

  it('F-0206 AC-20 (c202-ignored): a CPU count and a GPU setting the format does not read ask nothing: no dialog, and the container is created', async () => {
    const folder = devContainerFolder('c202-ignored', {
      name: 'C202 Ignored',
      hostRequirements: {
        cpus: 'not-a-number',
        [GPU_KEY]: 'sometimes',
        bogusExtraKey: 'x',
      },
    });
    try {
      const name = await openFolderWindow(folder);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      await waitForContainer(name, folder);
      await running;
      deepStrictEqual((await devContainersOf(folder)).length, 1);
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-1 (c5525-met): requirements the daemon meets show no dialog or notice, and the container is created', async () => {
    deepStrictEqual(await quietReopen('c5525-met', {cpus: 1, memory: '1gb'}), [
      [],
      [],
      [],
      1,
    ]);
  });

  it('F-0206 AC-14 (c5525-storage): a storage requirement alone shows no dialog, notice or log line, and the container is created', async () => {
    deepStrictEqual(await quietReopen('c5525-storage', {storage: '999gb'}), [
      [],
      [],
      [],
      1,
    ]);
  });

  it('F-0206 AC-45 (c5525-unparsed-memory): a memory the format does not read, in four forms, shows no dialog or notice, and the container is created', async () => {
    const results: unknown[][] = [];
    for (const [index, memory] of [
      '512GB',
      '512g',
      '1.5tb',
      '512 gb',
    ].entries()) {
      const [dialogs, notices, , containers] = await quietReopen(
        `c5525-memory-${String(index)}`,
        {memory},
      );
      results.push([dialogs, notices, containers]);
    }
    const {stdout} = await execFileAsync('docker', [
      'info',
      '--format',
      '{{.MemTotal}}',
    ]);
    deepStrictEqual(
      {smaller: Number(stdout) < 512 * 1024 ** 3, results},
      {
        smaller: true,
        results: [
          [[], [], 1],
          [[], [], 1],
          [[], [], 1],
          [[], [], 1],
        ],
      },
    );
  });

  it('F-0206 AC-15 (c5526-rebuild): Rebuild Container and Rebuild Container Without Cache in a connected window whose cpus or memory are unmet rebuild the container and ask nothing', async () => {
    const folders = [
      devContainerFolder('c5526-rebuild', {
        name: 'c5526-rebuild',
        hostRequirements: {cpus: 4096},
      }),
      devContainerFolder('c5526-rebuild-memory', {
        name: 'c5526-rebuild-memory',
        hostRequirements: {memory: '512gb'},
      }),
    ];
    try {
      const results: unknown[] = [];
      for (const folder of folders) {
        const name = await connectedAnyway(folder);
        const first = await rebuiltBy(
          name,
          folder,
          'remote-containers.rebuildContainer',
        );
        const second = await rebuiltBy(
          name,
          folder,
          'remote-containers.rebuildContainerNoCache',
        );
        await closeWindow(name);
        results.push([first[0], first[1], second[0], second[1]]);
      }
      deepStrictEqual(results, [
        [[], true, [], true],
        [[], true, [], true],
      ]);
    } finally {
      for (const folder of folders) {
        await removeContainers(folder);
      }
    }
  });

  it('F-0206 AC-32 (c5526-attach-label): attaching to a running container whose label records an unmet cpus shows no host-requirements dialog, notice or log line', async () => {
    const container = runScopedName('c5526-attach');
    await started(
      container,
      'c5526-attach',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      ['devcontainer.metadata=[{"hostRequirements":{"cpus":4096}}]'],
    );
    const before = windowNames();
    const mark = containersLog().length;
    const attachedWindows: string[] = [];
    try {
      await pickedContainerReporting(`/${container}`);
      const picked = await dialogBefore(
        ['local'],
        waitFor(
          'the attached window',
          () => Promise.resolve(windowNames().length > before.length),
          120_000,
        ),
      );
      const attached = windowNames().find(each => !before.includes(each)) ?? '';
      attachedWindows.push(attached);
      const connecting = await dialogBefore(
        ['local', attached],
        waitFor(
          'the attached window to connect',
          async () =>
            (await windowState(attached)).remoteName === 'attached-container',
          240_000,
        ),
      );
      const lines = containersLog()
        .slice(mark)
        .filter(line => /host ?requirement/i.test(line));
      deepStrictEqual(
        [
          [...picked, ...connecting],
          [
            ...(await requirementNotices('local')),
            ...(await requirementNotices(attached)),
          ],
          lines,
        ],
        [[], [], []],
      );
    } finally {
      for (const attached of attachedWindows) {
        await closeWindow(attached).catch(() => undefined);
      }
      await removeGroup('c5526-attach');
    }
  });

  it('F-0206 AC-48 (c5526-row-open): the row actions Open in Container in Current Window and in New Window on a stopped container whose label records an unmet memory start it, connect, and ask nothing', async () => {
    const label = 'c5526-row-open';
    const folder = devContainerFolder(label, {
      name: label,
      hostRequirements: {memory: '512gb'},
    });
    const starters: string[] = [];
    try {
      const first = await connectedAnyway(folder);
      const [containerId = ''] = await devContainersOf(folder);
      const watcher = startEventWatcher();
      process.stderr.write(
        `c6051-closing-first: ${new Date().toISOString()}\n`,
      );
      await closeWindow(first);
      process.stderr.write(`c6051-closed-first: ${new Date().toISOString()}\n`);
      const results: unknown[] = [];
      for (const action of [
        ...Array.from({length: 3}, () => 'Open in Container in Current Window'),
        'Open in Container in New Window',
      ]) {
        process.stderr.write(
          `c6051-rowstop-begin: ${new Date().toISOString()}\n`,
        );
        await docker('stop', containerId);
        process.stderr.write(
          `c6051-rowstop-end: ${new Date().toISOString()}\n`,
        );
        const starter = await openFolderWindow(
          devContainerFolder(`${label}-start-${String(results.length)}`),
        );
        starters.push(starter);
        await viewed(label, starter);
        const logMark = containersLog().length;
        PROBE.on = action.endsWith('Current Window');
        await rowMenuAction(starter, VIEW, label, action);
        results.push(
          await connectedWindowOf([starter, label], label, containerId),
        );
        if (PROBE.on) {
          PROBE.on = false;
          const {stdout} = await execFileAsync('docker', [
            'inspect',
            '-f',
            '{{.State.Status}} {{.State.ExitCode}}',
            containerId,
          ]);
          process.stderr.write(
            `c6051-after: ${new Date().toISOString()} inspect=${stdout.trim()} results=${JSON.stringify(results)} log=${JSON.stringify(containersLog().slice(logMark))}\n`,
          );
          await printProbe('row-open');
        }
        await closeWindow(label).catch(() => undefined);
      }
      watcher.kill();
      deepStrictEqual(results, [
        ...Array.from({length: 3}, () => [[], [], 'running']),
        [[], [], 'running'],
      ]);
    } finally {
      await closeWindow(label).catch(() => undefined);
      for (const starter of starters) {
        await closeWindow(starter).catch(() => undefined);
      }
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-49 (c5526-recent): an Open Recent entry of a folder whose requirements are unmet and whose container was removed creates a new container, connects, and asks nothing', async () => {
    const label = 'c5526-recent';
    const folder = devContainerFolder(label, {
      name: label,
      hostRequirements: {memory: '512gb'},
    });
    const starters: string[] = [];
    const watcher = startEventWatcher();
    try {
      process.stderr.write(`c6051-recent-start: ${new Date().toISOString()}\n`);
      await closeWindow(await connectedAnyway(folder));
      process.stderr.write(
        `c6051-recent-closed: ${new Date().toISOString()}\n`,
      );
      await removeContainers(folder);
      process.stderr.write(
        `c6051-recent-removed: ${new Date().toISOString()}\n`,
      );
      const starter = await openFolderWindow(
        devContainerFolder(`${label}-start`),
      );
      starters.push(starter);
      await startInWindow(starter, 'workbench.action.openRecent');
      await waitForQuickPick(starter, 30_000);
      let entry = '';
      await waitFor(
        `the Open Recent entry of ${label}`,
        async () => {
          entry =
            (await detailedQuickPickRows(starter)).find(each =>
              each.label.startsWith(`${label} [Dev Container`),
            )?.label ?? '';
          return entry !== '';
        },
        30_000,
      );
      await chooseQuickPickRow(starter, entry);
      const dialogs = await dialogBefore(
        [starter, label],
        waitFor(
          `window ${label}`,
          () => Promise.resolve(windowNames().includes(label)),
          120_000,
        ).then(() => connectedToContainer(label)),
      );
      const containers = (await devContainersOf(folder)).length;
      if (dialogs.length > 0) {
        process.stderr.write(
          `c6051-recent-dialog: ${new Date().toISOString()} ${JSON.stringify(dialogs)}\n`,
        );
      }
      await printProbe('recent');
      watcher.kill();
      deepStrictEqual([dialogs, containers], [[], 1]);
    } finally {
      await closeWindow(label).catch(() => undefined);
      for (const starter of starters) {
        await closeWindow(starter).catch(() => undefined);
      }
      await removeContainers(folder);
    }
  });
});
