/**
 * @fileoverview What the Compose rows share: a folder with a dev container configuration that names a compose file, in
 * a place the row chooses, and the reads of what its project made.
 */

import {execFile} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  connectedToContainer,
  containersLog,
  containersStorage,
  devContainersOf,
  reloadingCommand,
  reopenInContainer,
  variable,
  waitFor,
  withLogTail,
} from './harness.ts';
import {dialogOf} from './renderer.ts';
import {openFolderWindow} from './folder-windows.ts';

const execFileAsync = promisify(execFile);

/** How long a failure dialog may take to come after Reopen in Container, in milliseconds: a few seconds. */
export const FEW_SECONDS = 30_000;

/** Where the compose file lies, below the workspace folder. */
export type ComposePlace = 'workspace' | 'devcontainer' | 'nested' | 'root';

/** What a Compose folder is made of. */
export interface ComposeFolderOptions {
  /** The folder's name below the run folder; it is the workspace folder's name. */
  name: string;
  place: ComposePlace;
  /** Lines put before the `services:` of the compose file, such as a top-level `name:`. */
  headLines?: readonly string[];
  /** Lines of a second compose file, `override.yml` beside the first, which follows it in `dockerComposeFile`; only for a file in `.devcontainer/`. A `services: {}` ends them unless they carry a `services:` of their own. */
  overrideLines?: readonly string[];
  /** The content of `.env` beside the workspace folder's root, when the row has one. */
  workspaceEnv?: string;
  /** The content of the `.env` beside the compose file, when the row has one. */
  composeEnv?: string;
  /** The whole text of the compose file, in place of the two services. */
  composeText?: string;
  /** A named volume the `app` service mounts at `/data`, declared in the compose file. */
  namedVolume?: string;
  /** Other members of the configuration, which win over the defaults. */
  configuration?: Readonly<Record<string, unknown>>;
}

/** The folder of the compose file below the workspace folder, the way the configuration names it, and the workspace as the file sees it. */
const PLACES: Readonly<
  Record<ComposePlace, {folder: string; reference: string; workspace: string}>
> = {
  workspace: {folder: '.', reference: '../docker-compose.yml', workspace: '.'},
  devcontainer: {
    folder: '.devcontainer',
    reference: 'docker-compose.yml',
    workspace: '..',
  },
  nested: {
    folder: '.devcontainer/app',
    reference: 'app/docker-compose.yml',
    workspace: '../..',
  },
  // The configuration is the root `.devcontainer.json`, so the compose file named from it has no `../`.
  root: {folder: '.', reference: 'docker-compose.yml', workspace: '.'},
};

/** The labels, as the lines of a service's `labels:` list, that make the run's clean-up find its container. */
export function runLabels(): string {
  return [
    `remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    'remote-oss.acceptance.devcontainer=1',
  ]
    .map(label => `      - "${label}"`)
    .join('\n');
}

/** A service that does nothing, from the run's image, with the run's labels. */
export function serviceLines(
  name: string,
  extra: readonly string[] = [],
): string[] {
  return [
    `  ${name}:`,
    `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
    '    command: sleep infinity',
    ...extra,
    '    labels:',
    runLabels(),
  ];
}

/** A service that builds from `buildLines` (the lines below its `build:`), does nothing and has the run's labels. */
export function builtServiceLines(
  name: string,
  buildLines: readonly string[],
  extra: readonly string[] = [],
): string[] {
  return [
    `  ${name}:`,
    '    build:',
    ...buildLines,
    '    command: sleep infinity',
    ...extra,
    '    labels:',
    runLabels(),
  ];
}

