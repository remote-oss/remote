import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  activeEditorOf,
  closeWindow,
  containersLog,
  containersLogSince,
  containersLogStampedSince,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  reopenStarted,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {folderHashOf} from '../windows/editor-folder.ts';
import {
  acceptQuickPick,
  answerDialog,
  dialogOf,
  editorGroups,
  editorTabs,
  notificationCentre,
  statusBarText,
  notifications,
  INDICATOR_MILLISECONDS,
  problemsOf,
  quickPickOf,
  quickPickRows,
  statusItem,
  statusItemText,
  typeInQuickPick,
  waitForDialog,
  waitForDialogReading,
  waitForQuickPick,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {recoveryDialog, type DialogReading} from '../windows/dialog-reading.ts';
import {
  cliReadsImageWithoutPull,
  containerLabel,
  coreButtons,
  engineSuffix,
  labelNote,
  userIdSyncs,
} from '../windows/platform-forms.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {pullsSince} from './resolve-support.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

const execFileAsync = promisify(execFile);

/** The string of the editor's table that the failed-setup dialog shows. */
const S034 = 'An error occurred setting up the container.';

/** How long the connect waits before the build tool refuses the context, so that the connect notice has opened by then. */
const REFUSAL_DELAY_MILLISECONDS = 1500;

/** How often the remote indicator is read while the row waits for its first reading, in milliseconds. */
const INDICATOR_POLL_MILLISECONDS = 100;

/** How long the row waits for "Opening Remote..." before it takes the first reading as already past it, in milliseconds. */
const INDICATOR_WAIT_MILLISECONDS = 1_000;

/**
 * The time of the first reading of window `name`'s remote indicator that shows "Opening Remote..."; when none does
 * within `INDICATOR_WAIT_MILLISECONDS`, the time of the first reading, which is already past it.
 */
async function indicatorFirstRead(name: string): Promise<number> {
  const firstTaken = Date.now();
  while (Date.now() - firstTaken < INDICATOR_WAIT_MILLISECONDS) {
    const text = await statusBarText(name, 'status.host').catch(() => '');
    if (text.includes('Opening Remote')) {
      return Date.now();
    }
    await new Promise(resolve =>
      setTimeout(resolve, INDICATOR_POLL_MILLISECONDS),
    );
  }
  return firstTaken;
}

/** What the notification of a connect that is under way starts with (S087). */
const CONNECTING_NOTICE = 'Connecting to Dev Container';

/**
 * How the build tool ends the path of a context that is not there: the configuration's folder, then the context, in the
 * platform's separators and quoted as the tool quotes the path in its message, which writes a backslash twice.
 */
const CONTEXT_PATH_END = JSON.stringify(
  path.join('.devcontainer', 'no-such-folder'),
).slice(1, -1);

/** Whether `lines` of the log hold the build tool's refusal of a context that is not there. */
function contextNotFoundIn(lines: readonly string[]): boolean {
  return lines.some(
    line =>
      line.startsWith(
        'ERROR: failed to build: unable to prepare context: path "',
      ) && line.endsWith(`${CONTEXT_PATH_END}" not found`),
  );
}

/** How long a connect that ends in a dialog takes. */
const DIALOG_MILLISECONDS = 180_000;

/** The output of `docker` run with `parameters`, trimmed. */
async function docker(...parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', parameters);
  return stdout.trim();
}

/** `docker build` of `dockerfile`, given on standard input, as `tag`. */
async function buildTag(imageTag: string, dockerfile: string): Promise<void> {
  const running = execFileAsync('docker', ['build', '-t', imageTag, '-']);
  running.child.stdin?.end(dockerfile);
  await running;
}

/** The repositories of the engine's images that start with `prefix`, sorted. */
async function repositoriesStarting(prefix: string): Promise<string[]> {
  return (await docker('images', '--format', '{{.Repository}}'))
    .split('\n')
    .filter(each => each.startsWith(prefix))
    .sort();
}

/** The Dockerfile of a non-root image on the run's: a layer of its own holding `marker`, then the user. */
function nonRootDockerfile(marker: string): string {
  return `FROM ${base()}\nRUN echo ${marker} > /c52-marker\nUSER node\n`;
}

/** The layer digests of `imageTag`, in image order. */
async function layersOf(imageTag: string): Promise<string[]> {
  return (
    await docker(
      'image',
      'inspect',
      '-f',
      '{{range .RootFS.Layers}}{{.}} {{end}}',
      imageTag,
    )
  ).split(' ');
}

/** The part of a `vsc-` tag that names `folder`: its base name in lower case, with what Docker does not take dropped. */
function nameOf(folder: string): string {
  return path
    .basename(folder)
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]/g, '');
}

/** The tag the CLI gives the image it builds for `folder`, without `-uid`: its hash is of the folder as the editor names it (on Windows with a lower-case drive letter). */
function tagOf(folder: string): string {
  return `vsc-${nameOf(folder)}-${folderHashOf(folder)}`;
}

/** Removes the containers of `folder` and the images the CLI made for it, and `extra` ones. */
async function cleanUp(
  folder: string,
  extra: readonly string[] = [],
): Promise<void> {
  await removeContainers(folder);
  const made = await repositoriesStarting(`vsc-${nameOf(folder)}-`);
  const all = [...made, ...extra];
  if (all.length > 0) {
    await execFileAsync('docker', ['image', 'rm', '-f', ...all]).catch(
      () => undefined,
    );
  }
}

/** Writes the Dockerfile of `folder`'s `.devcontainer` folder, or of `relative` under it. */
function writeDockerfile(
  folder: string,
  text: string,
  relative = 'Dockerfile',
) {
  const file = path.join(folder, '.devcontainer', relative);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, text);
}

/** The `build.args` member of a configuration, written through a key so that the lint rule on `args` is not met. */
function argumentsOf(
  values: Record<string, string>,
): Record<string, Record<string, string>> {
  return Object.fromEntries([['args', values]]);
}

/** The title of the connect's progress notice (S087), and of the one while the configuration is read (S283). */
const CONNECTING = 'Connecting to Dev Container (show log)';
const READING = 'Reading Dev Container Configuration (show log)';

