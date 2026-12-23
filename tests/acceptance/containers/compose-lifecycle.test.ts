import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersStorage,
  reloadingCommand,
  reopenStarted,
  variable,
  waitFor,
  withLogTail,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {answerDialog, dialogOf, waitForDialog} from '../windows/renderer.ts';
import {
  composeFolder,
  dockerRun,
  openedCompose,
  printedIn,
  removeComposeContainers,
  runningServicesOf,
  serviceContainerOf,
} from '../windows/compose-support.ts';

/** How long a rebuild may take. */
const REBUILD_MILLISECONDS = 240_000;

/** The ids of the containers of the primary service `app` and of `db` in `project`. */
async function idsOf(
  project: string,
): Promise<{primary: string; sibling: string}> {
  return {
    primary: await serviceContainerOf(project, 'app'),
    sibling: await serviceContainerOf(project, 'db'),
  };
}

/** The ids of the project's two containers once the window is closed, which stops the project: the ids before, when nothing runs. */
async function stoppedProject(
  window: string,
  project: string,
): Promise<{primary: string; sibling: string}> {
  const held = await idsOf(project);
  await closeWindow(window);
  await waitFor(
    `the shutdown stop of project ${project}`,
    async () => (await runningServicesOf(project)).length === 0,
    60_000,
  );
  return held;
}

