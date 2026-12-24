import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createServer, type AddressInfo} from 'node:net';
import path from 'node:path';
import {
  activeEditorOf,
  closeWindow,
  containersLog,
  containersLogSince,
  devContainersOf,
  inWindow,
  nextEmptyWindow,
  openWindowNames,
  reopenStarted,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  openedByQuickOpen,
  openFolderWindow,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  answerDialogAt,
  dialogHasMessageLine,
  dialogOf,
  editorTabs,
  pressEscape,
  notifications,
  primaryButtonOf,
  problemsOf,
  statusBarText,
  titledPagesAt,
  waitForDialog,
  waitForDialogElsewhere,
  windowTitle,
} from '../windows/renderer.ts';
import {forbiddenShown} from '../windows/compose-forbidden.ts';
import {
  builtServiceLines,
  composeContainersOfRun,
  composeFolder,
  composeNetworks,
  containerNamesOf,
  derivedImagesOf,
  FEW_SECONDS,
  docker,
  type ComposeFolderOptions,
  printedIn,
  removeComposeContainers,
  serviceContainerOf,
  serviceLines,
  volumeNamesOf,
  withComposeString,
} from '../windows/compose-support.ts';
import {indicatorMenu} from '../windows/authoring-support.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

/** The generic dialog of a setup that fails (F-0410's). */
const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** The detail of the dialog of a start that fails because a host port is taken (S019). */
const PORT_IN_USE =
  'A port the container is setup to bind to is already in use. See the Dev Containers terminal for details.';

/** The text of the S412 dialog. */
const S412 = 'Workspace folder not specified in devcontainer.json.';

/** What a window shows of its place after a dialog is gone. */
async function placeOf(name: string): Promise<{
  remote: string | null | undefined;
  editor: string | null | undefined;
  preview: boolean | undefined;
  indicator: string;
}> {
  const state = await windowState(name).catch(() => undefined);
  return {
    remote: state?.remoteName,
    editor: state?.activeTab?.uri,
    preview: state?.activeTab?.preview,
    indicator: await statusBarText(name, 'status.host').catch(() => ''),
  };
}

/** The `[severity, message]` of the problems the editor lists for the configuration file of window `name`, once two reads 2 s apart agree, sorted. */
async function configurationProblemsOf(name: string): Promise<string[][]> {
  async function read(): Promise<string[][]> {
    return (await problemsOf(name))
      .filter(problem => problem.file === '.devcontainer/devcontainer.json')
      .map(problem => [problem.severity, problem.message])
      .sort((left, right) => left.join().localeCompare(right.join()));
  }
  let last = JSON.stringify(await read());
  await waitFor(
    'the problems of the configuration file to stop changing',
    async () => {
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const now = JSON.stringify(await read());
      const settled = now === last && now !== '[]';
      last = now;
      return settled;
    },
    60_000,
  );
  return JSON.parse(last) as string[][];
}

/** What a container made by F-0412's own paths shows of a Compose configuration beside `image` or `build`. */
async function nonComposeReadOf(
  containerId: string,
  folderName: string,
  logLines: readonly string[],
): Promise<{
  imageIsFromTheImagePath: boolean;
  composeStep: string[];
  composeLabels: string[];
  workspaceMounts: string[];
}> {
  function inspected(format: string): Promise<string> {
    return docker('inspect', '-f', format, containerId);
  }
  const labels = JSON.parse(
    await inspected('{{json .Config.Labels}}'),
  ) as Record<string, string>;
  const mounts = JSON.parse(await inspected('{{json .Mounts}}')) as Array<{
    Destination: string;
  }>;
  const configuredImage = await inspected('{{.Config.Image}}');
  const imageId = await inspected('{{.Image}}');
  const derived = await derivedImagesOf(folderName);
  return {
    imageIsFromTheImagePath:
      configuredImage === variable('HARNESS_DEVCONTAINER_IMAGE') ||
      derived.some(derivedId => imageId.includes(derivedId)),
    composeStep: logLines.filter(line =>
      /\bdocker(?:-compose| compose)\s/u.test(line),
    ),
    composeLabels: Object.keys(labels).filter(key =>
      key.startsWith('com.docker.compose.'),
    ),
    workspaceMounts: mounts
      .map(mount => mount.Destination)
      .filter(destination => destination.startsWith('/workspace')),
  };
}

