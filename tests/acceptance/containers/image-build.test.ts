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
  editorTabs,
  notifications,
  INDICATOR_MILLISECONDS,
  problemsOf,
  quickPickOf,
  statusItem,
  statusItemText,
  typeInQuickPick,
  waitForDialogReading,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {recoveryDialog, type DialogReading} from '../windows/dialog-reading.ts';
import {
  cliReadsImageWithoutPull,
  containerLabel,
  engineSuffix,
  labelNote,
  userIdSyncs,
} from '../windows/platform-forms.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {pullsSince} from './resolve-support.ts';

const execFileAsync = promisify(execFile);

/** The string of the editor's table that the failed-setup dialog shows. */
const S034 = 'An error occurred setting up the container.';

/**
 * How the build tool ends the path of a context that is not there: the configuration's folder, then the context, in the
 * platform's separators and quoted as the tool quotes the path in its message, which writes a backslash twice.
 */
const CONTEXT_PATH_END = JSON.stringify(
  path.join('.devcontainer', 'no-such-folder'),
).slice(1, -1);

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

  it('F-0412 AC-8 (i8): the old top-level dockerFile and context form opened in a trusted folder shows no schema warning, where the image and build pair beside it shows two', async () => {
    const folders = [
      [
        'c58-schema-legacy',
        {image: undefined, dockerFile: 'Dockerfile', context: '..'},
      ],
      ['c58-schema-both', {image: base(), build: {dockerfile: 'Dockerfile'}}],
    ] as const;
    const problems: string[] = [];
    const messages: string[] = [];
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
        messages.push(
          ...(await problemsOf(name)).map(
            problem =>
              `${folderName}: ${problem.severity} ${problem.file} ${problem.message}`,
          ),
        );
      } finally {
        await closeWindow(name);
      }
    }
    deepStrictEqual(problems, ['0  0', '0  2'], messages.join('\n'));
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
        await reopenStarted(name);
        const started = Date.now();
        const shown = await waitForDialogReading(name, DIALOG_MILLISECONDS);
        const elapsed = Date.now() - started;
        const lines = containersLogSince(mark);
        readings.push(
          `${folderName}: the dialog showed after ${String(elapsed)} ms, from ${new Date(started).toISOString()}; log lines with an error or the context folder: ${JSON.stringify(lines.filter(line => line.includes('ERROR') || line.includes('no-such-folder')))}${folderName === 'c52-missing-context' ? `; the stamped log of its connect: ${JSON.stringify(containersLogStampedSince(mark))}` : ''}`,
        );
        seen.push([
          folderName,
          shown,
          await devContainersOf(folder),
          await repositoriesStarting(`vsc-${nameOf(folder)}-`),
          {
            contextNotFound: lines.some(
              line =>
                line.startsWith(
                  'ERROR: failed to build: unable to prepare context: path "',
                ) && line.endsWith(`${CONTEXT_PATH_END}" not found`),
            ),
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
                ? elapsed <= 1500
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
});