/** The files the extension keeps its Compose override files in, sorted; none before the first one is written. */
function overrideFiles(): string[] {
  const folder = containersStorage('data', 'docker-compose');
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/** The ids of the images of the engine, sorted. */
async function imageIds(): Promise<string[]> {
  return (await dockerRun('image', 'ls', '--quiet'))
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The compose files that container `containerId` was created with, in order, as its label names them. */
async function configFilesOf(containerId: string): Promise<string[]> {
  return (
    await dockerRun(
      'inspect',
      '-f',
      '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
      containerId,
    )
  ).split(',');
}

/** The state of container `containerId`: `running`, `exited` and the like. */
function stateOf(containerId: string): Promise<string> {
  return dockerRun('inspect', '-f', '{{.State.Status}}', containerId);
}

/** The folder's devcontainer.json, read, `change` applied and written back. */
function changeConfiguration(
  folder: string,
  change: (configuration: Record<string, unknown>) => void,
): void {
  const file = path.join(folder, '.devcontainer', 'devcontainer.json');
  const configuration = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >;
  change(configuration);
  writeFileSync(file, JSON.stringify(configuration));
}

describe('the containers of a Compose project that a window finds again (card containers-143, part C)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0409 AC-27 (c143-reuse): after the primary container is stopped or paused (with Retry after the paused error) the same one is used, after it is removed a new one is made, and the other service’s container keeps its id in all three', async () => {
    const folder = composeFolder({name: 'c143-reuse', place: 'devcontainer'});
    const first = await openedCompose(folder);
    const original = await idsOf(first.project);
    await closeWindow(first.name);

    await dockerRun('stop', original.primary);
    const stopped = await openedCompose(folder);
    const afterStop = await idsOf(first.project);
    await closeWindow(stopped.name);

    await dockerRun('pause', original.primary);
    const pausedWindow = await openFolderWindow(folder);
    await reopenStarted(pausedWindow);
    const pausedDialog = await waitForDialog(pausedWindow, 180_000);
    await answerDialog(pausedWindow, 'Retry');
    await connectedToContainer(pausedWindow, REBUILD_MILLISECONDS);
    const afterPause = await idsOf(first.project);
    await closeWindow(pausedWindow);

    await dockerRun('rm', '--force', original.primary);
    const removed = await openedCompose(folder);
    const afterRemoval = await idsOf(first.project);
    await closeWindow(removed.name);

    deepStrictEqual(
      {
        pausedDialog: pausedDialog.details || pausedDialog.message,
        sameAfterStop: afterStop.primary === original.primary,
        sameAfterPause: afterPause.primary === original.primary,
        newAfterRemoval:
          afterRemoval.primary !== '' &&
          afterRemoval.primary !== original.primary,
        dbKept: [afterStop.sibling, afterPause.sibling, afterRemoval.sibling],
      },
      {
        pausedDialog: 'An error occurred setting up the container.',
        sameAfterStop: true,
        sameAfterPause: true,
        newAfterRemoval: true,
        dbKept: [original.sibling, original.sibling, original.sibling],
      },
    );
  });

  it('F-0405 AC-21 (c143-rebuild): a rebuild without cache removes and recreates every service of the project and rebuilds both images with every RUN step, and a plain rebuild recreates both from the cache, leaving no dangling image', async () => {
    const root = path.join(variable('HARNESS_RUN_FOLDER'), 'c143-rebuild');
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    const folder = composeFolder({
      name: 'c143-rebuild',
      place: 'devcontainer',
      composeText: [
        'services:',
        '  app:',
        '    build: ./app',
        '    command: sleep infinity',
        '    volumes:',
        '      - "..:/workspaces/c143-rebuild"',
        '    labels:',
        `      - "remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}"`,
        '      - "remote-oss.acceptance.devcontainer=1"',
        '  tools:',
        '    build: ./tools',
        '    command: sleep infinity',
        '    labels:',
        `      - "remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}"`,
        '      - "remote-oss.acceptance.devcontainer=1"',
        '',
      ].join('\n'),
      configuration: {service: 'app'},
    });
    for (const service of ['app', 'tools']) {
      const where = path.join(root, '.devcontainer', service);
      mkdirSync(where, {recursive: true});
      writeFileSync(
        path.join(where, 'Dockerfile'),
        `FROM ${image}\nRUN date +%s%N > /marker\n`,
      );
    }
    const connected = await openedCompose(folder);
    async function readState(): Promise<{
      containerIds: string[];
      imageIds: string[];
      markers: string[];
    }> {
      const primary = await serviceContainerOf(connected.project, 'app');
      const tools = await serviceContainerOf(connected.project, 'tools');
      return {
        containerIds: [primary, tools],
        imageIds: [
          await dockerRun('inspect', '-f', '{{.Image}}', primary),
          await dockerRun('inspect', '-f', '{{.Image}}', tools),
        ],
        markers: [
          await printedIn(primary, 'cat /marker'),
          await printedIn(tools, 'cat /marker'),
        ],
      };
    }
    async function rebuild(command: string): Promise<void> {
      const before = await serviceContainerOf(connected.project, 'app');
      await reloadingCommand(connected.name, command);
      try {
        await waitFor(
          'the rebuild to make a new primary container',
          async () => {
            const now = await serviceContainerOf(connected.project, 'app');
            return now !== '' && now !== before;
          },
          REBUILD_MILLISECONDS,
        );
      } catch (caught) {
        throw new Error(
          withLogTail(
            `${caught instanceof Error ? caught.message : String(caught)}\ndialog: ${JSON.stringify(await dialogOf(connected.name).catch(() => 'unreadable'))}`,
            containersLog(),
          ),
          {cause: caught},
        );
      }
      await connectedToContainer(connected.name, REBUILD_MILLISECONDS);
    }
    const original = await readState();
    await rebuild('remote-containers.rebuildContainerNoCache');
    const clean = await readState();
    await rebuild('remote-containers.rebuildContainer');
    const cached = await readState();
    const dangling = await dockerRun(
      'images',
      '--quiet',
      '--filter',
      'dangling=true',
    );
    const siblingImage = await dockerRun(
      'inspect',
      '-f',
      '{{.Config.Image}}',
      cached.containerIds[1] ?? '',
    );
    await closeWindow(connected.name);
    deepStrictEqual(
      {
        freshAfterNoCache: clean.containerIds.every(
          containerId => !original.containerIds.includes(containerId),
        ),
        markersChangedAfterNoCache: clean.markers.every(
          (marker, index) => marker !== original.markers[index],
        ),
        freshAfterPlain: cached.containerIds.every(
          containerId => !clean.containerIds.includes(containerId),
        ),
        markersKeptAfterPlain: cached.markers.join() === clean.markers.join(),
        freshImagesAfterPlain: cached.imageIds.every(
          imageId => !clean.imageIds.includes(imageId),
        ),
        freshImagesAfterNoCache: clean.imageIds.every(
          imageId => !original.imageIds.includes(imageId),
        ),
        dangling,
        siblingDerived: siblingImage.startsWith('vsc-'),
      },
      {
        freshAfterNoCache: true,
        markersChangedAfterNoCache: true,
        freshAfterPlain: true,
        markersKeptAfterPlain: true,
        freshImagesAfterPlain: true,
        freshImagesAfterNoCache: true,
        dangling: '',
        siblingDerived: false,
      },
    );
  });
});