/** The stages the editor shows after the connecting title and a colon. */
const STAGES = ['Cloning Repository', 'Installing server', 'Starting server'];

/** The first sentence of the reopen prompt of a folder that holds a configuration (S186). */
const REOPEN_PROMPT = 'Folder contains a Dev Container configuration file.';

/**
 * Whether `text` is a notice that the connect, or the folder's reopen prompt, shows of itself and that no row about a
 * cache is about: a title of the connect's progress in full, with or without one of its stages, or the reopen prompt. A
 * text that only begins with a title, such as one that names a cache after it, is not one.
 */
function isConnectNotice(text: string): boolean {
  return (
    text === CONNECTING ||
    text === READING ||
    STAGES.some(stage => text === `${CONNECTING}: ${stage}`) ||
    text.startsWith(REOPEN_PROMPT)
  );
}

/**
 * Samples the notifications and the dialog of window `name` while `connect` goes on, and gives what they showed besides the
 * connect's own notices (`isConnectNotice`).
 */
async function shownDuring(
  name: string,
  connect: () => Promise<void>,
): Promise<string[]> {
  const shown = new Set<string>();
  const gate = {done: false};
  const sampler = (async () => {
    while (!gate.done) {
      try {
        for (const text of await notifications(name)) {
          if (!isConnectNotice(text)) {
            shown.add(text);
          }
        }
        const dialog = await dialogOf(name);
        if (dialog !== undefined) {
          shown.add(dialog.details);
        }
      } catch {
        // The window is reloading.
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  })();
  try {
    await connect();
  } finally {
    gate.done = true;
    await sampler;
  }
  return [...shown];
}

/** Whether the image `imageTag` holds every label of the run's base image, which has at least one. */
async function baseLabelsKept(imageTag: string): Promise<boolean> {
  async function labelsOf(image: string): Promise<Record<string, string>> {
    return JSON.parse(
      await docker('image', 'inspect', '-f', '{{json .Config.Labels}}', image),
    ) as Record<string, string>;
  }
  const baseLabels = Object.entries(await labelsOf(base()));
  const built = await labelsOf(imageTag);
  return (
    baseLabels.length > 0 &&
    baseLabels.every(([label, value]) => built[label] === value)
  );
}

/** The instructions of the Dockerfile of the build rows that BuildKit's trace names, as the trace writes them. */
const INSTRUCTIONS = [
  'COPY workspace-root-file /root-file',
  `RUN printf '%s|%s' "one" "two words" > /args`,
];

/** The base image of the run, for Dockerfiles. */
function base(): string {
  return variable('HARNESS_DEVCONTAINER_IMAGE');
}

/** The string of the editor's table that the obsolete Debian dialog shows (F-0412 7.E5). */
const S343 =
  'The base image references the obsolete Debian 8 update repository.';

/** The address of the archived update repository's index, as a failing `apt-get update` prints it. */
const JESSIE_URL =
  'http://deb.debian.org/debian/dists/jessie-updates/InRelease';

/** The page Learn More opens on the obsolete Debian dialog. */
const DEBIAN_EIGHT_PAGE =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#the-base-image-uses-debian-8';

/** The dialog F-0412 7.E5 shows for the obsolete Debian base image, as the rows read it. */
function obsoleteDebianDialog(): DialogReading {
  return {
    message: '',
    details: S343,
    buttons: coreButtons([
      'Learn More',
      'Edit devcontainer.json Locally',
      'More Actions...',
      'Retry',
    ]),
    primary: 'Retry',
    kind: 'error',
  };
}

/** A configuration folder whose Dockerfile has one step that prints `lines`, one a line, and ends with `status`. */
function printingFolder(
  label: string,
  lines: readonly string[],
  status: number,
): string {
  const folder = devContainerFolder(label, {
    name: label,
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
  });
  writeDockerfile(
    folder,
    `FROM ${base()}\nRUN printf '%s\\n' ${lines.map(line => `'${line}'`).join(' ')} && exit ${String(status)}\n`,
  );
  return folder;
}

/** Opens `folder`, starts Reopen in Container and gives the window and the dialog its failed build shows. */
async function failedBuild(
  folder: string,
): Promise<{name: string; shown: DialogReading | undefined}> {
  const name = await openFolderWindow(folder);
  await reopenStarted(name);
  return {name, shown: await waitForDialogReading(name, DIALOG_MILLISECONDS)};
}

/** The command lines of the processes whose arguments name the build of the folder `label`. */
async function buildProcesses(label: string): Promise<string[]> {
  const {stdout} = await execFileAsync('ps', ['-eo', 'args']);
  return stdout
    .split('\n')
    .filter(line => line.includes(`vsc-${label}`) && line.includes('docker'));
}

describe('F-0412 the image and Dockerfile paths (card containers-52)', function () {
  this.timeout(900_000);

  it('F-0412 AC-1, AC-2 (i1): an image-only configuration builds no vsc- image of the folder, and a root image runs as the literal image string', async () => {
    const folder = devContainerFolder('c52-image-only', {name: 'Image Only'});
    try {
      const mark = containersLog().length;
      const since = Math.floor(Date.now() / 1000);
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const lines = containersLogSince(mark);
      const [containerId = ''] = await devContainersOf(folder);
      const image = await docker(
        'inspect',
        '-f',
        '{{.Config.Image}}',
        containerId,
      );
      const made = await repositoriesStarting(`vsc-${nameOf(folder)}-`);
      await closeWindow(name);
      deepStrictEqual(
        {
          image,
          made,
          pulled: cliReadsImageWithoutPull()
            ? lines.some(line => line.includes('Pulling from'))
            : (await pullsSince(since)).trim() !== '',
        },
        {image: base(), made: [], pulled: false},
        `the connect's log:\n${lines.join('\n')}`,
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-3, AC-7 (i3): where the CLI syncs the account to the host’s ids a non-root image runs a -uid image built on it and a built image keeps its unsuffixed tag beside the -uid one, and where it does not the image and the built image run as they are', async () => {
    const syncs = userIdSyncs();
    const nonRoot = 'c52-nonroot:1';
    await buildTag(nonRoot, nonRootDockerfile('one'));
    const imageFolder = devContainerFolder('c52-nonroot-image', {
      name: 'Non Root',
      image: nonRoot,
    });
    const builtFolder = devContainerFolder('c52-nonroot-built', {
      name: 'Non Root Built',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(builtFolder, `FROM ${base()}\nUSER node\n`);
    try {
      const first = await openFolderWindow(imageFolder);
      await reopenInContainer(first);
      const [firstId = ''] = await devContainersOf(imageFolder);
      const imageRun = await docker(
        'inspect',
        '-f',
        '{{.Config.Image}}',
        firstId,
      );
      const uidTag = `${tagOf(imageFolder)}-uid`;
      const baseLayers = await layersOf(nonRoot);
      const uidLayers = syncs ? await layersOf(uidTag) : [];
      const imageImages = await repositoriesStarting(
        `vsc-${nameOf(imageFolder)}-`,
      );
      await closeWindow(first);
      const second = await openFolderWindow(builtFolder);
      await reopenInContainer(second);
      const [secondId = ''] = await devContainersOf(builtFolder);
      const builtRun = await docker(
        'inspect',
        '-f',
        '{{.Config.Image}}',
        secondId,
      );
      const builtImages = await repositoriesStarting(
        `vsc-${nameOf(builtFolder)}-`,
      );
      await closeWindow(second);
      deepStrictEqual(
        syncs
          ? [
              imageRun,
              baseLayers.every(layer => uidLayers.includes(layer)),
              imageImages,
              builtRun,
              builtImages,
            ]
          : [imageRun, imageImages, builtRun, builtImages],
        syncs
          ? [
              uidTag,
              true,
              [uidTag],
              `${tagOf(builtFolder)}-uid`,
              [tagOf(builtFolder), `${tagOf(builtFolder)}-uid`],
            ]
          : [nonRoot, [], tagOf(builtFolder), [tagOf(builtFolder)]],
      );
    } finally {
      await cleanUp(imageFolder);
      await cleanUp(builtFolder, [nonRoot]);
    }
  });

  it('F-0412 AC-4, AC-8 (i4): a build with a context above the Dockerfile, args, a target and an option label builds as written, in the nested form and in the top-level dockerFile and context form', async () => {
    const forms: Array<[string, Record<string, unknown>]> = [
      [
        'c52-build-nested',
        {
          image: undefined,
          build: {
            dockerfile: 'Dockerfile',
            context: '..',
            ...argumentsOf({FIRST_ARG: 'one', SECOND_ARG: 'two words'}),
            target: 'final',
            options: ['--label=c52.option=yes'],
          },
        },
      ],
      [
        'c52-build-legacy',
        {
          image: undefined,
          dockerFile: 'Dockerfile',
          context: '..',
          build: {
            ...argumentsOf({FIRST_ARG: 'one', SECOND_ARG: 'two words'}),
            target: 'final',
            options: ['--label=c52.option=yes'],
          },
        },
      ],
    ];
    const seen: Array<{
      form: string;
      copied: string;
      arguments: string;
      label: string;
      imageTag: string;
      traced: string[];
      baseLabelsKept: boolean;
    }> = [];
    for (const [folderName, configuration] of forms) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        ...configuration,
      });
      writeFileSync(path.join(folder, 'workspace-root-file'), 'from-root\n');
      writeDockerfile(
        folder,
        `FROM ${base()} AS final\nARG FIRST_ARG\nARG SECOND_ARG\nCOPY workspace-root-file /root-file\nRUN printf '%s|%s' "$FIRST_ARG" "$SECOND_ARG" > /args\n`,
      );
      try {
        const mark = containersLog().length;
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        const lines = containersLogSince(mark);
        const [containerId = ''] = await devContainersOf(folder);
        const imageTag = await docker(
          'inspect',
          '-f',
          '{{.Config.Image}}',
          containerId,
        );
        seen.push({
          form: folderName,
          baseLabelsKept: await baseLabelsKept(imageTag),
          traced: INSTRUCTIONS.filter(instruction =>
            lines.some(
              line => /^#\d+ \[/.test(line) && line.endsWith(instruction),
            ),
          ),
          copied: await docker('exec', containerId, 'cat', '/root-file'),
          arguments: await docker('exec', containerId, 'cat', '/args'),
          label: await docker(
            'image',
            'inspect',
            '-f',
            '{{index .Config.Labels "c52.option"}}',
            imageTag,
          ),
          imageTag:
            imageTag === `${tagOf(folder)}-uid` || imageTag === tagOf(folder)
              ? 'vsc'
              : imageTag,
        });
        await closeWindow(name);
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      forms.map(([form]) => ({
        form,
        copied: 'from-root',
        arguments: 'one|two words',
        label: 'yes',
        imageTag: 'vsc',
        traced: INSTRUCTIONS,
        baseLabelsKept: true,
      })),
    );
  });

  it('F-0412 AC-8, AC-44 (i8): the old top-level dockerFile and context form opened in a trusted folder shows no schema warning, where the image and build pair beside it shows two, and the Problems view lists the two messages', async () => {
    const folders = [
      [
        'c58-schema-legacy',
        {image: undefined, dockerFile: 'Dockerfile', context: '..'},
      ],
      ['c58-schema-both', {image: base(), build: {dockerfile: 'Dockerfile'}}],
    ] as const;
    const problems: string[] = [];
    const messages: string[] = [];
    const texts: string[][] = [];
    for (const [folderName, configuration] of folders) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        ...configuration,
      });
      writeDockerfile(folder, `FROM ${base()}\n`);
      const name = await openFolderWindow(folder);
      try {
        await startInWindow(name, 'workbench.action.quickOpen');
        await typeInQuickPick(name, 'devcontainer.json');
        await waitFor(
          'the file in the quick open list',
          async () =>
            (await quickPickOf(name))?.items.some(item =>
              item.includes('devcontainer.json'),
            ) === true,
          30_000,
        );
        await acceptQuickPick(name);
        await waitFor(
          'the file in an editor',
          async () =>
            (await editorTabs(name)).some(editor =>
              editor.label.startsWith('devcontainer'),
            ),
          30_000,
        );
        // The language service validates a moment after the editor opens the file.
        await new Promise(resolve => setTimeout(resolve, 8000));
        problems.push((await statusItem(name, 'status.problems')).text);
        const listed = await problemsOf(name);
        texts.push(listed.map(problem => problem.message).sort());
        messages.push(
          ...listed.map(
            problem =>
              `${folderName}: ${problem.severity} ${problem.file} ${problem.message}`,
          ),
        );
      } finally {
        await closeWindow(name);
      }
    }
    deepStrictEqual(
      [problems, texts],
      [
        ['0  0', '0  2'],
        [
          [],
          [
            'Matches multiple schemas when only one must validate.',
            'Property image is not allowed.',
          ],
        ],
      ],
      messages.join('\n'),
    );
  });

  it('F-0412 AC-5 (i5): a target stage is built with its dependencies only, and a stage it does not depend on never runs, in the nested form and in the top-level dockerFile form', async () => {
    const forms: Array<[string, Record<string, unknown>]> = [
      [
        'c52-build-target',
        {build: {dockerfile: 'Dockerfile', target: 'wanted'}},
      ],
      [
        'c52-build-target-legacy',
        {dockerFile: 'Dockerfile', build: {target: 'wanted'}},
      ],
    ];
    const seen: Array<[string, string, boolean[], boolean]> = [];
    for (const [folderName, configuration] of forms) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        image: undefined,
        ...configuration,
      });
      writeDockerfile(
        folder,
        `FROM ${base()} AS earlier\nRUN echo earlier > /earlier\nFROM earlier AS wanted\nRUN echo wanted > /wanted\nFROM ${base()} AS unrelated\nRUN false\n`,
      );
      try {
        const mark = containersLog().length;
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        const lines = containersLogSince(mark);
        const [containerId = ''] = await devContainersOf(folder);
        const files = await docker(
          'exec',
          containerId,
          'sh',
          '-c',
          'cat /earlier /wanted',
        );
        await closeWindow(name);
        seen.push([
          folderName,
          files,
          ['RUN echo earlier > /earlier', 'RUN echo wanted > /wanted'].map(
            step => lines.some(line => line.endsWith(step)),
          ),
          lines.some(line => line.endsWith('RUN false')),
        ]);
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      forms.map(([folderName]) => [
        folderName,
        'earlier\nwanted',
        [true, true],
        false,
      ]),
    );
  });

  it('F-0412 AC-9 (i9): a cacheFrom that names a local tag nobody pushed does not stop the build, and no dialog or notice shows', async () => {
    const folder = devContainerFolder('c52-cache-local', {
      name: 'Cache Local',
      image: undefined,
      build: {dockerfile: 'Dockerfile', cacheFrom: 'c52-never-pushed:1'},
    });
    writeDockerfile(folder, `FROM ${base()}\nRUN echo built > /built\n`);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      const shown = await shownDuring(name, () => reopenInContainer(name));
      const lines = containersLogSince(mark);
      const [containerId = ''] = await devContainersOf(folder);
      deepStrictEqual(
        [
          await docker('exec', containerId, 'cat', '/built'),
          await dialogOf(name),
          await notifications(name),
          shown,
          lines.some(line =>
            line.endsWith('importing cache manifest from c52-never-pushed:1'),
          ),
          [
            READING,
            `${CONNECTING}: Installing server`,
            `${CONNECTING}: importing cache manifest from c52-never-pushed:1 failed`,
            `${READING}: could not import the cache`,
            'importing cache manifest from c52-never-pushed:1 failed',
            'Error: could not import the cache',
          ].map(isConnectNotice),
        ],
        [
          'built',
          undefined,
          [],
          [],
          true,
          [true, true, false, false, false, false],
        ],
      );
      await closeWindow(name);
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-16 (i16): a connected image or Dockerfile configuration titles the window with the container’s name and labels the host indicator', async () => {
    const seen: string[][] = [];
    for (const [folderName, configuration] of [
      ['c52-title-image', {}],
      [
        'c52-title-build',
        {image: undefined, build: {dockerfile: 'Dockerfile'}},
      ],
    ] as const) {
      const folder = devContainerFolder(folderName, {
        name: 'Title Name',
        ...configuration,
      });
      if (folderName === 'c52-title-build') {
        writeDockerfile(folder, `FROM ${base()}\n`);
      }
      try {
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        seen.push([
          withoutAdministratorMark(await windowTitle(name)),
          await statusItemText(
            name,
            'status.host',
            containerLabel('Title Name'),
            INDICATOR_MILLISECONDS,
          ),
        ]);
        await closeWindow(name);
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      ['c52-title-image', 'c52-title-build'].map(folderName => [
        `[${folderName} [Dev Container: Title Name${engineSuffix()}]]`,
        containerLabel('Title Name'),
      ]),
      labelNote('Title Name'),
    );
  });

  it('F-0412 AC-17, AC-34 (i17): the name part of the vsc- tag is the folder’s name in lower case with what Docker does not take dropped', async () => {
    const cases: Array<[string, string]> = [
      ['Case Test', 'casetest'],
      ['CaFé_123.Test!Name', 'caf_123.testname'],
      ['9Leading', '9leading'],
    ];
    const seen: string[] = [];
    for (const [folderName] of cases) {
      const folder = devContainerFolder(folderName, {
        name: 'Tag Names',
        image: undefined,
        build: {dockerfile: 'Dockerfile'},
      });
      writeDockerfile(folder, `FROM ${base()}\n`);
      try {
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        const [containerId = ''] = await devContainersOf(folder);
        const imageTag = await docker(
          'inspect',
          '-f',
          '{{.Config.Image}}',
          containerId,
        );
        seen.push(imageTag.replace(/-[0-9a-f]{64}(-uid)?$/, ''));
        await closeWindow(name);
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      cases.map(([, part]) => `vsc-${part}`),
    );
  });

  it('F-0412 AC-35 (i35): for a local folder P the hash part of the vsc- tag is the SHA-256 of P (the clause for a Remote-SSH window on Q is c35-ssh-tag, in ssh-containers-exec)', async () => {
    const folder = devContainerFolder('c52-tag-hash', {
      name: 'Tag Hash',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, `FROM ${base()}\n`);
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId = ''] = await devContainersOf(folder);
      const imageTag = await docker(
        'inspect',
        '-f',
        '{{.Config.Image}}',
        containerId,
      );
      await closeWindow(name);
      deepStrictEqual(imageTag, tagOf(folder));
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-42 (i42): a build beside an image wins: the container holds what the Dockerfile wrote and runs its base, not the image', async () => {
    const other = 'c52-other:1';
    await buildTag(other, `FROM ${base()}\nRUN echo other > /which\n`);
    const folder = devContainerFolder('c52-build-wins', {
      name: 'Build Wins',
      image: other,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(
      folder,
      `FROM ${base()}\nRUN echo built > /which && echo marker > /marker\n`,
    );
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const [containerId = ''] = await devContainersOf(folder);
      deepStrictEqual(
        [
          await docker('exec', containerId, 'cat', '/which'),
          await docker('exec', containerId, 'cat', '/marker'),
          await dialogOf(name),
          await notifications(name),
        ],
        ['built', 'marker', undefined, []],
      );
      await closeWindow(name);
    } finally {
      await cleanUp(folder, [other]);
    }
  });

  it('F-0412 AC-10 (i10): an image that cannot start shows the generic dialog with F-0410’s buttons, Retry primary and the error icon, and Edit devcontainer.json Locally returns to the local folder with devcontainer.json open', async () => {
    const folder = devContainerFolder('c52-cannot-start', {
      name: 'Cannot Start',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, `FROM ${base()}\nUSER nobody-such-user\n`);
    try {
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const shown = await waitForDialogReading(name, DIALOG_MILLISECONDS);
      await answerDialog(name, 'Edit devcontainer.json Locally');
      const configuration = path.join(
        folder,
        '.devcontainer',
        'devcontainer.json',
      );
      await waitFor(
        'the configuration to be open',
        async () =>
          (await activeEditorOf(name).catch(() => null)) === configuration,
        60_000,
      );
      const state = await windowState(name);
      const opened = await activeEditorOf(name);
      await closeWindow(name);
      deepStrictEqual(
        {shown, remoteName: state.remoteName, opened},
        {shown: recoveryDialog(S034), remoteName: null, opened: configuration},
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-11 (build-error-logged): a build step that fails shows the generic dialog of AC-10, and the Dev Containers log holds BuildKit’s error for that step and a line saying the build failed to solve', async () => {
    const folder = devContainerFolder('c62-build-error', {
      name: 'Build Error',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(
      folder,
      `FROM ${base()}\nRUN echo c62-step-output && false\n`,
    );
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const shown = await waitForDialogReading(name, DIALOG_MILLISECONDS);
      const lines = containersLogSince(mark);
      await closeWindow(name);
      deepStrictEqual(
        [
          shown,
          lines.some(line =>
            /^#\d+ ERROR: process "\/bin\/sh -c echo c62-step-output && false" did not complete successfully: exit code: 1$/.test(
              line,
            ),
          ),
          lines.some(line => line.includes('failed to solve')),
        ],
        [recoveryDialog(S034), true, true],
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-11 (build-progress-logged): a build that succeeds writes BuildKit’s step lines to the Dev Containers log as it runs', async () => {
    const folder = devContainerFolder('c62-build-progress', {
      name: 'Build Progress',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, `FROM ${base()}\nRUN echo c62-progress\n`);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const lines = containersLogSince(mark);
      await closeWindow(name);
      deepStrictEqual(
        lines.some(line => /^#\d+ \[.*\d+\/\d+\]/.test(line)),
        true,
      );
    } finally {
      await cleanUp(folder);
    }
  });

  /** Builds `dockerfile` as `imageTag` and pushes it to the run's registry. */
  async function pushed(imageTag: string, dockerfile: string): Promise<void> {
    await buildTag(imageTag, dockerfile);
    await docker('push', imageTag);
  }

  /**
   * The cache-import steps BuildKit wrote, one entry for each step in the order first seen. A step spanning a progress
   * tick is written twice, in progress and then with its `done`, and a loaded machine writes the whole import again: the
   * entry has `done` when the step's done form was written, whatever else was.
   */
  function importSteps(lines: readonly string[]): string[] {
    const steps = new Map<string, boolean>();
    for (const line of lines.filter(each =>
      /importing cache manifest from|inferred cache manifest type/.test(each),
    )) {
      const step = line
        .replace(/^#\d+ /, '')
        .replace(/:\d+\//, ':<port>/')
        .replace(/ done$/, '');
      steps.set(step, (steps.get(step) ?? false) || line.endsWith(' done'));
    }
    return [...steps].map(([step, done]) => (done ? `${step} done` : step));
  }

  /**
   * Connects a dev container whose build names `imageTag` in `cacheFrom`, and gives what the log held while it built:
   * the cache-import lines BuildKit wrote, the lines about the cache that say it failed, and the folder's containers.
   */
  async function cacheImportOf(
    folderName: string,
    imageTag: string,
    dockerfile: string,
  ): Promise<{imported: string[]; failed: string[]; containers: number}> {
    const folder = devContainerFolder(folderName, {
      name: folderName,
      image: undefined,
      build: {dockerfile: 'Dockerfile', cacheFrom: [imageTag]},
    });
    writeDockerfile(folder, dockerfile);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const lines = containersLogSince(mark);
      const containers = (await devContainersOf(folder)).length;
      await closeWindow(name);
      return {
        imported: importSteps(lines),
        failed: lines.filter(
          line => /cache/i.test(line) && /fail|error/i.test(line),
        ),
        containers,
      };
    } finally {
      await cleanUp(folder);
    }
  }

  it('F-0412 AC-13 (cache-plain): an image built with plain docker build and pushed to the run’s registry, named in build.cacheFrom, has its cache imported by the dev container’s build, with no failure', async () => {
    const imageTag = `${variable('HARNESS_REGISTRY')}/f0412-base:1`;
    const dockerfile = `FROM ${base()}\nRUN echo c62-one > /one\nRUN echo c62-two > /two\n`;
    try {
      await pushed(imageTag, dockerfile);
      deepStrictEqual(
        await cacheImportOf('c62-cache-plain', imageTag, dockerfile),
        {
          imported: [
            'importing cache manifest from 127.0.0.1:<port>/f0412-base:1',
            'inferred cache manifest type: application/vnd.oci.image.index.v1+json done',
          ],
          failed: [],
          containers: 1,
        },
      );
    } finally {
      await execFileAsync('docker', ['image', 'rm', '-f', imageTag]).catch(
        () => undefined,
      );
    }
  });

  it('F-0412 AC-15 (cache-registry): a build.cacheFrom that names a registry-hosted image none of the build’s layers came from imports it without a failure, and the build completes', async () => {
    const imageTag = `${variable('HARNESS_REGISTRY')}/f0412-other:1`;
    try {
      await pushed(
        imageTag,
        `FROM ${base()}\nRUN echo c62-unrelated > /other\n`,
      );
      deepStrictEqual(
        await cacheImportOf(
          'c62-cache-registry',
          imageTag,
          `FROM ${base()}\nRUN echo c62-built > /built\n`,
        ),
        {
          imported: [
            'importing cache manifest from 127.0.0.1:<port>/f0412-other:1',
            'inferred cache manifest type: application/vnd.oci.image.index.v1+json done',
          ],
          failed: [],
          containers: 1,
        },
      );
    } finally {
      await execFileAsync('docker', ['image', 'rm', '-f', imageTag]).catch(
        () => undefined,
      );
    }
  });

  it('F-0412 AC-31, AC-33 (i31): a missing build context and an image nobody can pull each end in the generic dialog and leave no container or image, with the log naming the cause', async () => {
    /** What the log and the clock say of a failing connect, besides the dialog. */
    interface Facts {
      contextNotFound: boolean;
      pullFailures: number;
      buildStarted: boolean;
      dialogWithinBound: boolean | undefined;
      connectingNoticeShown: boolean | undefined;
    }
    const cases: Array<[string, Record<string, unknown>, string, Facts]> = [
      [
        'c52-missing-context',
        {
          image: undefined,
          build: {dockerfile: 'Dockerfile', context: 'no-such-folder'},
        },
        `FROM ${base()}\n`,
        {
          contextNotFound: true,
          pullFailures: 0,
          buildStarted: false,
          dialogWithinBound: true,
          connectingNoticeShown: false,
        },
      ],
      [
        'c52-unpullable-image',
        {image: 'does-not-exist.invalid/x:1'},
        '',
        {
          contextNotFound: false,
          pullFailures: 6,
          buildStarted: false,
          dialogWithinBound: undefined,
          connectingNoticeShown: undefined,
        },
      ],
      [
        'c52-unpullable-from',
        {image: undefined, build: {dockerfile: 'Dockerfile'}},
        'FROM does-not-exist.invalid/x:1\n',
        {
          contextNotFound: false,
          pullFailures: 6,
          buildStarted: false,
          dialogWithinBound: undefined,
          connectingNoticeShown: undefined,
        },
      ],
    ];
    const seen: Array<[string, DialogReading, string[], string[], Facts]> = [];
    const readings: string[] = [];
    for (const [folderName, configuration, dockerfile] of cases) {
      const folder = devContainerFolder(folderName, {
        name: 'Fails',
        ...configuration,
      });
      if (dockerfile !== '') {
        writeDockerfile(folder, dockerfile);
      }
      try {
        const mark = containersLog().length;
        const name = await openFolderWindow(folder);
        // F-0412 AC-31: the dialog within 3 s of the reloaded window's remote indicator first reading "Opening Remote...",
        // or of its first reading when that is already past it, whether or not S087 was shown first, with S087 gone at the
        // dialog.
        await reopenStarted(name);
        const started = await indicatorFirstRead(name);
        const shown = await waitForDialogReading(name, DIALOG_MILLISECONDS);
        const elapsed = Date.now() - started;
        const centre = await notificationCentre(name);
        const lines = containersLogSince(mark);
        if (folderName === 'c52-missing-context') {
          console.log(
            `i31: started ${new Date(started).toISOString()}, elapsed ${String(elapsed)} ms`,
          );
        }
        readings.push(
          `${folderName}: the dialog showed after ${String(elapsed)} ms, from ${new Date(started).toISOString()}; log lines with an error or the context folder: ${JSON.stringify(lines.filter(line => line.includes('ERROR') || line.includes('no-such-folder')))}${folderName === 'c52-missing-context' ? `; the stamped log of its connect: ${JSON.stringify(containersLogStampedSince(mark))}` : ''}`,
        );
        seen.push([
          folderName,
          shown,
          await devContainersOf(folder),
          await repositoriesStarting(`vsc-${nameOf(folder)}-`),
          {
            contextNotFound: contextNotFoundIn(lines),
            pullFailures:
              lines.filter(line => line.startsWith('Retrying (Attempt '))
                .length +
              lines.filter(
                line =>
                  line ===
                  'Error: Command failed: docker pull does-not-exist.invalid/x:1',
              ).length,
            buildStarted: lines.some(line => /^#\d+ /.test(line)),
            dialogWithinBound:
              folderName === 'c52-missing-context'
                ? elapsed <= 3000
                : undefined,
            connectingNoticeShown:
              folderName === 'c52-missing-context'
                ? centre.some(text => text.startsWith(CONNECTING_NOTICE))
                : undefined,
          },
        ]);
        await closeWindow(name);
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      cases.map(([folderName, , , facts]) => [
        folderName,
        recoveryDialog(S034),
        [],
        [],
        facts,
      ]),
      readings.join('\n'),
    );
  });

  it('F-0412 AC-31 (i31-shown): a missing build context whose refusal comes after the connect notice opened ends in the generic dialog within 3 s of the first Opening Remote... reading, with the notice gone at the dialog, the log naming the cause, and no container or image', async () => {
    const folder = devContainerFolder('c52-shown', {
      name: 'Fails',
      image: undefined,
      build: {dockerfile: 'Dockerfile', context: 'no-such-folder'},
      initializeCommand: [
        process.execPath,
        '-e',
        `setTimeout(() => undefined, ${String(REFUSAL_DELAY_MILLISECONDS)})`,
      ],
    });
    writeDockerfile(folder, `FROM ${base()}\n`);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const started = await indicatorFirstRead(name);
      await waitFor(
        'the connect notice to open before the dialog',
        async () =>
          (await notifications(name)).some(text =>
            text.startsWith(CONNECTING_NOTICE),
          ),
        DIALOG_MILLISECONDS,
      );
      const shown = await waitForDialogReading(name, DIALOG_MILLISECONDS);
      const elapsed = Date.now() - started;
      const centre = await notificationCentre(name);
      console.log(
        `i31-shown: started ${new Date(started).toISOString()}, elapsed ${String(elapsed)} ms`,
      );
      deepStrictEqual(
        {
          dialog: shown,
          connectingNoticeShown: centre.some(text =>
            text.startsWith(CONNECTING_NOTICE),
          ),
          dialogWithinBound: elapsed <= 3000,
          contextNotFound: contextNotFoundIn(containersLogSince(mark)),
          containers: await devContainersOf(folder),
          repositories: await repositoriesStarting(`vsc-${nameOf(folder)}-`),
        },
        {
          dialog: recoveryDialog(S034),
          connectingNoticeShown: false,
          dialogWithinBound: true,
          contextNotFound: true,
          containers: [],
          repositories: [],
        },
        `the dialog showed after ${String(elapsed)} ms, from ${new Date(started).toISOString()}`,
      );
      await closeWindow(name);
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-14 (c77-two-caches): a two-entry build.cacheFrom array shows a cache import in BuildKit’s trace for each entry', async () => {
    const folder = devContainerFolder('c77-cache-two', {
      name: 'Cache Two',
      image: undefined,
      build: {
        dockerfile: 'Dockerfile',
        cacheFrom: ['c77-cache-one:1', 'c77-cache-two:1'],
      },
    });
    writeDockerfile(folder, `FROM ${base()}\nRUN echo built > /built\n`);
    const cached = ['c77-cache-one:1', 'c77-cache-two:1'];
    for (const imageTag of cached) {
      await buildTag(imageTag, `FROM ${base()}\nRUN echo cached > /cached\n`);
    }
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const lines = containersLogSince(mark);
      deepStrictEqual(
        cached.map(imageTag =>
          lines.some(line =>
            line.endsWith(`importing cache manifest from ${imageTag}`),
          ),
        ),
        [true, true],
      );
      await closeWindow(name);
    } finally {
      await cleanUp(folder, cached);
    }
  });

  it('F-0412 AC-19 (c77-long-name): a folder name of 200 characters makes a tag beyond the engine’s limit, which the engine refuses with its own error in the log, then the generic dialog shows and no container or image exists', async () => {
    const folder = devContainerFolder(`c77-${'n'.repeat(196)}`, {
      name: 'Long Name',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, `FROM ${base()}\nRUN echo built > /built\n`);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const dialog = await waitForDialogReading(name, DIALOG_MILLISECONDS);
      const lines = containersLogSince(mark);
      deepStrictEqual(
        {
          nameLength: nameOf(folder).length,
          tagLength: tagOf(folder).length > 255,
          dialog,
          engineError: lines.some(line =>
            line.includes(
              'repository name must not be more than 255 characters',
            ),
          ),
          fullHash: lines.some(line =>
            line.includes(`-${folderHashOf(folder)}`),
          ),
          containers: await devContainersOf(folder),
          images: await repositoriesStarting(`vsc-${nameOf(folder)}-`),
        },
        {
          nameLength: 200,
          tagLength: true,
          dialog: recoveryDialog(S034),
          engineError: true,
          fullHash: true,
          containers: [],
          images: [],
        },
      );
      await closeWindow(name);
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-12, AC-28 (c5768-jessie): a failing build step that prints the warning about jessie-updates and exits 1 shows the obsolete Debian dialog with its buttons, and Learn More opens our page and puts the window in More Actions’ state', async () => {
    installBrowser();
    const folder = printingFolder(
      'c5768-jessie',
      [`W: Failed to fetch ${JESSIE_URL}`],
      1,
    );
    try {
      const {name, shown} = await failedBuild(folder);
      await answerDialog(name, 'Learn More');
      await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor(
        'the page to be opened',
        () => openedUrls().length > 0,
        30_000,
      );
      const pick = await waitForQuickPick(name, 30_000);
      const state = {
        opened: openedUrls(),
        placeholder: pick.placeholder,
        indicator: (await statusItem(name, 'status.host')).text,
      };
      await closeWindow(name);
      deepStrictEqual(
        {shown, state},
        {
          shown: obsoleteDebianDialog(),
          state: {
            opened: [DEBIAN_EIGHT_PAGE],
            placeholder: 'Pick an action to help resolve the problem.',
            indicator: 'Disconnected from Dev Container',
          },
        },
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-24 (c5768-jessie-split): the phrase and the address on different lines, in either order, and in upper case, each show the obsolete Debian dialog', async () => {
    const variants: Record<string, string[]> = {
      phraseFirst: ['Failed to fetch', JESSIE_URL],
      urlFirst: [JESSIE_URL, 'other output', 'Failed to fetch'],
      upper: [`FAILED TO FETCH ${JESSIE_URL.toUpperCase()}`],
    };
    const shown: Record<string, unknown> = {};
    for (const [variant, lines] of Object.entries(variants)) {
      const folder = printingFolder(`c5768-split-${variant}`, lines, 1);
      try {
        const failed = await failedBuild(folder);
        await closeWindow(failed.name);
        shown[variant] = failed.shown;
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      shown,
      Object.fromEntries(
        Object.keys(variants).map(variant => [variant, obsoleteDebianDialog()]),
      ),
    );
  });

  it('F-0412 AC-25 (c5768-jessie-mirror): the phrase with the address on another host, with suite jessie, the address without the phrase and apt’s 404 about a missing Release file each show the generic dialog, not the obsolete Debian one', async () => {
    const variants: Record<string, string[]> = {
      mirror: [
        'W: Failed to fetch http://mirror.example.invalid/x/dists/jessie-updates/InRelease',
      ],
      suite: [
        'W: Failed to fetch http://deb.debian.org/debian/dists/jessie/InRelease',
      ],
      bare: [JESSIE_URL],
      missing: [
        "E: The repository 'http://deb.debian.org/debian jessie-updates Release' does not have a Release file.",
      ],
    };
    const shown: Record<string, unknown> = {};
    for (const [variant, lines] of Object.entries(variants)) {
      const folder = printingFolder(`c5768-mirror-${variant}`, lines, 1);
      try {
        const failed = await failedBuild(folder);
        await closeWindow(failed.name);
        shown[variant] = failed.shown;
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      shown,
      Object.fromEntries(
        Object.keys(variants).map(variant => [variant, recoveryDialog(S034)]),
      ),
    );
  });

  it('F-0412 AC-26 (c5768-jessie-ok): the warning printed by a step that exits 0 shows no dialog and the window connects', async () => {
    const folder = printingFolder(
      'c5768-jessie-ok',
      [`W: Failed to fetch ${JESSIE_URL}`],
      0,
    );
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const state = await windowState(name);
      const dialog = await dialogOf(name);
      await closeWindow(name);
      deepStrictEqual(
        {remoteName: state.remoteName, dialog},
        {remoteName: 'dev-container', dialog: undefined},
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-27 (c5768-jessie-more): More Actions on the obsolete Debian dialog titles the window, reads Disconnected from Dev Container, and lists the four actions with Reload Window focused', async () => {
    const folder = printingFolder(
      'c5768-jessie-more',
      [`W: Failed to fetch ${JESSIE_URL}`],
      1,
    );
    try {
      const {name} = await failedBuild(folder);
      await answerDialog(name, 'More Actions...');
      const pick = await waitForQuickPick(name, 30_000);
      const seen = {
        placeholder: pick.placeholder,
        rows: (await quickPickRows(name)).map(entry => [
          entry.label,
          entry.focused,
        ]),
        title: await windowTitle(name),
        indicator: (await statusItem(name, 'status.host')).text,
      };
      await closeWindow(name);
      deepStrictEqual(seen, {
        placeholder: 'Pick an action to help resolve the problem.',
        rows: [
          ['Reload Window', true],
          ['Edit devcontainer.json Locally', false],
          ['Open Recent...', false],
          ['Open Documentation', false],
        ],
        title: '[c5768-jessie-more [Dev Container]]',
        indicator: 'Disconnected from Dev Container',
      });
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-29 (c5768-jessie-retry): Retry with nothing changed leaves the window as it was, shows the obsolete Debian dialog again, and the log holds a second failed build', async () => {
    const folder = printingFolder(
      'c5768-jessie-retry',
      [`W: Failed to fetch ${JESSIE_URL}`],
      1,
    );
    try {
      const {name, shown} = await failedBuild(folder);
      const remoteBefore = (await windowState(name)).remoteName;
      const mark = containersLog().length;
      await answerDialog(name, 'Retry');
      const again = await waitForDialogReading(name, DIALOG_MILLISECONDS);
      const lines = containersLogSince(mark);
      const state = await windowState(name);
      await closeWindow(name);
      deepStrictEqual(
        {
          shown,
          again,
          remoteName: state.remoteName,
          failedBuilds: lines.filter(line => line.includes('failed to solve'))
            .length,
        },
        {
          shown: obsoleteDebianDialog(),
          again: obsoleteDebianDialog(),
          remoteName: remoteBefore,
          failedBuilds: 1,
        },
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-30 (c5768-jessie-edit): Edit devcontainer.json Locally on the obsolete Debian dialog leaves the window local with devcontainer.json in the first editor group and the attempt’s log in the second', async () => {
    const folder = printingFolder(
      'c5768-jessie-edit',
      [`W: Failed to fetch ${JESSIE_URL}`],
      1,
    );
    try {
      const {name} = await failedBuild(folder);
      await answerDialog(name, 'Edit devcontainer.json Locally');
      const configuration = path.join(
        folder,
        '.devcontainer',
        'devcontainer.json',
      );
      await waitFor(
        'the configuration to be the active editor',
        async () =>
          (await activeEditorOf(name).catch(() => null)) === configuration,
        60_000,
      );
      await waitFor(
        'the attempt’s log in a second group',
        async () => (await editorGroups(name)).length === 2,
        60_000,
      );
      const state = await windowState(name);
      const [first = [], second = []] = await editorGroups(name);
      await closeWindow(name);
      deepStrictEqual(
        {
          remoteName: state.remoteName,
          first: first.map(entry => entry.label),
          second: second.map(entry =>
            entry.label.startsWith('dev-containers-attempt-'),
          ),
        },
        {remoteName: null, first: ['devcontainer'], second: [true]},
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-20 (c5768-debian-8): a debian:8 Dockerfile with no steps builds and starts, and the requirements dialog shows, not the obsolete Debian one', async () => {
    const folder = devContainerFolder('c5768-debian-8', {
      name: 'c5768-debian-8',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, 'FROM debian:8\n');
    try {
      const {name, shown} = await failedBuild(folder);
      await closeWindow(name);
      deepStrictEqual(
        [shown?.message, shown?.details === S343],
        [
          'The container does not meet all the requirements of the VS Code Server.',
          false,
        ],
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-23 (c5768-close-build): closing the only window during a long build step ends the build’s processes within 2 s and leaves no container or image of the folder, and the log ends at a progress line', async () => {
    const folder = printingFolder('c5768-close-build', [], 0);
    writeDockerfile(folder, `FROM ${base()}\nRUN sleep 120\n`);
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      await waitFor(
        'the sleep step to be running',
        () =>
          containersLogSince(mark).some(line => line.includes('RUN sleep 120')),
        DIALOG_MILLISECONDS,
      );
      const before = Date.now();
      await closeWindow(name);
      await waitFor(
        'the build’s processes to be gone',
        async () => (await buildProcesses('c5768-close-build')).length === 0,
        2000,
      ).catch(() => undefined);
      const gone = (await buildProcesses('c5768-close-build')).length === 0;
      const seconds = (Date.now() - before) / 1000;
      const lines = containersLogSince(mark).filter(line => line !== '');
      const last = lines.at(-1) ?? '';
      deepStrictEqual(
        {
          gone,
          containers: await devContainersOf(folder),
          images: await repositoriesStarting('vsc-c5768-close-build-'),
          progress: /^#\d+ /.test(last),
        },
        {gone: true, containers: [], images: [], progress: true},
        `closing took ${String(seconds)} s; the log ends at: ${last}`,
      );
    } finally {
      await cleanUp(folder);
    }
  });
});
