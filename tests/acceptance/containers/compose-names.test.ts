import {deepStrictEqual} from 'node:assert';
import {existsSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainersOf,
  reopenStarted,
  containersStorage,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  connectedIndicator,
  dialogOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  composeContainersOfRun,
  composeFolder,
  type ComposeFolderOptions,
  composeNetworks,
  type ComposePlace,
  derivedImageIds,
  FEW_SECONDS,
  openedCompose,
  printedIn,
  rebuiltPrimary,
  removeComposeContainers,
  runningServicesOf,
  serviceContainerOf,
  docker,
} from '../windows/compose-support.ts';

/** The generic dialog of a setup that fails (F-0410's). */
const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** Opens a folder made by `options` in its container, closes the window, and gives the project and its running services. */
async function projectOfFolder(
  options: Parameters<typeof composeFolder>[0],
): Promise<{project: string; services: string[]}> {
  const folder = composeFolder(options);
  const {name, project} = await openedCompose(folder);
  const services = await runningServicesOf(project);
  await closeWindow(name);
  return {project, services};
}

/** The names in `folder`, sorted; none when it does not exist. */
function listed(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

/** The last entry of the `config_files` label of Compose's project on container `container`. */
async function lastConfigFile(container: string): Promise<string> {
  const files = await docker(
    'inspect',
    '-f',
    '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
    container,
  );
  return files.split(',').at(-1) ?? '';
}

/** The generated file's name, which Compose lists last among the files of a project the extension starts. */
const GENERATED_FILE =
  /^docker-compose\.devcontainer\.containerFeatures-\d+-[0-9a-f-]{36}\.yml$/u;

/** The text of a compose file that sets `C5897_VAR` to `value` in `app`. */
function variableOverride(value: string): string {
  return `services:\n  app:\n    environment:\n      - C5897_VAR=${value}\n`;
}

/** What container `containerId` holds of `C5897_VAR`, and the base names of the files its project was started from. */
async function variableAndFilesOf(
  containerId: string,
): Promise<{variable: string | undefined; files: string[]}> {
  if (containerId === '') {
    return {variable: undefined, files: []};
  }
  const labelled = await docker(
    'inspect',
    '-f',
    '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
    containerId,
  ).catch(() => '');
  return {
    variable: await printedIn(containerId, 'printenv C5897_VAR').catch(
      () => undefined,
    ),
    files: labelled
      .trim()
      .split(',')
      .filter(file => file !== '')
      .map(file => path.basename(file))
      .map(file => (GENERATED_FILE.test(file) ? '(generated)' : file)),
  };
}

/**
 * Opens a folder whose configuration names no Compose file and whose `.env` is `envLines`, with `alt-override.yml` beside
 * its `docker-compose.yml`, and gives what its container holds of `C5897_VAR` and the files its project was started from;
 * with no container, nothing, so a failed connect is a value to compare.
 */
async function projectOfListedFiles(
  name: string,
  envLines: readonly string[],
): Promise<{variable: string | undefined; files: string[]}> {
  const folder = composeFolder({
    name,
    place: 'workspace',
    workspaceEnv: `${envLines.join('\n')}\n`,
    configuration: {dockerComposeFile: []},
  });
  writeFileSync(path.join(folder, 'alt-override.yml'), variableOverride('alt'));
  const window = await openFolderWindow(folder);
  try {
    await reopenStarted(window);
    await waitFor(
      'the container of the folder or a dialog',
      async () =>
        (await devContainersOf(folder)).length > 0 ||
        (await dialogOf(window)) !== undefined,
      200_000,
    ).catch(() => undefined);
    const [containerId = ''] = await devContainersOf(folder);
    if (containerId !== '') {
      await connectedIndicator(window).catch(() => undefined);
    }
    return await variableAndFilesOf(containerId);
  } finally {
    await closeWindow(window);
    await removeComposeContainers();
  }
}

describe('the Compose project of a configuration (card containers-143)', function () {
  this.timeout(300_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-1, AC-8 (c143-place): a compose file in the workspace folder gives the folder’s name, in .devcontainer/ the name and _devcontainer, in .devcontainer/app/ the name app, and both services run', async () => {
    const results: Array<[ComposePlace, string, string[]]> = [];
    for (const place of ['workspace', 'devcontainer', 'nested'] as const) {
      const {project, services} = await projectOfFolder({
        name: `c143-${place}`,
        place,
      });
      results.push([place, project, services]);
      await removeComposeContainers();
    }
    deepStrictEqual(results, [
      ['workspace', 'c143-workspace', ['app', 'db']],
      ['devcontainer', 'c143-devcontainer_devcontainer', ['app', 'db']],
      ['nested', 'app', ['app', 'db']],
    ]);
  });

  it('F-0413 AC-39 (c143-normalized): a workspace folder’s name is lower-cased, loses what Compose does not allow and any leading - or _', async () => {
    const projects: string[] = [];
    for (const name of ['F0413 My.App', 'F0413Ü', '-_-F0413Mix.Lead']) {
      projects.push(
        (await projectOfFolder({name, place: 'workspace'})).project,
      );
      await removeComposeContainers();
    }
    deepStrictEqual(projects, ['f0413myapp', 'f0413', 'f0413mixlead']);
  });

  it('F-0413 AC-39 (c143-declared): a top-level name: and the workspace folder’s .env are normalized the same way', async () => {
    const declared = await projectOfFolder({
      name: 'c143-declared',
      place: 'devcontainer',
      headLines: ['name: "F0413 Name.X"'],
    });
    await removeComposeContainers();
    const leading = await projectOfFolder({
      name: 'c143-leading',
      place: 'devcontainer',
      headLines: ['name: "-F0413NmLead"'],
    });
    await removeComposeContainers();
    const env = await projectOfFolder({
      name: 'c143-env',
      place: 'devcontainer',
      workspaceEnv: 'COMPOSE_PROJECT_NAME=F0413 Env.Y\n',
    });
    deepStrictEqual(
      [declared.project, leading.project, env.project],
      ['f0413namex', 'f0413nmlead', 'f0413envy'],
    );
  });

  it('F-0413 AC-40 (c143-env-order): the workspace folder’s .env wins over the one beside the compose file, which is used once the other is gone', async () => {
    const name = 'c143-env-order';
    const first = await projectOfFolder({
      name,
      place: 'devcontainer',
      workspaceEnv: 'COMPOSE_PROJECT_NAME=a\n',
      composeEnv: 'COMPOSE_PROJECT_NAME=b\n',
    });
    await removeComposeContainers();
    rmSync(path.join(variable('HARNESS_RUN_FOLDER'), name, '.env'));
    const second = await projectOfFolder({
      name,
      place: 'devcontainer',
      composeEnv: 'COMPOSE_PROJECT_NAME=b\n',
    });
    deepStrictEqual([first.project, second.project], ['a', 'b']);
  });

  it('F-0413 AC-41 (c143-declared-later): the later of two files’ name: is the project’s, and a single file may declare devcontainer', async () => {
    const later = await projectOfFolder({
      name: 'c143-declared-later',
      place: 'devcontainer',
      headLines: ['name: first'],
      overrideLines: ['name: second'],
    });
    await removeComposeContainers();
    const single = await projectOfFolder({
      name: 'c143-devcontainer-name',
      place: 'devcontainer',
      headLines: ['name: devcontainer'],
    });
    deepStrictEqual(
      [later.project, single.project],
      ['second', 'devcontainer'],
    );
  });

  it('F-0413 AC-57 (c143-invalid): a name that normalizes to nothing fails with the generic dialog and creates no container', async () => {
    const folder = composeFolder({
      name: 'c143-invalid',
      place: 'devcontainer',
      headLines: ['name: "+++"'],
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenStarted(name);
      const dialog = await waitForDialog(name, 60_000);
      deepStrictEqual(
        [dialog.details, await devContainersOf(folder)],
        [GENERIC_DIALOG, []],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0413 AC-57 (c5898-invalid-sources): a .env beside the compose file with a name that is not valid, and a folder named +++ with no other source, each fail with the generic dialog within a few seconds and create no container, network or derived image', async () => {
    const cases: Array<
      [string, Partial<ComposeFolderOptions> & {name: string}]
    > = [
      [
        'env-spaces',
        {
          name: 'c5898-env-spaces',
          place: 'devcontainer',
          composeEnv: 'COMPOSE_PROJECT_NAME=F0413 Proc.Caps\n',
        },
      ],
      [
        'env-caps',
        {
          name: 'c5898-env-caps',
          place: 'workspace',
          composeEnv: 'COMPOSE_PROJECT_NAME=F0413ProcCaps\n',
        },
      ],
      ['folder', {name: '+++', place: 'workspace'}],
    ];
    const results: Array<[string, string, boolean, string[]]> = [];
    for (const [label, options] of cases) {
      const folder = composeFolder({place: 'workspace', ...options});
      const imagesBefore = await derivedImageIds();
      const window = await openFolderWindow(folder);
      try {
        const began = Date.now();
        await reopenStarted(window);
        const dialog = await waitForDialog(window, 90_000);
        results.push([
          label,
          dialog.details,
          Date.now() - began > FEW_SECONDS,
          [
            ...(await devContainersOf(folder)),
            ...(await composeContainersOfRun()),
            ...(await composeNetworks()),
            ...(await derivedImageIds()).filter(
              each => !imagesBefore.includes(each),
            ),
          ],
        ]);
      } finally {
        await closeWindow(window).catch(() => undefined);
      }
    }
    deepStrictEqual(
      results,
      cases.map(([label]) => [label, GENERIC_DIALOG, false, []]),
    );
  });

  it('F-0413 AC-51 (c5895-override-file): a local connect writes the generated override file under the extension’s global storage, last in config_files, and only the picked container has the local-folder label', async () => {
    const storage = containersStorage('data', 'docker-compose');
    const before = listed(storage);
    const folder = composeFolder({
      name: 'c5895-override-file',
      place: 'devcontainer',
    });
    const opened = await openedCompose(folder);
    try {
      const added = listed(storage).filter(file => !before.includes(file));
      const dbContainer = await serviceContainerOf(opened.project, 'db');
      const labelsOfDb = JSON.parse(
        await docker('inspect', '-f', '{{json .Config.Labels}}', dbContainer),
      ) as Record<string, string>;
      deepStrictEqual(
        {
          added: added.map(file =>
            /^docker-compose\.devcontainer\.containerFeatures-\d+-[0-9a-f-]{36}\.yml$/u.test(
              file,
            ),
          ),
          last: await lastConfigFile(opened.containerId),
          dbLast: await lastConfigFile(dbContainer),
          dbLocalFolder: Object.keys(labelsOfDb).includes(
            'devcontainer.local_folder',
          ),
        },
        {
          added: [true],
          last: path.join(storage, added[0] ?? 'none'),
          dbLast: path.join(storage, added[0] ?? 'none'),
          dbLocalFolder: false,
        },
      );
    } finally {
      await closeWindow(opened.name);
      await removeComposeContainers();
    }
  });

  it('F-0413 AC-67 (c5897-compose-file-part): with an empty dockerComposeFile, the workspace’s docker-compose.override.yml, then a .env COMPOSE_FILE, decide the files and the variable', async () => {
    const folder = composeFolder({
      name: 'c5897-compose-file',
      place: 'workspace',
      configuration: {dockerComposeFile: []},
    });
    writeFileSync(
      path.join(folder, 'docker-compose.override.yml'),
      variableOverride('override'),
    );
    writeFileSync(
      path.join(folder, 'alt-override.yml'),
      variableOverride('alt'),
    );
    const {name, containerId, project} = await openedCompose(folder);
    try {
      const first = await variableAndFilesOf(containerId);
      writeFileSync(
        path.join(folder, '.env'),
        `COMPOSE_FILE=${['docker-compose.yml', 'alt-override.yml'].join(path.delimiter)}\n`,
      );
      await rebuiltPrimary(
        name,
        project,
        'remote-containers.rebuildContainer',
      ).catch(() => undefined);
      const second = await variableAndFilesOf(
        await serviceContainerOf(project, 'app'),
      );
      deepStrictEqual(
        {first, second},
        {
          first: {
            variable: 'override',
            files: [
              'docker-compose.yml',
              'docker-compose.override.yml',
              '(generated)',
            ],
          },
          second: {
            variable: 'alt',
            files: ['docker-compose.yml', 'alt-override.yml', '(generated)'],
          },
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeComposeContainers();
    }
  });

  it('F-0413 AC-67 (c5999-separator): a .env with COMPOSE_PATH_SEPARATOR and a COMPOSE_FILE that uses it, in a configuration that names no compose file, gives the project docker-compose.yml, alt-override.yml and the generated file in that order, and alt-override.yml’s variable is in app', async () => {
    const separator = process.platform === 'win32' ? ':' : ',';
    deepStrictEqual(
      await projectOfListedFiles('c5999-separator', [
        `COMPOSE_PATH_SEPARATOR=${separator}`,
        `COMPOSE_FILE=docker-compose.yml${separator}alt-override.yml`,
      ]),
      {
        variable: 'alt',
        files: ['docker-compose.yml', 'alt-override.yml', '(generated)'],
      },
    );
  });

  it('F-0413 AC-67 (c5999-quoted-file): a quoted COMPOSE_FILE in the .env with no separator gives the same files in the same order', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    deepStrictEqual(
      await projectOfListedFiles('c5999-quoted-file', [
        'COMPOSE_FILE="docker-compose.yml:alt-override.yml"',
      ]),
      {
        variable: 'alt',
        files: ['docker-compose.yml', 'alt-override.yml', '(generated)'],
      },
    );
  });
});