describe('the checks of a Compose configuration before and while it connects (card containers-143, part B)', function () {
  this.timeout(300_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0301 AC-20, AC-63, F-0411 AC-17, AC-39 (c143-workspace-folder): a Compose configuration with no workspaceFolder, or an empty one, shows S412 with its buttons, Open devcontainer.json primary, before anything is created and no connecting notification; Open opens the file as a preview with the window local, and on the second run Cancel opens no editor and leaves the window local with its ordinary title and no Disconnected status', async () => {
    const results: unknown[] = [];
    for (const [label, configuration] of [
      ['absent', {workspaceFolder: undefined}],
      ['empty', {workspaceFolder: ''}],
    ] as const) {
      const folder = composeFolder({
        name: `c143-wf-${label}`,
        place: 'devcontainer',
        configuration,
      });
      const name = await openFolderWindow(folder);
      const titleBefore = await windowTitle(name);
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialog = await waitForDialog(name, 60_000);
      const primary = await primaryButtonOf(name);
      const shown = [dialog.message, dialog.details].filter(
        line => line !== '',
      );
      const connecting = (await notifications(name)).filter(text =>
        text.includes('Connecting'),
      );
      const titleOpen = await windowTitle(name);
      await answerDialog(name, 'Open devcontainer.json');
      await running.catch(() => undefined);
      const afterOpen = await placeOf(name);
      const tabsOpen = await editorTabs(name);
      const again = inWindow(name, 'remote-containers.reopenInContainer');
      again.catch(() => undefined);
      await waitForDialog(name, 60_000);
      await answerDialog(name, 'Cancel');
      await again.catch(() => undefined);
      const afterCancel = await placeOf(name);
      const tabsCancel = await editorTabs(name);
      const titleAfterCancel = await windowTitle(name);
      results.push({
        label,
        shown,
        buttons: dialog.buttons,
        primary,
        quiet: connecting,
        titled: titleOpen === titleBefore && titleAfterCancel === titleBefore,
        opened: tabsOpen,
        unchanged: JSON.stringify(tabsCancel) === JSON.stringify(tabsOpen),
        remote: afterOpen.remote,
        cancelledRemote: afterCancel.remote,
        detached: afterCancel.indicator.includes(
          'Disconnected from Dev Container',
        ),
        containers: await composeContainersOfRun(),
      });
      await closeWindow(name);
    }
    deepStrictEqual(
      results,
      ['absent', 'empty'].map(label => ({
        label,
        shown: [S412],
        buttons: coreButtons(['Cancel', 'Open devcontainer.json']),
        primary: 'Open devcontainer.json',
        quiet: [],
        titled: true,
        opened: [
          {
            label: 'devcontainer',
            active: true,
            preview: true,
            dirty: false,
          },
        ],
        unchanged: true,
        remote: null,
        cancelledRemote: null,
        detached: false,
        containers: [],
      })),
    );
  });

  it('F-0301 AC-77 (c3575-root-workspace-folder): a Compose configuration with no workspaceFolder stored as a root .devcontainer.json shows S412 with the primary button "Open devcontainer.json", not the file’s base name, and Open opens the root file as the active preview with the window local', async () => {
    const folder = composeFolder({
      name: 'c3575-root',
      place: 'root',
      configuration: {workspaceFolder: undefined},
    });
    const name = await openFolderWindow(folder);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const dialog = await waitForDialog(name, 60_000);
    const primary = await primaryButtonOf(name);
    await answerDialog(name, 'Open devcontainer.json');
    await running.catch(() => undefined);
    await waitFor(
      'the root file to open',
      async () => (await activeEditorOf(name)) !== null,
      60_000,
    );
    const record = {
      shown: [dialog.message, dialog.details].filter(line => line !== ''),
      buttons: dialog.buttons,
      primary,
      editor: await activeEditorOf(name),
      tabs: await editorTabs(name),
      remote: (await placeOf(name)).remote,
      containers: await composeContainersOfRun(),
    };
    await closeWindow(name);
    deepStrictEqual(record, {
      shown: [S412],
      buttons: coreButtons(['Cancel', 'Open devcontainer.json']),
      primary: 'Open devcontainer.json',
      editor: path.join(folder, '.devcontainer.json'),
      tabs: [
        {label: '.devcontainer', active: true, preview: true, dirty: false},
      ],
      remote: null,
      containers: [],
    });
  });

  it('F-0301 AC-70 (c143-workspace-folder-escape): Escape on the S412 dialog acts as Cancel', async () => {
    const folder = composeFolder({
      name: 'c143-wf-escape',
      place: 'devcontainer',
      configuration: {workspaceFolder: undefined},
    });
    const name = await openFolderWindow(folder);
    const before = await placeOf(name);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    await waitForDialog(name, 60_000);
    await pressEscape(name);
    await running.catch(() => undefined);
    const after = await placeOf(name);
    await closeWindow(name);
    deepStrictEqual(after, before);
  });

  it('F-0301 AC-12, F-0410 AC-13, F-0413 AC-2, AC-11, AC-13, AC-14, AC-15, AC-53 (c143-failures): a missing compose file, a YAML error, a model Compose rejects, a service the model lacks and no service at all each give the generic dialog, with no container and no text of Compose’s own', async () => {
    const cases: Array<[string, Partial<ComposeFolderOptions>]> = [
      ['missing-file', {configuration: {dockerComposeFile: 'missing.yml'}}],
      [
        'missing-member',
        {
          configuration: {
            dockerComposeFile: ['docker-compose.yml', 'missing.yml'],
          },
        },
      ],
      ['yaml-error', {composeText: 'services: [unclosed\n'}],
      ['bad-model', {composeText: 'services:\n  - app\n  - db\n'}],
      ['scalar-model', {composeText: 'services: nope\n'}],
      ['no-such-service', {configuration: {service: 'nowhere'}}],
      ['no-service', {configuration: {service: undefined}}],
    ];
    const results: Array<
      [
        string,
        {text: string; messageLine: boolean; forbidden: boolean},
        string[],
        string[],
        string[],
      ]
    > = [];
    const started = containersLog().length;
    const slow: string[] = [];
    for (const [label, options] of cases) {
      const folder = composeFolder({
        name: `c143-fail-${label}`,
        place: 'devcontainer',
        ...options,
      });
      const name = await openFolderWindow(folder);
      try {
        const began = Date.now();
        await reopenStarted(name);
        const dialog = await waitForDialog(name, 90_000);
        if (Date.now() - began > FEW_SECONDS) {
          slow.push(label);
        }
        results.push([
          label,
          {
            text: [dialog.message, dialog.details]
              .filter(line => line !== '')
              .join(' | '),
            messageLine: await dialogHasMessageLine(name),
            forbidden: await forbiddenShown(name, started, dialog),
          },
          [...dialog.buttons].sort(),
          [
            ...(await devContainersOf(folder)),
            ...(await composeContainersOfRun()),
            ...(await composeNetworks()),
            ...(await derivedImagesOf(`c143-fail-${label}`)),
          ],
          (await notifications(name)).filter(withComposeString),
        ]);
      } finally {
        await closeWindow(name).catch(() => undefined);
      }
    }
    deepStrictEqual(
      [results, slow, containersLog().slice(started).filter(withComposeString)],
      [
        cases.map(([label]) => [
          label,
          {text: GENERIC_DIALOG, messageLine: false, forbidden: false},
          [...recoveryButtons()].sort(),
          [],
          [],
        ]),
        [],
        [],
      ],
    );
  });

  /**
   * What the dialog of Reopen in Container on a Compose folder with no `workspaceFolder` shows, and the title of the
   * page that shows it. S412 shows in the window before the reload; the invalid-configuration dialog shows after it, in
   * the reloaded page, where no extension has activated, so `reloaded` reads it from that page.
   */
  async function precedenceScene(
    label: string,
    configuration: Readonly<Record<string, unknown>>,
    answer: string,
    reloaded: boolean,
  ): Promise<{
    lines: string[];
    buttons: string[];
    titleBefore: string;
    titleOpen: string;
    unchanged: boolean;
    containers: string[];
  }> {
    const folder = composeFolder({
      name: label,
      place: 'devcontainer',
      configuration: {...configuration, workspaceFolder: undefined},
    });
    const file = path.join(folder, '.devcontainer', 'devcontainer.json');
    const before = readFileSync(file, 'utf8');
    const name = await openFolderWindow(folder);
    const titleBefore = await windowTitle(name);
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    let dialog;
    let titleOpen;
    if (reloaded) {
      const found = await waitForDialogElsewhere('local', 90_000);
      dialog = found.dialog;
      titleOpen = (await titledPagesAt([found.address]))[0]?.[0] ?? '';
      await answerDialogAt(found.address, answer);
    } else {
      dialog = await waitForDialog(name, 60_000);
      titleOpen = await windowTitle(name);
      await answerDialog(name, answer);
    }
    await running.catch(() => undefined);
    await closeWindow(name).catch(() => undefined);
    return {
      lines: [dialog.message, dialog.details].filter(line => line !== ''),
      buttons: [...dialog.buttons],
      titleBefore,
      titleOpen,
      unchanged: readFileSync(file, 'utf8') === before,
      containers: await composeContainersOfRun(),
    };
  }

  it('F-0301 AC-64, AC-70 (c143-precedence): a missing compose file with no workspaceFolder shows S412, not the generic dialog, and an image that is a number in a Compose configuration with no workspaceFolder shows the invalid-configuration dialog, not S412, each with the window titled by its folder while it is open, and a configuration with no source at all, closed with Escape, opens its file as a preview and leaves the window local', async () => {
    const missing = await precedenceScene(
      'c143-precedence',
      {dockerComposeFile: 'missing.yml'},
      'Cancel',
      false,
    );
    const number = await precedenceScene(
      'c143-image-number',
      {image: 42},
      'Edit devcontainer.json Locally',
      true,
    );
    const bare = path.join(variable('HARNESS_RUN_FOLDER'), 'c143-bare');
    mkdirSync(path.join(bare, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(bare, '.devcontainer', 'devcontainer.json'),
      '{"name":"x"}',
    );
    const second = await openFolderWindow(bare);
    const escaping = inWindow(second, 'remote-containers.reopenInContainer');
    escaping.catch(() => undefined);
    await waitForDialog(second, 60_000).catch(() => undefined);
    const shownSecond = await dialogOf(second);
    await pressEscape(second);
    await escaping.catch(() => undefined);
    const after = await placeOf(second);
    await closeWindow(second);
    deepStrictEqual(
      [
        missing.lines,
        [missing.titleOpen, missing.titleOpen === missing.titleBefore],
        [missing.unchanged, missing.containers],
        number.lines,
        number.buttons,
        [
          ['/', 'c143-image-number'].some(root =>
            number.titleOpen.startsWith(`[${root}]`),
          ),
          number.unchanged,
          number.containers,
        ],
        shownSecond !== undefined,
        after.remote,
        after.editor?.endsWith('.devcontainer/devcontainer.json'),
      ],
      [
        [S412],
        ['[c143-precedence]', true],
        [true, []],
        [
          `Configuration "${path.join(variable('HARNESS_RUN_FOLDER'), 'c143-image-number', '.devcontainer', 'devcontainer.json')}" not valid.`,
        ],
        recoveryButtons(),
        [true, true, []],
        true,
        null,
        true,
      ],
    );
  });
});