/** Writes the folder `<run>/<name>` with a two-service Compose configuration (`app` and `db`), and gives its path. */
export function composeFolder(options: ComposeFolderOptions): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), options.name);
  const place = PLACES[options.place];
  const composeFolder = path.join(folder, place.folder);
  const configFile =
    options.place === 'root'
      ? path.join(folder, '.devcontainer.json')
      : path.join(folder, '.devcontainer', 'devcontainer.json');
  mkdirSync(composeFolder, {recursive: true});
  mkdirSync(path.dirname(configFile), {recursive: true});
  writeFileSync(
    path.join(composeFolder, 'docker-compose.yml'),
    options.composeText ??
      [
        ...(options.headLines ?? []),
        'services:',
        ...serviceLines('app', [
          '    volumes:',
          `      - "${place.workspace}:/workspaces/${options.name}"`,
          ...(options.namedVolume === undefined
            ? []
            : [`      - ${options.namedVolume}:/data`]),
        ]),
        ...serviceLines('db'),
        ...(options.namedVolume === undefined
          ? []
          : ['volumes:', `  ${options.namedVolume}: {}`]),
        '',
      ].join('\n'),
  );
  if (options.overrideLines !== undefined) {
    writeFileSync(
      path.join(composeFolder, 'override.yml'),
      [
        ...options.overrideLines,
        ...(options.overrideLines.some(line => line.startsWith('services:'))
          ? []
          : ['services: {}']),
        '',
      ].join('\n'),
    );
  }
  if (options.workspaceEnv !== undefined) {
    writeFileSync(path.join(folder, '.env'), options.workspaceEnv);
  }
  if (options.composeEnv !== undefined) {
    writeFileSync(path.join(composeFolder, '.env'), options.composeEnv);
  }
  writeFileSync(
    configFile,
    JSON.stringify({
      name: options.name,
      dockerComposeFile:
        options.overrideLines === undefined
          ? place.reference
          : [place.reference, 'override.yml'],
      service: 'app',
      workspaceFolder: `/workspaces/${options.name}`,
      ...options.configuration,
    }),
  );
  return folder;
}

/** What `docker` printed for `parameters`, trimmed. */
export async function docker(...parameters: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', parameters);
  return stdout.trim();
}

/** The Compose project of container `containerId`. */
export async function projectOf(containerId: string): Promise<string> {
  return docker(
    'inspect',
    '-f',
    '{{index .Config.Labels "com.docker.compose.project"}}',
    containerId,
  );
}