describe('a stopped Compose project reopened (F-0413 6.9, card #5845)', function () {
  this.timeout(900_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-44 (c5845-same-ids): the reopen of a project stopped by the shutdown stop runs the same containers, makes no image and no override file', async () => {
    const folder = composeFolder({
      name: 'c5845-same-ids',
      place: 'devcontainer',
    });
    const first = await openedCompose(folder);
    const original = await stoppedProject(first.name, first.project);
    const imagesBefore = await imageIds();
    const filesBefore = overrideFiles();
    const second = await openedCompose(folder);
    const reopened = await idsOf(first.project);
    const running = await runningServicesOf(first.project);
    const imagesAfter = await imageIds();
    const filesAfter = overrideFiles();
    await closeWindow(second.name);
    deepStrictEqual(
      {reopened, running, imagesAfter, filesAfter},
      {
        reopened: original,
        running: ['app', 'db'],
        imagesAfter: imagesBefore,
        filesAfter: filesBefore,
      },
    );
  });

  it('F-0413 AC-45 (c5845-run-services-added): with runServices naming only app the reopen runs app with its old id and leaves db exited', async () => {
    const folder = composeFolder({
      name: 'c5845-run-services-added',
      place: 'devcontainer',
    });
    const first = await openedCompose(folder);
    const original = await stoppedProject(first.name, first.project);
    changeConfiguration(folder, configuration => {
      configuration.runServices = ['app'];
    });
    const second = await openedCompose(folder);
    const reopened = await idsOf(first.project);
    const running = await runningServicesOf(first.project);
    const dbState = await stateOf(original.sibling);
    await closeWindow(second.name);
    deepStrictEqual(
      {reopened, running, dbState},
      {reopened: original, running: ['app'], dbState: 'exited'},
    );
  });

  it('F-0413 AC-46 (c5845-primary-removed): a removed picked container is made again while the old db runs again', async () => {
    const folder = composeFolder({
      name: 'c5845-primary-removed',
      place: 'devcontainer',
    });
    const first = await openedCompose(folder);
    const original = await stoppedProject(first.name, first.project);
    await dockerRun('rm', '--force', original.primary);
    const second = await openedCompose(folder);
    const reopened = await idsOf(first.project);
    const running = await runningServicesOf(first.project);
    await closeWindow(second.name);
    deepStrictEqual(
      {
        primaryIsNew:
          reopened.primary !== '' && reopened.primary !== original.primary,
        siblingKept: reopened.sibling === original.sibling,
        running,
      },
      {primaryIsNew: true, siblingKept: true, running: ['app', 'db']},
    );
  });

  it('F-0413 AC-47 (c5845-foreign-set): services running by hand under another project name are left alone, a second set is made with no dialog, and the close stops only that set', async () => {
    const folder = composeFolder({
      name: 'c5845-foreign-set',
      place: 'devcontainer',
    });
    const foreign = 'c5845-foreign';
    const composeFile = path.join(
      folder,
      '.devcontainer',
      'docker-compose.yml',
    );
    await dockerRun(
      'compose',
      '-p',
      foreign,
      '-f',
      composeFile,
      'up',
      '--detach',
    );
    try {
      const foreignBefore = await runningServicesOf(foreign);
      const opened = await openedCompose(folder);
      const dialog = await dialogOf(opened.name);
      const running = await runningServicesOf(opened.project);
      const foreignDuring = await runningServicesOf(foreign);
      await closeWindow(opened.name);
      await waitFor(
        `the shutdown stop of project ${opened.project}`,
        async () => (await runningServicesOf(opened.project)).length === 0,
        60_000,
      );
      deepStrictEqual(
        {
          foreignBefore,
          distinct: opened.project !== foreign,
          dialog,
          running,
          foreignDuring,
          foreignAfter: await runningServicesOf(foreign),
        },
        {
          foreignBefore: ['app', 'db'],
          distinct: true,
          dialog: undefined,
          running: ['app', 'db'],
          foreignDuring: ['app', 'db'],
          foreignAfter: ['app', 'db'],
        },
      );
    } finally {
      await dockerRun(
        'compose',
        '-p',
        foreign,
        '-f',
        composeFile,
        'down',
      ).catch(() => '');
    }
  });

  it('F-0413 AC-55 (c5845-sibling-removed): a removed db is made again with the earlier override file in its label and no new file, and with a new file when that one is gone too', async () => {
    const folder = composeFolder({
      name: 'c5845-sibling-removed',
      place: 'devcontainer',
    });
    const first = await openedCompose(folder);
    const earlier = (
      await configFilesOf((await idsOf(first.project)).primary)
    ).at(-1);
    const original = await stoppedProject(first.name, first.project);
    const filesBefore = overrideFiles();
    await dockerRun('rm', '--force', original.sibling);
    const second = await openedCompose(folder);
    const afterRemoval = await idsOf(first.project);
    const labelAfterRemoval = (await configFilesOf(afterRemoval.sibling)).at(
      -1,
    );
    const filesAfterRemoval = overrideFiles();
    const runningAfterRemoval = await runningServicesOf(first.project);
    await stoppedProject(second.name, first.project);
    await dockerRun('rm', '--force', afterRemoval.sibling);
    rmSync(labelAfterRemoval ?? '', {force: true});
    const third = await openedCompose(folder);
    const afterDeletion = await idsOf(first.project);
    const labelAfterDeletion = (await configFilesOf(afterDeletion.sibling)).at(
      -1,
    );
    const filesAfterDeletion = overrideFiles();
    await closeWindow(third.name);
    deepStrictEqual(
      {
        primaryKept: [
          afterRemoval.primary === original.primary,
          afterDeletion.primary === original.primary,
        ],
        siblingNew: [
          afterRemoval.sibling !== '' &&
            afterRemoval.sibling !== original.sibling,
          afterDeletion.sibling !== '' &&
            afterDeletion.sibling !== afterRemoval.sibling,
        ],
        runningAfterRemoval,
        labelEndsWithEarlier: labelAfterRemoval === earlier,
        filesKept: filesAfterRemoval,
        newFile: filesAfterDeletion.filter(file => !filesBefore.includes(file))
          .length,
        labelIsNewFile:
          labelAfterDeletion !== undefined &&
          filesAfterDeletion.some(file => labelAfterDeletion.endsWith(file)) &&
          labelAfterDeletion !== earlier,
      },
      {
        primaryKept: [true, true],
        siblingNew: [true, true],
        runningAfterRemoval: ['app', 'db'],
        labelEndsWithEarlier: true,
        filesKept: filesBefore,
        newFile: 1,
        labelIsNewFile: true,
      },
    );
  });

  it('F-0413 AC-56 (c5845-run-services-removed): a project first started with runServices app gets its db made when runServices is removed, and app keeps its id', async () => {
    const folder = composeFolder({
      name: 'c5845-run-services-removed',
      place: 'devcontainer',
      configuration: {runServices: ['app']},
    });
    const first = await openedCompose(folder);
    const neverMade = await serviceContainerOf(first.project, 'db');
    const original = await stoppedProject(first.name, first.project);
    changeConfiguration(folder, configuration => {
      delete configuration.runServices;
    });
    const second = await openedCompose(folder);
    const reopened = await idsOf(first.project);
    const running = await runningServicesOf(first.project);
    await closeWindow(second.name);
    deepStrictEqual(
      {
        neverMade,
        primaryKept: reopened.primary === original.primary,
        siblingMade: reopened.sibling !== '',
        running,
      },
      {
        neverMade: '',
        primaryKept: true,
        siblingMade: true,
        running: ['app', 'db'],
      },
    );
  });
});