/** The ids of every container, running or not. */
async function containerIdsOf(): Promise<string[]> {
  return (await docker('ps', '--all', '--quiet', '--no-trunc'))
    .split('\n')
    .filter(line => line !== '');
}

/** The services of the containers of Compose project `project`, each with its id, in the order of the services. */
async function projectServicesOf(project: string): Promise<string[]> {
  return (
    await docker(
      'ps',
      '--all',
      '--no-trunc',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Label "com.docker.compose.service"}}',
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

describe('a Compose start that fails (F-0413 7.E5–7.E9)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  /** The compose file of a project of the one service `app`, which mounts the workspace as the default folder's does. */
  function composeOf(
    name: string,
    service: {image?: string; command?: string; extra?: readonly string[]},
    tail: readonly string[] = [],
  ): string {
    const lines = serviceLines('app', [
      '    volumes:',
      `      - "..:/workspaces/${name}"`,
      ...(service.extra ?? []),
    ]).map(line => {
      if (service.image !== undefined && line.startsWith('    image:')) {
        return `    image: ${service.image}`;
      }
      return service.command !== undefined && line.startsWith('    command:')
        ? `    command: ${service.command}`
        : line;
    });
    return ['services:', ...lines, ...tail, ''].join('\n');
  }

  /** The ids of the images whose reference matches `reference`. */
  async function imagesOf(reference: string): Promise<string[]> {
    return (
      await docker(
        'image',
        'ls',
        '--quiet',
        '--filter',
        `reference=${reference}`,
      )
    )
      .split('\n')
      .filter(imageId => imageId !== '');
  }

  /** What a start that ends in a dialog showed: its text, its detail, and the time from the Reopen to it. */
  interface FailedStart {
    text: string;
    details: string;
    milliseconds: number;
    forbidden: boolean;
  }

  /** Opens `folder` in its container, reads the dialog the start ends in, `read`s what the host holds, and closes the window. */
  async function failing<Held>(
    folder: string,
    read: (shown: FailedStart) => Promise<Held>,
  ): Promise<Held> {
    const name = await openFolderWindow(folder);
    try {
      const began = Date.now();
      const mark = containersLog().length;
      await reopenStarted(name);
      const dialog = await waitForDialog(name, 180_000);
      return await read({
        text: [dialog.message, dialog.details]
          .filter(line => line !== '')
          .join(' | '),
        details: dialog.details,
        milliseconds: Date.now() - began,
        forbidden: await forbiddenShown(name, mark, dialog),
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  }

  it('F-0413 AC-16 (c5841-pull): a service whose image cannot be pulled ends in the generic dialog some time after Reopen, with no container, network or image of the project', async () => {
    const name = 'c5841-pull';
    const project = `${name}_devcontainer`;
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeOf(name, {image: 'localhost:1/c5841-missing:none'}),
    });
    const mark = containersLog().length;
    const read = await failing(folder, async shown => ({
      text: shown.text,
      pullFailed: containersLogSince(mark).some(line =>
        line.includes(
          'Command failed: docker pull localhost:1/c5841-missing:none',
        ),
      ),
      afterSeveralSeconds: shown.milliseconds >= 3000,
      forbidden: shown.forbidden,
      containers: await composeContainersOfRun(),
      networks: await composeNetworks(project),
      images: [
        ...(await derivedImagesOf(name)),
        ...(await imagesOf('localhost:1/c5841*')),
        ...(await imagesOf(`${project}*`)),
      ],
    }));
    deepStrictEqual(read, {
      text: GENERIC_DIALOG,
      pullFailed: true,
      afterSeveralSeconds: true,
      forbidden: false,
      containers: [],
      networks: [],
      images: [],
    });
  });

  it('F-0413 AC-17 (c5841-external-network): a service on a missing external network ends in the generic dialog after its image is built, which remains, with no container of the project', async () => {
    const name = 'c5841-external-network';
    const project = `${name}_devcontainer`;
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: [
        'services:',
        ...builtServiceLines(
          'app',
          ['      context: .', '      dockerfile: Dockerfile'],
          [
            '    networks: [c5841-absent]',
            '    volumes:',
            `      - "..:/workspaces/${name}"`,
          ],
        ),
        'networks:',
        '  c5841-absent:',
        '    external: true',
        '',
      ].join('\n'),
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n`,
    );
    try {
      const read = await failing(folder, async shown => ({
        text: shown.text,
        forbidden: shown.forbidden,
        containers: await composeContainersOfRun(),
        projectContainers: await containerNamesOf(project),
        imageRemains: (await imagesOf(`${project}*`)).length > 0,
      }));
      deepStrictEqual(read, {
        text: GENERIC_DIALOG,
        forbidden: false,
        containers: [],
        projectContainers: [],
        imageRemains: true,
      });
    } finally {
      const images = await imagesOf(`${project}*`);
      if (images.length > 0) {
        await docker('image', 'rm', '--force', ...images);
      }
    }
  });

  it('F-0413 AC-18 (c5841-port): a service whose published port is bound on the host ends in the dialog whose detail is S019', async () => {
    const name = 'c5841-port';
    const holder = createServer();
    await new Promise<void>(resolve => holder.listen(0, '0.0.0.0', resolve));
    try {
      const {port} = holder.address() as AddressInfo;
      const folder = composeFolder({
        name,
        place: 'devcontainer',
        composeText: composeOf(name, {
          extra: ['    ports:', `      - "${String(port)}:80"`],
        }),
      });
      const read = await failing(folder, shown =>
        Promise.resolve({details: shown.details, forbidden: shown.forbidden}),
      );
      deepStrictEqual(read, {details: PORT_IN_USE, forbidden: false});
    } finally {
      holder.close();
    }
  });

  it('F-0413 AC-19 (c5841-exits): a picked service whose command exits at once, with no overrideCommand, ends in the generic dialog', async () => {
    const name = 'c5841-exits';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeOf(name, {command: '["sh", "-c", "exit 0"]'}),
    });
    const read = await failing(folder, shown =>
      Promise.resolve({text: shown.text, forbidden: shown.forbidden}),
    );
    deepStrictEqual(read, {text: GENERIC_DIALOG, forbidden: false});
  });

  it('F-0413 AC-23 (c5841-unknown-service): runServices naming a service the compose file does not define ends in the generic dialog and creates no container, network or volume', async () => {
    const name = 'c5841-unknown-service';
    const project = `${name}_devcontainer`;
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeOf(name, {}),
      configuration: {runServices: ['nosuch']},
    });
    const mark = containersLog().length;
    const read = await failing(folder, async shown => ({
      text: shown.text,
      rejected: containersLogSince(mark).some(line =>
        line.includes('no such service: nosuch'),
      ),
      forbidden: shown.forbidden,
      containers: await composeContainersOfRun(),
      projectContainers: await containerNamesOf(project),
      networks: await composeNetworks(project),
      volumes: await volumeNamesOf(project),
      images: [
        ...(await derivedImagesOf(name)),
        ...(await imagesOf(`${project}*`)),
      ],
    }));
    deepStrictEqual(read, {
      text: GENERIC_DIALOG,
      rejected: true,
      forbidden: false,
      containers: [],
      projectContainers: [],
      networks: [],
      volumes: [],
      images: [],
    });
  });

  it('F-0413 AC-37 (c5896-image-and-compose): image beside dockerComposeFile warns twice and builds by F-0412’s image path, with no Compose step, label or workspace mount', async () => {
    const folderName = 'c5896-image-and-compose';
    const folder = composeFolder({
      name: folderName,
      place: 'devcontainer',
      configuration: {image: variable('HARNESS_DEVCONTAINER_IMAGE')},
    });
    const name = await openFolderWindow(folder);
    try {
      await openedByQuickOpen(name, 'devcontainer.json');
      const problems = await configurationProblemsOf(name);
      const mark = containersLog().length;
      await reopenStarted(name);
      // With no workspace mount the folder the configuration names is not in the container: core says so once connected.
      const shown = await waitForDialog(name, 300_000);
      await answerDialog(name, 'Cancel');
      const [containerId = ''] = await devContainersOf(folder);
      deepStrictEqual(
        {
          problems,
          ...(await nonComposeReadOf(
            containerId,
            folderName,
            containersLogSince(mark),
          )),
          forbidden: await forbiddenShown(name, mark, shown),
        },
        {
          problems: [
            [
              'warning',
              'Matches multiple schemas when only one must validate.',
            ],
            ['warning', 'Property image is not allowed.'],
          ],
          imageIsFromTheImagePath: true,
          composeStep: [],
          composeLabels: [],
          workspaceMounts: [],
          forbidden: false,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0413 AC-38 (c5896-build-and-compose): a build beside dockerComposeFile warns three times and builds the Dockerfile by F-0412’s path, with no Compose step, label or workspace mount, and core’s Workspace does not exist dialog', async () => {
    const folderName = 'c5896-build-and-compose';
    const folder = composeFolder({
      name: folderName,
      place: 'devcontainer',
      configuration: {
        build: {dockerfile: 'Dockerfile'},
        service: 'app',
        workspaceFolder: '/workspace',
      },
    });
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN echo c5896 > /built-marker\n`,
    );
    const name = await openFolderWindow(folder);
    let opened = name;
    try {
      await openedByQuickOpen(name, 'devcontainer.json');
      const problems = await configurationProblemsOf(name);
      const mark = containersLog().length;
      await startInWindow(name, 'remote-containers.reopenInContainer');
      // The window opens /workspace in the container, and takes that folder's name.
      opened = 'workspace';
      await waitFor(
        'the reopened window',
        () => Promise.resolve(openWindowNames().includes(opened)),
        300_000,
      );
      await waitFor(
        'the container of the window',
        async () => (await devContainersOf(folder)).length > 0,
        300_000,
      );
      const [containerId = ''] = await devContainersOf(folder);
      const read = {
        problems,
        marker: await printedIn(containerId, 'cat /built-marker'),
        ...(await nonComposeReadOf(
          containerId,
          folderName,
          containersLogSince(mark),
        )),
      };
      // Where the folder exists in the container, core shows no dialog: the wait is short, and the read says `none`.
      const dialog = await waitForDialog(opened, 120_000).catch(
        () => undefined,
      );
      await answerDialog(opened, 'Cancel').catch(() => undefined);
      deepStrictEqual(
        {
          ...read,
          dialog:
            dialog === undefined
              ? 'none'
              : {
                  message: dialog.message,
                  details: dialog.details,
                  buttons: [...dialog.buttons].sort(),
                },
          forbidden: await forbiddenShown(opened, mark, dialog),
        },
        {
          problems: [
            [
              'warning',
              'Matches multiple schemas when only one must validate.',
            ],
            ['warning', 'Property dockerComposeFile is not allowed.'],
            ['warning', 'Property service is not allowed.'],
          ],
          marker: 'c5896',
          imageIsFromTheImagePath: true,
          composeStep: [],
          composeLabels: [],
          workspaceMounts: [],
          dialog: {
            message: 'Workspace does not exist',
            details: 'Please select another workspace to open.',
            buttons: ['Cancel', 'Open Workspace...'],
          },
          forbidden: false,
        },
      );
    } finally {
      await closeWindow(opened).catch(() => undefined);
    }
  });

  it('F-0413 AC-69 (c5897-inactive-profile): a primary service under an inactive profile reaches no connection, creates no app or tools container and removes none, and the connect notification stays with Close Remote Connection as its exit', async () => {
    const name = 'c5897-inactive-profile';
    const project = `${name}_devcontainer`;
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: [
        'services:',
        ...serviceLines('app', ['    profiles: ["dev"]']),
        ...serviceLines('db'),
        ...serviceLines('tools', ['    profiles: ["extra"]']),
        '',
      ].join('\n'),
    });
    const kept = await containerIdsOf();
    const window = await openFolderWindow(folder);
    let empty: string | undefined;
    try {
      const mark = containersLog().length;
      await reopenStarted(window);
      const reads: unknown[] = [];
      const databases: string[] = [];
      for (let round = 0; round < 2; round += 1) {
        await new Promise(resolve => setTimeout(resolve, 30_000));
        const now = await containerIdsOf();
        databases.push(await serviceContainerOf(project, 'db'));
        reads.push({
          connecting: (await notifications(window)).some(each =>
            each.includes('Connecting to Dev Container'),
          ),
          dialog: await dialogOf(window).catch(() => undefined),
          connected: (await statusBarText(window, 'status.host')).startsWith(
            'Dev Container',
          ),
          services: await projectServicesOf(project),
          removed: kept.filter(each => !now.includes(each)),
        });
      }
      const forbidden = await forbiddenShown(window, mark);
      const menu = await indicatorMenu(window);
      empty = await nextEmptyWindow(() =>
        inWindow(window, 'workbench.action.remote.close'),
      );
      const state = await windowState(empty);
      const once = {
        connecting: true,
        dialog: undefined,
        connected: false,
        services: ['db'],
        removed: [],
      };
      deepStrictEqual(
        {
          reads,
          sameDatabase: [databases[0] === databases[1], databases[0] !== ''],
          close: menu.includes('Close Remote Connection'),
          emptied: [state.remoteName, state.folders],
          appContainer: await serviceContainerOf(project, 'app'),
          toolsContainer: await serviceContainerOf(project, 'tools'),
          forbidden,
        },
        {
          reads: [once, once],
          sameDatabase: [true, true],
          close: true,
          emptied: [null, []],
          appContainer: '',
          toolsContainer: '',
          forbidden: false,
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      if (empty !== undefined) {
        await closeWindow(empty).catch(() => undefined);
      }
      await removeComposeContainers();
    }
  });
});