/** The running services of the Compose project `project`, sorted. */
export async function runningServicesOf(project: string): Promise<string[]> {
  return (
    await docker(
      'ps',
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

/** Opens `folder` in its container and gives the window, the primary container and the project it belongs to. */
export async function openedCompose(
  folder: string,
): Promise<{name: string; containerId: string; project: string}> {
  const name = await openFolderWindow(folder);
  try {
    await reopenInContainer(name);
  } catch (caught) {
    throw new Error(
      withLogTail(
        `${caught instanceof Error ? caught.message : String(caught)}\ndialog: ${JSON.stringify(await dialogOf(name).catch(() => 'unreadable'))}`,
        containersLog(),
      ),
      {cause: caught},
    );
  }
  const [containerId = ''] = await devContainersOf(folder);
  return {name, containerId, project: await projectOf(containerId)};
}

/** Removes the run's containers of Compose projects and the networks nothing uses. */
export async function removeComposeContainers(): Promise<void> {
  const containers = await docker(
    'ps',
    '--all',
    '--quiet',
    '--filter',
    'label=com.docker.compose.project',
    '--filter',
    `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
  );
  if (containers !== '') {
    await docker('rm', '--force', ...containers.split('\n'));
  }
  await docker('network', 'prune', '--force');
}

/** Writes the executable `<run>/c143-bin/<name>` with `lines`, and gives its path. */
function programFile(name: string, lines: readonly string[]): string {
  return scriptAt(
    path.join(variable('HARNESS_RUN_FOLDER'), 'c143-bin', name),
    lines,
  );
}

/** Writes the executable `file` with `lines`, making its folder, and gives it back. */
export function scriptAt(file: string, lines: readonly string[]): string {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'));
  chmodSync(file, 0o755);
  return file;
}

/** A Docker that works as the real one except that it has no Compose plugin. */
export function dockerWithoutPlugin(): string {
  return programFile('docker-no-plugin', [
    '[ "$1" = compose ] && exit 1',
    'exec docker "$@"',
  ]);
}

/**
 * A standalone Compose that reports `version` and otherwise runs the Docker plugin; it appends a line to `marker` for
 * each call, when the row gives one.
 */
export function standaloneCompose(
  name: string,
  version: string,
  marker?: string,
): string {
  return programFile(name, standaloneLines(version, marker));
}

/** The script of a standalone Compose that reports `version`. */
export function standaloneLines(
  version: string,
  marker?: string,
): readonly string[] {
  return [
    ...(marker === undefined ? [] : [`echo called >> '${marker}'`]),
    `[ "$1" = version ] && { echo '${version}'; exit 0; }`,
    'exec docker compose "$@"',
  ];
}

/** The names of the running containers of the Compose project `project`, sorted. */
export async function containerNamesOf(project: string): Promise<string[]> {
  return (
    await docker(
      'ps',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Names}}',
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The names of the volumes of the Compose project `project`, sorted. */
export async function volumeNamesOf(project: string): Promise<string[]> {
  return (
    await docker(
      'volume',
      'ls',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Name}}',
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The containers of Compose projects that the run made, running or not. */
export async function composeContainersOfRun(): Promise<string[]> {
  return (
    await docker(
      'ps',
      '--all',
      '--quiet',
      '--filter',
      'label=com.docker.compose.project',
      '--filter',
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    )
  )
    .split('\n')
    .filter(line => line !== '');
}

/** The networks that Compose projects hold now, or those of the project `project` when it is given. */
export async function composeNetworks(project?: string): Promise<string[]> {
  return (
    await docker(
      'network',
      'ls',
      '--quiet',
      '--filter',
      project === undefined
        ? 'label=com.docker.compose.project'
        : `label=com.docker.compose.project=${project}`,
    )
  )
    .split('\n')
    .filter(line => line !== '');
}

/** The ids of every image the CLI derived, whatever the workspace folder: the `vsc-*` images, sorted. */
export async function derivedImageIds(): Promise<string[]> {
  return (await docker('images', '--quiet', '--filter', 'reference=vsc-*'))
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The images derived for a workspace folder named `folderName`, which the CLI tags `vsc-<name>-<hash>`. */
export async function derivedImagesOf(folderName: string): Promise<string[]> {
  return (
    await docker('images', '--quiet', `vsc-${folderName.toLowerCase()}-*`)
  )
    .split('\n')
    .filter(line => line !== '');
}

/** The id of the container of `service` in the Compose project `project`, running or not; empty when there is none. */
export async function serviceContainerOf(
  project: string,
  service: string,
): Promise<string> {
  return docker(
    'ps',
    '--all',
    '--quiet',
    '--no-trunc',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
  );
}

/** What `command` prints in container `containerId`, run by `sh -c`, trimmed. */
export async function printedIn(
  containerId: string,
  command: string,
): Promise<string> {
  return docker('exec', containerId, 'sh', '-c', command);
}

/** The generated file's name, which Compose lists last among the files of a project the extension starts. */
const GENERATED_FILE =
  /^docker-compose\.devcontainer\.containerFeatures-\d+-[0-9a-f-]{36}\.yml$/u;

/** The text of a compose file that sets `C5897_VAR` to `value` in `app`. */
export function variableOverride(value: string): string {
  return `services:\n  app:\n    environment:\n      - C5897_VAR=${value}\n`;
}

/** What container `containerId` holds of `C5897_VAR`, and the base names of the files its project was started from. */
export async function variableAndFilesOf(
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
      .map(file =>
        GENERATED_FILE.test(path.basename(file))
          ? `(generated in ${path.dirname(file)})`
          : path.basename(file),
      ),
  };
}

/** How long a rebuild may take, in milliseconds. */
export const REBUILD_MILLISECONDS = 240_000;

/**
 * Runs `command`, a rebuild, in window `name`, waits for the new container of the primary service `app` of `project` and
 * for the window to connect to it; a rebuild that makes none fails with the dialog and the log's tail.
 */
export async function rebuiltPrimary(
  name: string,
  project: string,
  command: string,
): Promise<void> {
  const before = await serviceContainerOf(project, 'app');
  await reloadingCommand(name, command);
  try {
    await waitFor(
      'the rebuild to make a new primary container',
      async () => {
        const now = await serviceContainerOf(project, 'app');
        return now !== '' && now !== before;
      },
      REBUILD_MILLISECONDS,
    );
  } catch (caught) {
    throw new Error(
      withLogTail(
        `${caught instanceof Error ? caught.message : String(caught)}\ndialog: ${JSON.stringify(await dialogOf(name).catch(() => 'unreadable'))}`,
        containersLog(),
      ),
      {cause: caught},
    );
  }
  await connectedToContainer(name, REBUILD_MILLISECONDS);
}

/** Runs `docker` with `parameters` and gives what it printed, trimmed. */
export function dockerRun(...parameters: string[]): Promise<string> {
  return docker(...parameters);
}

/** The path of the newest override file the extension generated for a Compose project, in the launch's global storage; nothing when there is none. */
export function newestOverridePath(): string | undefined {
  const folder = containersStorage('data', 'docker-compose');
  if (!existsSync(folder)) {
    return undefined;
  }
  const [newest] = readdirSync(folder)
    .filter(file => file.endsWith('.yml'))
    .map(file => path.join(folder, file))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  return newest;
}

/** The beginnings of the three Compose strings (S135, S211, S358) that no surface shows. */
const COMPOSE_STRINGS = [
  'Docker Compose returned an error',
  'Invalid docker-compose file',
  'The following referenced docker compose files do not exist',
];

/** Whether `text` holds one of the three Compose strings. */
export function withComposeString(text: string): boolean {
  return COMPOSE_STRINGS.some(prefix => text.includes(prefix));
}
