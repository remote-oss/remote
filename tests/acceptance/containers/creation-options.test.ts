import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  reloadingCommand,
  reopenInContainer,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {recoveryDialog} from '../windows/dialog-reading.ts';
import {engineMountSourceOf} from '../windows/platform-forms.ts';
import {
  dialogOf,
  notificationCentre,
  waitForDialogReading,
} from '../windows/renderer.ts';
import {
  composeFolder,
  openedCompose,
  removeComposeContainers,
  rebuiltPrimary,
  runLabels,
  serviceContainerOf,
} from '../windows/compose-support.ts';
import {docker} from './resolve-support.ts';

/** How a configuration names its image: the run's image itself, or a Dockerfile that builds on it. */
type Kind = 'image' | 'Dockerfile';

const KINDS: readonly Kind[] = ['image', 'Dockerfile'];

/** Docker's default grace period for a stop, in milliseconds, which an exit of the container must come well within. */
const STOP_GRACE_MILLISECONDS = 5000;

/** How long a container whose own command exits at once may run, in milliseconds. */
const EXIT_AT_ONCE_MILLISECONDS = 1000;

/** A window connected to the container its folder's configuration made. */
interface Created {
  name: string;
  containerId: string;
  folder: string;
}

/** The fields of `docker inspect` that the rows read. */
interface Inspected {
  Id: string;
  Name: string;
  Config: {
    Hostname: string;
    Labels: Record<string, string>;
    Env: string[];
  };
  HostConfig: {
    Init: boolean | null;
    Privileged: boolean;
    CapAdd: string[] | null;
    SecurityOpt: string[] | null;
  };
  Mounts: Array<{
    Type: string;
    Name?: string;
    Source: string;
    Destination: string;
    RW: boolean;
  }>;
  State: {
    Status: string;
    Running: boolean;
    ExitCode: number;
    StartedAt: string;
    FinishedAt: string;
  };
}

/** The record `docker inspect` gives of container `containerId`. */
async function inspected(containerId: string): Promise<Inspected> {
  const records = JSON.parse(
    await docker('inspect', containerId),
  ) as Inspected[];
  const [record] = records;
  if (record === undefined) {
    throw new Error(`docker inspect of ${containerId} gave no record`);
  }
  return record;
}

/** The mount of `record` at `target`, if it has one. */
function mountAt(
  record: Inspected,
  target: string,
): Inspected['Mounts'][number] | undefined {
  return record.Mounts.find(mount => mount.Destination === target);
}

/** Whether `text` reads as the name of an anonymous volume: the 64 hexadecimal digits the engine gives it. */
function anonymousName(text: string | undefined): boolean {
  return /^[0-9a-f]{64}$/.test(text ?? '');
}

/** The name of the named volume of run `purpose` for `kind`, one per kind so that the two never meet. */
function volumeOf(purpose: string, kind: Kind): string {
  return `c3030-${purpose}-${variable('HARNESS_RUN_ID')}-${kind.toLowerCase()}`;
}

/** The warnings of `name`'s notifications about a mount: none when the configuration is read as it is meant. */
async function mountWarnings(name: string): Promise<string[]> {
  return (await notificationCentre(name)).filter(text =>
    /mount|warn|error|fail/i.test(text),
  );
}

/** Removes the volume `volume` if the row made it. */
async function removedVolume(volume: string): Promise<void> {
  await docker('volume', 'rm', '--force', volume).catch(() => undefined);
}

/** Builds the image `reference` from the run's with `lines` after its `FROM`. */
async function builtImage(
  reference: string,
  lines: readonly string[],
): Promise<void> {
  const context = path.join(
    variable('HARNESS_RUN_FOLDER'),
    reference.replace(/:.*$/, ''),
  );
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [`FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`, ...lines, ''].join('\n'),
  );
  await docker('build', '--tag', reference, ...runLabelArguments(), context);
}

/** Removes the image `reference` if the row built it. */
async function removedImage(reference: string): Promise<void> {
  await docker('image', 'rm', '--force', reference).catch(() => undefined);
}

/**
 * Writes a new folder named `label` whose configuration is `configuration` over the run's image, or over a Dockerfile that
 * builds on it for the kind `Dockerfile`, with `files` beside the configuration, and gives its path.
 */
function configuredFolder(
  label: string,
  kind: Kind,
  configuration: Readonly<Record<string, unknown>>,
  files: Readonly<Record<string, string>>,
  dockerfileLines: readonly string[],
): string {
  const folder = devContainerFolder(`${label}-${kind.toLowerCase()}`, {
    name: label,
    ...(kind === 'Dockerfile'
      ? {image: undefined, build: {dockerfile: 'Dockerfile'}}
      : {}),
    ...configuration,
  });
  if (kind === 'Dockerfile') {
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      [
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
        ...dockerfileLines,
        '',
      ].join('\n'),
    );
  }
  for (const [relative, text] of Object.entries(files)) {
    writeFileSync(path.join(folder, '.devcontainer', relative), text);
  }
  return folder;
}

/** Connects a window on a folder `configuredFolder` writes, and gives the window, its container and the folder. */
async function created(
  label: string,
  kind: Kind,
  configuration: Readonly<Record<string, unknown>> = {},
  files: Readonly<Record<string, string>> = {},
  dockerfileLines: readonly string[] = [],
): Promise<Created> {
  const folder = configuredFolder(
    label,
    kind,
    configuration,
    files,
    dockerfileLines,
  );
  const name = await openFolderWindow(folder);
  try {
    await reopenInContainer(name);
  } catch (failure) {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder);
    throw failure;
  }
  const [containerId = ''] = await devContainersOf(folder);
  return {name, containerId, folder};
}

/** Closes the window of `connected` and removes its containers. */
async function released(connected: Created): Promise<void> {
  await closeWindow(connected.name).catch(() => undefined);
  await removeContainers(connected.folder);
}

/** Runs `read` on a container made for each kind of configuration, and gives what it read, by kind. */
async function readEach<Reading>(
  label: string,
  configuration:
    | Readonly<Record<string, unknown>>
    | ((kind: Kind) => Readonly<Record<string, unknown>>),
  read: (connected: Created, kind: Kind) => Promise<Reading>,
  files: Readonly<Record<string, string>> = {},
  dockerfileLines: readonly string[] = [],
): Promise<Record<Kind, Reading>> {
  const readings: Partial<Record<Kind, Reading>> = {};
  for (const kind of KINDS) {
    const connected = await created(
      label,
      kind,
      typeof configuration === 'function' ? configuration(kind) : configuration,
      files,
      dockerfileLines,
    );
    try {
      readings[kind] = await read(connected, kind);
    } finally {
      await released(connected);
    }
  }
  return readings as Record<Kind, Reading>;
}

/** A window connected to the container of a Docker Compose configuration. */
interface ComposeCreated extends Created {
  project: string;
}

/**
 * Connects a window on a new Compose folder named `label` whose configuration is `configuration`, with the compose file's
 * own text `composeText` in place of the two plain services when given, and gives the window, its `app` container, the
 * folder and the Compose project.
 */
async function composeCreated(
  label: string,
  configuration: Readonly<Record<string, unknown>> = {},
  composeText?: string,
): Promise<ComposeCreated> {
  const folder = composeFolder({
    name: label,
    place: 'devcontainer',
    configuration,
    ...(composeText === undefined ? {} : {composeText}),
  });
  const opened = await openedCompose(folder);
  return {
    name: opened.name,
    containerId: opened.containerId,
    folder,
    project: opened.project,
  };
}

/** Closes the window of `connected` and removes the run's Compose containers. */
async function composeReleased(connected: Created): Promise<void> {
  await closeWindow(connected.name).catch(() => undefined);
  await removeComposeContainers();
}

/** The text of a compose file whose `app` service runs `command` and mounts the workspace at `/workspaces/<name>`, with a plain `db` beside it. */
function composeTextOf(name: string, image: string, command: string): string {
  return [
    'services:',
    '  app:',
    `    image: ${image}`,
    `    command: ${JSON.stringify(['sh', '-c', command])}`,
    '    volumes:',
    `      - "..:/workspaces/${name}"`,
    '    labels:',
    runLabels(),
    '  db:',
    `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
    '    command: sleep infinity',
    '    labels:',
    runLabels(),
    '',
  ].join('\n');
}

/** The detail of the dialog for a mount the engine rejects (S018). */
const MOUNT_INVALID =
  'A mount config is invalid. Make sure it has the right format and a source folder that exists on the machine where the Docker daemon is running.';

/** The detail of the generic dialog (S034). */
const SETUP_FAILED = 'An error occurred setting up the container.';

/** How long a window may take to show the dialog of a configuration that cannot make a container, in milliseconds. */
const REFUSAL_MILLISECONDS = 120_000;

/** What a window on `folder` shows when its configuration cannot make a container: the dialog it reads, and the folder's containers. */
async function refused(folder: string) {
  const name = await openFolderWindow(folder);
  try {
    await reopenStarted(name);
    // A value, not a throw: a container that is made shows no dialog, and the comparison then shows what the window read.
    return {
      dialog: await waitForDialogReading(name, REFUSAL_MILLISECONDS).catch(
        () => undefined,
      ),
      containers: await devContainersOf(folder),
    };
  } finally {
    await closeWindow(name).catch(() => undefined);
    await removeContainers(folder);
  }
}

/** The same for each kind of configuration and each entry of `edges`, by `kind edge`; the folder of an entry is named for it. */
async function refusedEach(
  label: string,
  edges: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  kinds: readonly Kind[] = KINDS,
): Promise<Record<string, Awaited<ReturnType<typeof refused>>>> {
  const readings: Record<string, Awaited<ReturnType<typeof refused>>> = {};
  for (const kind of kinds) {
    for (const [edge, configuration] of Object.entries(edges)) {
      readings[`${kind} ${edge}`] = await refused(
        configuredFolder(`${label}-${edge}`, kind, configuration, {}, []),
      );
    }
  }
  return readings;
}

/** The reading every entry of `readings` is expected to have: the dialog with `details`, and no container. */
function allRefused(
  readings: Readonly<Record<string, unknown>>,
  details: string,
): Record<
  string,
  {dialog: ReturnType<typeof recoveryDialog>; containers: string[]}
> {
  return Object.fromEntries(
    Object.keys(readings).map(key => [
      key,
      {dialog: recoveryDialog(details), containers: []},
    ]),
  );
}

describe('The creation options of an image or Dockerfile configuration (card #3030, F-0418)', function () {
  this.timeout(900_000);

  it('F-0418 AC-1 (c3030-defaults): a configuration with none of the seven properties gives a container with no init, no privilege, no added capability or security option, and no mount beyond the editor’s /vscode and its workspace', async () => {
    const readings = await readEach('c3030-defaults', {}, async connected => {
      const record = await inspected(connected.containerId);
      return {
        init: record.HostConfig.Init === true,
        privileged: record.HostConfig.Privileged,
        capAdd: record.HostConfig.CapAdd ?? [],
        securityOpt: record.HostConfig.SecurityOpt ?? [],
        mounts: record.Mounts.map(mount => mount.Destination).sort(),
      };
    });
    // The editor's server volume at /vscode is the mount of a sibling feature, the one the criterion allows.
    const expected = {
      init: false,
      privileged: false,
      capAdd: [],
      securityOpt: [],
      mounts: ['/vscode', `/workspaces/c3030-defaults-image`],
    };
    deepStrictEqual(readings, {
      image: expected,
      Dockerfile: {
        ...expected,
        mounts: ['/vscode', `/workspaces/c3030-defaults-dockerfile`],
      },
    });
  });

  it('F-0418 AC-4, AC-5, AC-6, AC-7 (c3030-options): init, privileged, capAdd and securityOpt reach the container, and docker-init is its first process', async () => {
    const readings = await readEach(
      'c3030-options',
      {
        init: true,
        privileged: true,
        capAdd: ['SYS_PTRACE'],
        securityOpt: ['seccomp=unconfined'],
      },
      async connected => {
        const record = await inspected(connected.containerId);
        const processes = await docker(
          'top',
          connected.containerId,
          '-o',
          'pid,user,comm',
        );
        return {
          init: record.HostConfig.Init,
          privileged: record.HostConfig.Privileged,
          capAdd: record.HostConfig.CapAdd,
          securityOpt:
            record.HostConfig.SecurityOpt?.includes('seccomp=unconfined') ===
            true,
          firstProcess: (processes.split('\n')[1] ?? '')
            .trim()
            .split(/\s+/)
            .pop(),
        };
      },
    );
    const expected = {
      init: true,
      privileged: true,
      capAdd: ['CAP_SYS_PTRACE'],
      securityOpt: true,
      firstProcess: 'docker-init',
    };
    deepStrictEqual(readings, {image: expected, Dockerfile: expected});
  });

  it('F-0418 AC-2, AC-37, AC-38 (c3030-run-args): runArgs set the hostname, a label and a variable, an env file is read from the opened folder, and the label values expand the folder’s name and the editor’s variable', async () => {
    const folderName = 'c3030-run-args';
    const readings = await readEach(
      folderName,
      {
        runArgs: [
          ...runLabelArguments(),
          '--hostname=c3030-host',
          '--label',
          'c3030-label=plain',
          '-e',
          'C3030_VARIABLE=plain',
          '--env-file',
          '.devcontainer/devcontainer.env',
          '--label',
          'c3030-folder=${localWorkspaceFolderBasename}',
          '--label',
          'c3030-editor=${localEnv:HARNESS_RUN_ID}',
        ],
      },
      async connected => {
        const record = await inspected(connected.containerId);
        return {
          hostname: record.Config.Hostname,
          label: record.Config.Labels['c3030-label'],
          variable: record.Config.Env.includes('C3030_VARIABLE=plain'),
          fromFile: record.Config.Env.includes('C3030_FROM_FILE=filed'),
          folder: record.Config.Labels['c3030-folder'],
          editor: record.Config.Labels['c3030-editor'],
        };
      },
      {'devcontainer.env': 'C3030_FROM_FILE=filed\n'},
    );
    deepStrictEqual(readings, {
      image: {
        hostname: 'c3030-host',
        label: 'plain',
        variable: true,
        fromFile: true,
        folder: `${folderName}-image`,
        editor: variable('HARNESS_RUN_ID'),
      },
      Dockerfile: {
        hostname: 'c3030-host',
        label: 'plain',
        variable: true,
        fromFile: true,
        folder: `${folderName}-dockerfile`,
        editor: variable('HARNESS_RUN_ID'),
      },
    });
  });

  it('F-0418 AC-8, AC-9, AC-25 (c3030-mounts): a string bind of the workspace folder, an object volume that does not exist and a string tmpfs each reach the container', async () => {
    const volumesBefore: Record<string, string> = {};
    for (const kind of KINDS) {
      volumesBefore[kind] = await docker(
        'volume',
        'ls',
        '--quiet',
        '--filter',
        `name=${volumeOf('mounts', kind)}`,
      );
    }
    try {
      const readings = await readEach(
        'c3030-mounts',
        kind => ({
          mounts: [
            'source=${localWorkspaceFolder},target=/c3030-bind,type=bind',
            {
              type: 'volume',
              source: volumeOf('mounts', kind),
              target: '/c3030-volume',
            },
            'type=tmpfs,target=/c3030-tmpfs',
          ],
        }),
        async (connected, kind) => {
          const record = await inspected(connected.containerId);
          return {
            bind: [
              mountAt(record, '/c3030-bind')?.Type,
              mountAt(record, '/c3030-bind')?.Source,
            ],
            volume: [
              mountAt(record, '/c3030-volume')?.Type,
              mountAt(record, '/c3030-volume')?.Name,
            ],
            tmpfs: mountAt(record, '/c3030-tmpfs')?.Type,
            kind,
          };
        },
      );
      deepStrictEqual(
        [volumesBefore, readings],
        [
          {image: '', Dockerfile: ''},
          Object.fromEntries(
            KINDS.map(kind => [
              kind,
              {
                bind: [
                  'bind',
                  engineMountSourceOf(
                    path.join(
                      variable('HARNESS_RUN_FOLDER'),
                      `c3030-mounts-${kind.toLowerCase()}`,
                    ),
                  ),
                ],
                volume: ['volume', volumeOf('mounts', kind)],
                tmpfs: 'tmpfs',
                kind,
              },
            ]),
          ),
        ],
      );
    } finally {
      for (const kind of KINDS) {
        await removedVolume(volumeOf('mounts', kind));
      }
    }
  });

  it('F-0418 AC-18 (c3030-anonymous): a volume mount with no source is a volume under the engine’s own generated name, in an image and a Dockerfile configuration', async () => {
    const readings = await readEach(
      'c3030-anonymous',
      {mounts: [{type: 'volume', target: '/c3030-anonymous'}]},
      async connected => {
        const mount = mountAt(
          await inspected(connected.containerId),
          '/c3030-anonymous',
        );
        return [mount?.Type, anonymousName(mount?.Name)];
      },
    );
    deepStrictEqual(readings, {
      image: ['volume', true],
      Dockerfile: ['volume', true],
    });
  });

  it('F-0418 AC-28 (c3030-mounts-object): an object tmpfs mount and a volume mount with an extra readonly key give no dialog or notification, the tmpfs mounted and the volume read-write', async () => {
    try {
      const readings = await readEach(
        'c3030-mounts-object',
        kind => ({
          mounts: [
            {type: 'tmpfs', target: '/c3030-x'},
            {
              source: volumeOf('readonly', kind),
              target: '/c3030-y',
              type: 'volume',
              readonly: true,
            },
          ],
        }),
        async (connected, kind) => {
          const record = await inspected(connected.containerId);
          return {
            dialog: (await dialogOf(connected.name)) === undefined,
            warned: await mountWarnings(connected.name),
            tmpfs: mountAt(record, '/c3030-x')?.Type,
            volume: [
              mountAt(record, '/c3030-y')?.Type,
              mountAt(record, '/c3030-y')?.Name === volumeOf('readonly', kind),
              mountAt(record, '/c3030-y')?.RW,
            ],
          };
        },
      );
      const expected = {
        dialog: true,
        warned: [],
        tmpfs: 'tmpfs',
        volume: ['volume', true, true],
      };
      deepStrictEqual(readings, {image: expected, Dockerfile: expected});
    } finally {
      for (const kind of KINDS) {
        await removedVolume(volumeOf('readonly', kind));
      }
    }
  });

  it('F-0418 AC-32 (c3030-first-line): the first line of the logs of a created container is Container started', async () => {
    const readings = await readEach(
      'c3030-first-line',
      {},
      async connected =>
        (await docker('logs', connected.containerId)).split('\n')[0],
    );
    deepStrictEqual(readings, {
      image: 'Container started',
      Dockerfile: 'Container started',
    });
  });

  /** The lines that give an image an entrypoint of its own, which prints a line and stays running. */
  const BAKED_ENTRYPOINT = [
    'ENTRYPOINT ["sh", "-c", "echo c3030-baked-entrypoint; exec sleep 1000000"]',
  ];

  /** The configuration of kind `kind` over the baked image `imageTag`, with `overrideCommand` unless it is unset. */
  function bakedConfiguration(
    imageTag: string,
    overrideCommand: boolean | undefined,
  ): (kind: Kind) => Record<string, unknown> {
    return kind => ({
      ...(kind === 'image' ? {image: imageTag} : {}),
      ...(overrideCommand === undefined ? {} : {overrideCommand}),
    });
  }

  it('F-0418 AC-11, AC-12 (c3030-override): the entrypoint baked into the image or Dockerfile does not run with overrideCommand unset or true and runs with false, and the container stays running', async () => {
    const imageTag = `c3030-baked:${variable('HARNESS_RUN_ID')}`;
    await builtImage(imageTag, BAKED_ENTRYPOINT);
    async function reading(connected: Created) {
      const logs = await docker('logs', connected.containerId);
      const record = await inspected(connected.containerId);
      return {
        entrypointRan: logs.includes('c3030-baked-entrypoint'),
        running: record.State.Running,
      };
    }
    try {
      const unset = await readEach(
        'c3030-override-unset',
        bakedConfiguration(imageTag, undefined),
        reading,
        {},
        BAKED_ENTRYPOINT,
      );
      const explicit = await readEach(
        'c3030-override-true',
        bakedConfiguration(imageTag, true),
        reading,
        {},
        BAKED_ENTRYPOINT,
      );
      const refused = await readEach(
        'c3030-override-false',
        bakedConfiguration(imageTag, false),
        reading,
        {},
        BAKED_ENTRYPOINT,
      );
      deepStrictEqual(
        [unset, explicit, refused],
        [
          {
            image: {entrypointRan: false, running: true},
            Dockerfile: {entrypointRan: false, running: true},
          },
          {
            image: {entrypointRan: false, running: true},
            Dockerfile: {entrypointRan: false, running: true},
          },
          {
            image: {entrypointRan: true, running: true},
            Dockerfile: {entrypointRan: true, running: true},
          },
        ],
      );
    } finally {
      await removedImage(imageTag);
    }
  });

  it('F-0418 AC-22 (c3030-stop-part): a container whose own command does not run exits with code 0 well within the grace period when it is stopped, for an image and a Dockerfile configuration', async () => {
    const imageTag = `c3030-baked-stop:${variable('HARNESS_RUN_ID')}`;
    await builtImage(imageTag, BAKED_ENTRYPOINT);
    try {
      const readings = await readEach(
        'c3030-stop',
        bakedConfiguration(imageTag, undefined),
        async connected => {
          const started = Date.now();
          await docker('stop', connected.containerId);
          const record = await inspected(connected.containerId);
          return {
            stoppedWithin: Date.now() - started < STOP_GRACE_MILLISECONDS,
            exitCode: record.State.ExitCode,
          };
        },
        {},
        BAKED_ENTRYPOINT,
      );
      const expected = {stoppedWithin: true, exitCode: 0};
      deepStrictEqual(readings, {image: expected, Dockerfile: expected});
    } finally {
      await removedImage(imageTag);
    }
  });

  it('F-0418 AC-15 (c3030-exits): overrideCommand false on an image whose own command exits at once fails the setup with the modal error and its three buttons, and leaves one container that exited within a second of starting', async () => {
    const imageTag = `c3030-exits:${variable('HARNESS_RUN_ID')}`;
    await builtImage(imageTag, ['ENTRYPOINT ["true"]']);
    const folder = devContainerFolder('c3030-exits', {
      name: 'c3030-exits',
      image: imageTag,
      overrideCommand: false,
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenStarted(name);
      const dialog = await waitForDialogReading(name, 300_000);
      const records = await Promise.all(
        (await devContainersOf(folder)).map(inspected),
      );
      deepStrictEqual(
        [
          dialog,
          records.map(record => record.State.Status),
          records.map(
            record =>
              Date.parse(record.State.FinishedAt) -
                Date.parse(record.State.StartedAt) <
              EXIT_AT_ONCE_MILLISECONDS,
          ),
        ],
        [
          recoveryDialog('An error occurred setting up the container.'),
          ['exited'],
          [true],
        ],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      await removedImage(imageTag);
    }
  });

  it('F-0418 AC-24 (c3030-nested-mounts): a named volume and an anonymous volume below it are two mounts with no warning, and over two rebuilds the named one keeps its name and the anonymous one is a new volume each time', async () => {
    const named = `c3030-parent-${variable('HARNESS_RUN_ID')}`;
    const folder = devContainerFolder('c3030-nested', {
      name: 'c3030-nested',
      mounts: [
        {type: 'volume', source: named, target: '/c3030-root'},
        {type: 'volume', target: '/c3030-root/nested'},
      ],
    });
    const name = await openFolderWindow(folder);
    async function mountsOf(): Promise<[string, string]> {
      const [containerId = ''] = await devContainersOf(folder);
      const record = await inspected(containerId);
      return [
        mountAt(record, '/c3030-root')?.Name ?? '',
        mountAt(record, '/c3030-root/nested')?.Name ?? '',
      ];
    }
    try {
      await reopenInContainer(name);
      const seen = [await mountsOf()];
      const warned = await mountWarnings(name);
      for (let rebuild = 0; rebuild < 2; rebuild += 1) {
        const before = (await devContainersOf(folder))[0];
        await reloadingCommand(name, 'remote-containers.rebuildContainer');
        await waitFor(
          'the rebuild to make a new container',
          async () => {
            const containerIds = await devContainersOf(folder);
            return containerIds.length === 1 && containerIds[0] !== before;
          },
          300_000,
        );
        seen.push(await mountsOf());
      }
      deepStrictEqual(
        [
          warned,
          seen.map(each => each[0] === named),
          seen.map(each => anonymousName(each[1])),
          new Set(seen.map(each => each[1])).size,
        ],
        [[], [true, true, true], [true, true, true], 3],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      await removedVolume(named);
    }
  });

  it('F-0418 AC-35, AC-36 (c3030-label): the metadata label of the image gives the container its init, capabilities, security option and volume, and meets the configuration’s own values by the merge rules', async () => {
    const run = variable('HARNESS_RUN_ID');
    async function labelled(
      label: string,
      metadata: unknown[],
    ): Promise<string> {
      const reference = `${label}:${run}`;
      await builtImage(reference, [
        `LABEL devcontainer.metadata='${JSON.stringify(metadata)}'`,
        'ENTRYPOINT ["sh", "-c", "echo c3030-label-command; exec sleep 1000000"]',
      ]);
      return reference;
    }
    const labelVolume = `c3030-label-volume-${run}`;
    const jsonVolume = `c3030-json-volume-${run}`;
    const first = await labelled('c3030-label-first', [
      {
        init: true,
        capAdd: ['NET_ADMIN'],
        securityOpt: ['seccomp=unconfined'],
        mounts: [{type: 'volume', source: labelVolume, target: '/c3030-label'}],
      },
    ]);
    const second = await labelled('c3030-label-second', [
      {
        init: true,
        privileged: true,
        capAdd: ['NET_ADMIN'],
        overrideCommand: false,
        mounts: [{type: 'volume', source: labelVolume, target: '/c3030-t'}],
      },
    ]);
    const volumes: string[] = [];
    try {
      const own = await created('c3030-label-own', 'image', {image: first});
      let firstReading;
      try {
        const record = await inspected(own.containerId);
        firstReading = {
          init: record.HostConfig.Init,
          capAdd: record.HostConfig.CapAdd,
          securityOpt:
            record.HostConfig.SecurityOpt?.includes('seccomp=unconfined'),
          volume: mountAt(record, '/c3030-label')?.Name,
        };
      } finally {
        await released(own);
      }
      await removedVolume(labelVolume);
      const merged = await created('c3030-label-merged', 'image', {
        image: second,
        init: false,
        privileged: false,
        capAdd: ['SYS_PTRACE'],
        overrideCommand: true,
        mounts: [{type: 'volume', source: jsonVolume, target: '/c3030-t'}],
      });
      let secondReading;
      try {
        const record = await inspected(merged.containerId);
        volumes.push(
          await docker(
            'volume',
            'ls',
            '--quiet',
            '--filter',
            `name=${labelVolume}`,
          ),
        );
        secondReading = {
          init: record.HostConfig.Init,
          privileged: record.HostConfig.Privileged,
          capAdd: [...(record.HostConfig.CapAdd ?? [])].sort(),
          volume: mountAt(record, '/c3030-t')?.Name,
          commandRan: (await docker('logs', merged.containerId)).includes(
            'c3030-label-command',
          ),
        };
      } finally {
        await released(merged);
      }
      deepStrictEqual(
        [firstReading, secondReading, volumes],
        [
          {
            init: true,
            capAdd: ['CAP_NET_ADMIN'],
            securityOpt: true,
            volume: labelVolume,
          },
          {
            init: true,
            privileged: true,
            capAdd: ['CAP_NET_ADMIN', 'CAP_SYS_PTRACE'],
            volume: jsonVolume,
            commandRan: false,
          },
          [''],
        ],
      );
    } finally {
      for (const volume of [labelVolume, jsonVolume]) {
        await removedVolume(volume);
      }
      for (const reference of [first, second]) {
        await removedImage(reference);
      }
    }
  });
});

describe('The creation options of a Docker Compose configuration (card #3032, F-0418)', function () {
  this.timeout(900_000);

  it('F-0418 AC-3 (c3032-run-args): the runArgs of a Compose configuration take no effect, and no dialog or warning is shown', async () => {
    const connected = await composeCreated('c3032-run-args', {
      runArgs: [
        '--hostname=c3032-host',
        '--label',
        'c3032-label=plain',
        '-e',
        'C3032_VARIABLE=plain',
      ],
    });
    try {
      const record = await inspected(connected.containerId);
      deepStrictEqual(
        {
          hostname: record.Config.Hostname === 'c3032-host',
          label: record.Config.Labels['c3032-label'],
          variable: record.Config.Env.includes('C3032_VARIABLE=plain'),
          dialog: (await dialogOf(connected.name)) === undefined,
          warned: (await notificationCentre(connected.name)).filter(text =>
            /runArgs|warn|error|fail|ignor/i.test(text),
          ),
        },
        {
          hostname: false,
          label: undefined,
          variable: false,
          dialog: true,
          warned: [],
        },
      );
    } finally {
      await composeReleased(connected);
    }
  });

  it('F-0418 AC-4, AC-5, AC-6, AC-7 (c3032-options): init, privileged, capAdd and securityOpt reach the app container of a Compose configuration, and docker-init is its first process', async () => {
    const connected = await composeCreated('c3032-options', {
      init: true,
      privileged: true,
      capAdd: ['SYS_PTRACE'],
      securityOpt: ['seccomp=unconfined'],
    });
    try {
      const record = await inspected(connected.containerId);
      const processes = await docker(
        'top',
        connected.containerId,
        '-o',
        'pid,user,comm',
      );
      deepStrictEqual(
        {
          init: record.HostConfig.Init,
          privileged: record.HostConfig.Privileged,
          capAdd: record.HostConfig.CapAdd,
          securityOpt:
            record.HostConfig.SecurityOpt?.includes('seccomp=unconfined') ===
            true,
          firstProcess: (processes.split('\n')[1] ?? '')
            .trim()
            .split(/\s+/)
            .pop(),
        },
        {
          init: true,
          privileged: true,
          capAdd: ['CAP_SYS_PTRACE'],
          securityOpt: true,
          firstProcess: 'docker-init',
        },
      );
    } finally {
      await composeReleased(connected);
    }
  });

  it('F-0418 AC-10 (c3032-volume-name): the same volume mount keeps its literal name on an image configuration and gets the Compose project’s prefix on a Compose one', async () => {
    const volume = `c3032-named-${variable('HARNESS_RUN_ID')}`;
    const mounts = [{type: 'volume', source: volume, target: '/c3032-volume'}];
    const volumes: string[] = [volume];
    try {
      const plain = await created('c3032-volume-plain', 'image', {mounts});
      let plainName;
      try {
        plainName = mountAt(
          await inspected(plain.containerId),
          '/c3032-volume',
        )?.Name;
      } finally {
        await released(plain);
      }
      const composed = await composeCreated('c3032-volume-compose', {mounts});
      volumes.push(`${composed.project}_${volume}`);
      let composedName;
      try {
        composedName = mountAt(
          await inspected(composed.containerId),
          '/c3032-volume',
        )?.Name;
      } finally {
        await composeReleased(composed);
      }
      deepStrictEqual(
        [plainName, composedName],
        [volume, `${composed.project}_${volume}`],
      );
    } finally {
      for (const each of volumes) {
        await removedVolume(each);
      }
    }
  });

  it('F-0418 AC-18 (c3032-anonymous): a volume mount with no source of a Compose configuration is a volume under the engine’s own generated name, not one derived from the project', async () => {
    const connected = await composeCreated('c3032-anonymous', {
      mounts: [{type: 'volume', target: '/c3032-anonymous'}],
    });
    try {
      const mount = mountAt(
        await inspected(connected.containerId),
        '/c3032-anonymous',
      );
      deepStrictEqual(
        [mount?.Type, anonymousName(mount?.Name)],
        ['volume', true],
      );
    } finally {
      await composeReleased(connected);
    }
  });

  it('F-0418 AC-32 (c3032-first-line): the first line of the logs of the app container of a Compose configuration is Container started', async () => {
    const connected = await composeCreated('c3032-first-line');
    try {
      deepStrictEqual(
        (await docker('logs', connected.containerId)).split('\n')[0],
        'Container started',
      );
    } finally {
      await composeReleased(connected);
    }
  });

  it('F-0418 AC-13, AC-14 (c3032-override): the compose service’s own command runs with overrideCommand unset and does not run with it set to true, and the container stays up', async () => {
    const readings = [];
    for (const [label, configuration] of [
      ['c3032-override-unset', {}],
      ['c3032-override-true', {overrideCommand: true}],
    ] as const) {
      const connected = await composeCreated(
        label,
        configuration,
        composeTextOf(
          label,
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          'echo c3032-own-command; exec sleep 31337',
        ),
      );
      try {
        const record = await inspected(connected.containerId);
        readings.push({
          output: (await docker('logs', connected.containerId)).includes(
            'c3032-own-command',
          ),
          process: (await docker('top', connected.containerId)).includes(
            'sleep 31337',
          ),
          running: record.State.Running,
        });
      } finally {
        await composeReleased(connected);
      }
    }
    deepStrictEqual(readings, [
      {output: true, process: true, running: true},
      {output: false, process: false, running: true},
    ]);
  });

  it('F-0418 AC-29 (c3032-mount-edges): a Compose configuration whose mounts hold a bind with a missing source folder, a bind with no source, an unknown type or a string tmpfs connects without error, the missing folder made and bind-mounted and each of the others an anonymous volume', async () => {
    const readings = [];
    const expected = [];
    for (const edge of ['missing', 'no-source', 'bogus-type', 'tmpfs']) {
      const label = `c3032-mount-${edge}`;
      const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
      const source = path.join(folder, 'missing');
      const entry = {
        missing: `type=bind,source=${source},target=/c3032-edge`,
        'no-source': 'type=bind,target=/c3032-edge',
        'bogus-type': 'type=bogus,target=/c3032-edge',
        tmpfs: 'type=tmpfs,target=/c3032-edge',
      }[edge];
      const connected = await composeCreated(label, {mounts: [entry]});
      try {
        const mount = mountAt(
          await inspected(connected.containerId),
          '/c3032-edge',
        );
        readings.push({
          edge,
          dialog: (await dialogOf(connected.name)) === undefined,
          mount:
            edge === 'missing'
              ? [mount?.Type, mount?.Source]
              : [mount?.Type, anonymousName(mount?.Name)],
        });
      } finally {
        await composeReleased(connected);
      }
      expected.push({
        edge,
        dialog: true,
        mount:
          edge === 'missing'
            ? ['bind', engineMountSourceOf(source)]
            : ['volume', true],
      });
    }
    deepStrictEqual(readings, expected);
  });

  it('F-0418 AC-30 (c3032-second-service): the creation options and mounts of a Compose configuration reach only its app container, not a second service started through runServices', async () => {
    const connected = await composeCreated('c3032-second-service', {
      runServices: ['app', 'db'],
      init: true,
      privileged: true,
      capAdd: ['SYS_PTRACE'],
      securityOpt: ['seccomp=unconfined'],
      mounts: [{type: 'volume', target: '/c3032-only-app'}],
    });
    try {
      const other = await serviceContainerOf(connected.project, 'db');
      async function reading(containerId: string) {
        const record = await inspected(containerId);
        return {
          init: record.HostConfig.Init === true,
          privileged: record.HostConfig.Privileged,
          capAdd: record.HostConfig.CapAdd ?? [],
          securityOpt: (record.HostConfig.SecurityOpt ?? []).filter(
            option => option !== 'label=disable',
          ),
          mounted: mountAt(record, '/c3032-only-app') !== undefined,
          started: (await docker('logs', containerId)).includes(
            'Container started',
          ),
        };
      }
      deepStrictEqual(
        [await reading(connected.containerId), await reading(other)],
        [
          {
            init: true,
            privileged: true,
            capAdd: ['CAP_SYS_PTRACE'],
            securityOpt: ['seccomp=unconfined'],
            mounted: true,
            started: true,
          },
          {
            init: false,
            privileged: false,
            capAdd: [],
            securityOpt: [],
            mounted: false,
            started: false,
          },
        ],
      );
    } finally {
      await composeReleased(connected);
    }
  });

  it('F-0418 AC-34 (c3032-mounts-object): an object volume mount with an extra readonly key of a Compose configuration gives no dialog or notification, and is a read-write mount of the volume under the project’s prefix', async () => {
    const volume = `c3032-readonly-${variable('HARNESS_RUN_ID')}`;
    const connected = await composeCreated('c3032-mounts-object', {
      mounts: [
        {source: volume, target: '/c3032-y', type: 'volume', readonly: true},
      ],
    });
    try {
      const mount = mountAt(await inspected(connected.containerId), '/c3032-y');
      deepStrictEqual(
        {
          dialog: (await dialogOf(connected.name)) === undefined,
          warned: await mountWarnings(connected.name),
          mount: [mount?.Type, mount?.Name, mount?.RW],
        },
        {
          dialog: true,
          warned: [],
          mount: ['volume', `${connected.project}_${volume}`, true],
        },
      );
    } finally {
      await composeReleased(connected);
      await removedVolume(`${connected.project}_${volume}`);
    }
  });

  it('F-0418 AC-35, AC-36 (c3032-label): the metadata label of the service’s image gives the container its init, capabilities, security option and volume, and meets the configuration’s own values by the merge rules', async () => {
    const run = variable('HARNESS_RUN_ID');
    async function labelled(
      label: string,
      metadata: unknown[],
    ): Promise<string> {
      const reference = `${label}:${run}`;
      await builtImage(reference, [
        `LABEL devcontainer.metadata='${JSON.stringify(metadata)}'`,
        'ENTRYPOINT ["sh", "-c", "echo c3032-label-command; exec sleep 1000000"]',
      ]);
      return reference;
    }
    const first = await labelled('c3032-label-first', [
      {
        init: true,
        capAdd: ['NET_ADMIN'],
        securityOpt: ['seccomp=unconfined'],
        mounts: [
          {
            type: 'volume',
            source: 'c3032-label-volume',
            target: '/c3032-label',
          },
        ],
      },
    ]);
    const second = await labelled('c3032-label-second', [
      {
        init: true,
        privileged: true,
        capAdd: ['NET_ADMIN'],
        overrideCommand: false,
        mounts: [
          {type: 'volume', source: 'c3032-label-volume', target: '/c3032-t'},
        ],
      },
    ]);
    let ownProject: string;
    let mergedProject: string;
    const projects: string[] = [];
    try {
      const own = await composeCreated(
        'c3032-label-own',
        {},
        composeTextOf('c3032-label-own', first, 'exec sleep 1000000'),
      );
      projects.push(own.project);
      ownProject = own.project;
      let firstReading;
      try {
        const record = await inspected(own.containerId);
        firstReading = {
          init: record.HostConfig.Init,
          capAdd: record.HostConfig.CapAdd,
          securityOpt:
            record.HostConfig.SecurityOpt?.includes('seccomp=unconfined'),
          volume: mountAt(record, '/c3032-label')?.Name,
        };
      } finally {
        await composeReleased(own);
      }
      const merged = await composeCreated(
        'c3032-label-merged',
        {
          init: false,
          privileged: false,
          capAdd: ['SYS_PTRACE'],
          overrideCommand: true,
          mounts: [
            {type: 'volume', source: 'c3032-json-volume', target: '/c3032-t'},
          ],
        },
        composeTextOf('c3032-label-merged', second, 'exec sleep 1000000'),
      );
      projects.push(merged.project);
      mergedProject = merged.project;
      let secondReading;
      try {
        const record = await inspected(merged.containerId);
        secondReading = {
          init: record.HostConfig.Init,
          privileged: record.HostConfig.Privileged,
          capAdd: [...(record.HostConfig.CapAdd ?? [])].sort(),
          volume: mountAt(record, '/c3032-t')?.Name,
          labelVolume: await docker(
            'volume',
            'ls',
            '--quiet',
            '--filter',
            `name=${merged.project}_c3032-label-volume`,
          ),
          commandRan: (await docker('logs', merged.containerId)).includes(
            'c3032-label-command',
          ),
        };
      } finally {
        await composeReleased(merged);
      }
      deepStrictEqual(
        [firstReading, secondReading],
        [
          {
            init: true,
            capAdd: ['CAP_NET_ADMIN'],
            securityOpt: true,
            volume: `${ownProject}_c3032-label-volume`,
          },
          {
            init: true,
            privileged: true,
            capAdd: ['CAP_NET_ADMIN', 'CAP_SYS_PTRACE'],
            volume: `${mergedProject}_c3032-json-volume`,
            labelVolume: '',
            commandRan: false,
          },
        ],
      );
    } finally {
      for (const project of projects) {
        for (const volume of ['c3032-label-volume', 'c3032-json-volume']) {
          await removedVolume(`${project}_${volume}`);
        }
      }
      for (const reference of [first, second]) {
        await removedImage(reference);
      }
    }
  });
});

describe('The creation failures of an image, Dockerfile or Compose configuration (card #3031, F-0418)', function () {
  this.timeout(1_800_000);

  it('F-0418 AC-16 (c3031-mount-bind): a bind mount whose source folder does not exist, or whose target is not absolute, shows the mount dialog with the three buttons and leaves no container', async () => {
    const existing = variable('HARNESS_RUN_FOLDER');
    const missing = path.join(existing, 'c3031-missing');
    const readings = await refusedEach('c3031-mount-bind', {
      'missing-source': {
        mounts: [`type=bind,source=${missing},target=/c3031-target`],
      },
      'relative-target': {
        mounts: [`type=bind,source=${existing},target=c3031-relative`],
      },
    });
    deepStrictEqual(readings, allRefused(readings, MOUNT_INVALID));
  });

  it('F-0418 AC-21 (c3031-mount-no-source): a bind mount with no source, as a string and as an object, shows the same mount dialog as a missing folder and leaves no container', async () => {
    const readings = await refusedEach('c3031-mount-no-source', {
      string: {mounts: ['type=bind,target=/c3031-target']},
      object: {mounts: [{type: 'bind', target: '/c3031-target'}]},
    });
    deepStrictEqual(readings, allRefused(readings, MOUNT_INVALID));
  });

  it('F-0418 AC-31 (c3031-mount-relative-volume): a volume mount whose target is relative shows the generic dialog, not the mount dialog, and leaves no container', async () => {
    const readings = await refusedEach('c3031-mount-relative-volume', {
      relative: {mounts: ['source=c3031-volume,target=relative,type=volume']},
    });
    deepStrictEqual(readings, allRefused(readings, SETUP_FAILED));
  });

  it('F-0418 AC-17 (c3031-unrecognized): a capAdd entry or a securityOpt entry Docker does not know, on an image, a Dockerfile and a Compose configuration, and a mount type it does not know on an image and a Dockerfile, show the generic dialog and leave no container', async () => {
    const readings = await refusedEach('c3031-unrecognized', {
      capAdd: {capAdd: ['C3031_NOT_A_CAPABILITY']},
      securityOpt: {securityOpt: ['c3031-not-an-option=1']},
      'mount-type': {mounts: ['type=c3031-bogus,target=/c3031-target']},
    });
    for (const [edge, configuration] of Object.entries({
      capAdd: {capAdd: ['C3031_NOT_A_CAPABILITY']},
      securityOpt: {securityOpt: ['c3031-not-an-option=1']},
    })) {
      try {
        readings[`Compose ${edge}`] = await refused(
          composeFolder({
            name: `c3031-unrecognized-${edge}`,
            place: 'devcontainer',
            configuration,
          }),
        );
      } finally {
        await removeComposeContainers();
      }
    }
    deepStrictEqual(readings, allRefused(readings, SETUP_FAILED));
  });

  it('F-0418 AC-23 (c3031-run-args): a runArgs entry Docker does not recognize, on an image and a Dockerfile configuration, shows the generic dialog and leaves no container', async () => {
    const readings = await refusedEach('c3031-run-args', {
      unknown: {runArgs: [...runLabelArguments(), '--c3031-not-an-option']},
    });
    deepStrictEqual(readings, allRefused(readings, SETUP_FAILED));
  });

  it('F-0418 AC-40 (c3031-name-in-use): runArgs --name of a container that exists shows the generic dialog, leaves no container for the folder, and leaves the other container as it was', async () => {
    const taken = `c3031-taken-${variable('HARNESS_RUN_ID')}`;
    await docker(
      'run',
      '--detach',
      '--name',
      taken,
      ...runLabelArguments(),
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      'infinity',
    );
    try {
      const before = await inspected(taken);
      const reading = await refused(
        configuredFolder(
          'c3031-name-in-use',
          'image',
          {runArgs: [...runLabelArguments(), '--name', taken]},
          {},
          [],
        ),
      );
      const after = await inspected(taken).catch(() => undefined);
      deepStrictEqual(
        {
          ...reading,
          otherUnchanged: after?.Id === before.Id && after.State.Running,
        },
        {
          dialog: recoveryDialog(SETUP_FAILED),
          containers: [],
          otherUnchanged: true,
        },
      );
    } finally {
      await docker('rm', '--force', taken).catch(() => undefined);
    }
  });

  it('F-0418 AC-41 (c3031-workspace-target): a mount whose target is the workspace folder shows the generic dialog and leaves no container', async () => {
    const volume = `c3031-workspace-${variable('HARNESS_RUN_ID')}`;
    try {
      const readings = await refusedEach(
        'c3031-workspace-target',
        {
          workspace: {
            mounts: [
              {
                type: 'volume',
                source: volume,
                target: '/workspaces/c3031-workspace-target-workspace-image',
              },
            ],
          },
        },
        ['image'],
      );
      deepStrictEqual(readings, allRefused(readings, SETUP_FAILED));
    } finally {
      await removedVolume(volume);
    }
  });
});

/** How long a Rebuild may take to make its new container and reconnect the window, in milliseconds. */
const REBUILD_MILLISECONDS = 300_000;

/** What a Rebuild left: the id of the new container, an empty text when there is none, and whether the window reconnected. */
interface Rebuilt {
  containerId: string;
  reconnected: boolean;
}

/**
 * Rebuilds the container of window `name` on `folder`: the id of the new container, or an empty text when the folder
 * has not one single container that is not `before`, and whether the window connected to it.
 */
async function rebuilt(
  name: string,
  folder: string,
  before: string,
): Promise<Rebuilt> {
  await reloadingCommand(name, 'remote-containers.rebuildContainer');
  await waitFor(
    'the rebuild to make a new container',
    async () => {
      const containerIds = await devContainersOf(folder);
      return containerIds.length === 1 && containerIds[0] !== before;
    },
    REBUILD_MILLISECONDS,
  ).catch(() => undefined);
  const containerIds = await devContainersOf(folder);
  const [after = ''] = containerIds;
  if (containerIds.length !== 1 || after === before) {
    return {containerId: '', reconnected: false};
  }
  const reconnected = await connectedToContainer(
    name,
    REBUILD_MILLISECONDS,
  ).then(
    () => true,
    () => false,
  );
  return {containerId: after, reconnected};
}

/** The names of the volumes of the engine. */
async function volumesListed(): Promise<string[]> {
  return (await docker('volume', 'ls', '--quiet')).split('\n');
}

/** Writes `text` to `file` in container `containerId`, as root, which owns a new volume. */
async function written(
  containerId: string,
  file: string,
  text: string,
): Promise<void> {
  await docker(
    'exec',
    '--user',
    'root',
    containerId,
    'sh',
    '-c',
    `printf %s ${text} > ${file}`,
  );
}

/** The text of `file` in container `containerId`, or an empty text when it has none. */
async function readText(containerId: string, file: string): Promise<string> {
  return docker('exec', containerId, 'cat', file).catch(() => '');
}

describe('The volumes and the name of a container across Rebuild Container (card #6047, F-0418)', function () {
  this.timeout(1_800_000);

  /** Opens a window on a folder whose configuration is `configuration`, connects it, and gives it. */
  async function connectedOn(
    label: string,
    configuration: Readonly<Record<string, unknown>>,
  ): Promise<Created> {
    const folder = devContainerFolder(label, {name: label, ...configuration});
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
    } catch (failure) {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      throw failure;
    }
    const [containerId = ''] = await devContainersOf(folder);
    return {folder, name, containerId};
  }

  it('F-0418 AC-19 (c6047-named-volume): a named volume is the same volume in the container a rebuild makes, with the data written to it', async () => {
    const volume = `c6047-data-${variable('HARNESS_RUN_ID')}`;
    const connected = await connectedOn('c6047-named-volume', {
      mounts: [`source=${volume},target=/data,type=volume`],
    });
    try {
      await written(connected.containerId, '/data/marker', 'before-rebuild');
      const {containerId, reconnected} = await rebuilt(
        connected.name,
        connected.folder,
        connected.containerId,
      );
      const record =
        containerId === '' ? undefined : await inspected(containerId);
      deepStrictEqual(
        {
          newContainer: containerId !== '',
          reconnected,
          volume:
            record === undefined ? undefined : mountAt(record, '/data')?.Name,
          marker: await readText(containerId, '/data/marker'),
        },
        {
          newContainer: true,
          reconnected: true,
          volume,
          marker: 'before-rebuild',
        },
      );
    } finally {
      await released(connected);
      await removedVolume(volume);
    }
  });

  it('F-0418 AC-19 (c6047-compose-named-volume): a named volume of a Compose configuration is the same volume, by its Compose-prefixed name, in the container a rebuild makes, and the only one of its name, with the data written to it', async () => {
    const volume = `c6047-compose-${variable('HARNESS_RUN_ID')}`;
    const connected = await composeCreated('c6047-compose-named-volume', {
      mounts: [{type: 'volume', source: volume, target: '/c6047-compose'}],
    });
    const prefixed = `${connected.project}_${volume}`;
    const target = '/c6047-compose';
    try {
      const first = mountAt(await inspected(connected.containerId), target);
      await written(connected.containerId, `${target}/marker`, 'compose');
      const reconnected = await rebuiltPrimary(
        connected.name,
        connected.project,
        'remote-containers.rebuildContainer',
      ).then(
        () => true,
        () => false,
      );
      const containerId = await serviceContainerOf(connected.project, 'app');
      const record =
        containerId === '' || containerId === connected.containerId
          ? undefined
          : await inspected(containerId);
      const second = record === undefined ? undefined : mountAt(record, target);
      deepStrictEqual(
        {
          newContainer: record !== undefined,
          reconnected,
          before: first?.Name,
          after: second?.Name,
          source: second?.Source === first?.Source,
          volumes: (await volumesListed()).filter(name =>
            name.endsWith(`_${volume}`),
          ),
          marker: await readText(containerId, `${target}/marker`),
        },
        {
          newContainer: true,
          reconnected: true,
          before: prefixed,
          after: prefixed,
          source: true,
          volumes: [prefixed],
          marker: 'compose',
        },
      );
    } finally {
      await composeReleased(connected);
      for (const name of (await volumesListed()).filter(each =>
        each.endsWith(`_${volume}`),
      )) {
        await removedVolume(name);
      }
    }
  });

  it('F-0418 AC-20 (c6047-anonymous): an anonymous volume is a new one in the container a rebuild makes, and the old one stays listed', async () => {
    const connected = await connectedOn('c6047-anonymous', {
      mounts: ['target=/anon,type=volume'],
    });
    const first = mountAt(
      await inspected(connected.containerId),
      '/anon',
    )?.Name;
    let second: string | undefined;
    try {
      const {containerId} = await rebuilt(
        connected.name,
        connected.folder,
        connected.containerId,
      );
      second =
        containerId === ''
          ? undefined
          : mountAt(await inspected(containerId), '/anon')?.Name;
      deepStrictEqual(
        {
          anonymous: [anonymousName(first), anonymousName(second)],
          replaced: first !== undefined && first !== second,
          oldListed: (await volumesListed()).includes(first ?? ''),
        },
        {anonymous: [true, true], replaced: true, oldListed: true},
      );
    } finally {
      await released(connected);
      await removedVolume(first ?? '');
      await removedVolume(second ?? '');
    }
  });

  it('F-0418 AC-27 (c6047-changed): a mount added to the configuration is in the container a rebuild makes, and a volume of an unchanged entry is the same with its data', async () => {
    const run = variable('HARNESS_RUN_ID');
    const keep = `c6047-keep-${run}`;
    const extra = `c6047-extra-${run}`;
    const connected = await connectedOn('c6047-changed', {
      mounts: [`source=${keep},target=/keep,type=volume`],
    });
    try {
      await written(connected.containerId, '/keep/marker', 'kept');
      const file = path.join(
        connected.folder,
        '.devcontainer',
        'devcontainer.json',
      );
      const configuration = JSON.parse(readFileSync(file, 'utf8')) as {
        mounts: string[];
      };
      writeFileSync(
        file,
        JSON.stringify({
          ...configuration,
          mounts: [
            ...configuration.mounts,
            `source=${extra},target=/extra,type=volume`,
          ],
        }),
      );
      const {containerId, reconnected} = await rebuilt(
        connected.name,
        connected.folder,
        connected.containerId,
      );
      const record =
        containerId === '' ? undefined : await inspected(containerId);
      deepStrictEqual(
        {
          reconnected,
          targets: record?.Mounts.map(mount => mount.Destination)
            .filter(target => target === '/keep' || target === '/extra')
            .sort(),
          keep:
            record === undefined ? undefined : mountAt(record, '/keep')?.Name,
          extra:
            record === undefined ? undefined : mountAt(record, '/extra')?.Name,
          marker: await readText(containerId, '/keep/marker'),
        },
        {
          reconnected: true,
          targets: ['/extra', '/keep'],
          keep,
          extra,
          marker: 'kept',
        },
      );
    } finally {
      await released(connected);
      await removedVolume(keep);
      await removedVolume(extra);
    }
  });

  it('F-0418 AC-39 (c6047-named): a container named by runArgs --name has that name again after a rebuild, with no dialog, and the old container is gone', async () => {
    const containerName = `c6047-x-${variable('HARNESS_RUN_ID')}`;
    const connected = await connectedOn('c6047-named', {
      runArgs: [...runLabelArguments(), '--name', containerName],
    });
    try {
      const before = (await inspected(connected.containerId)).Name;
      const dialogBefore = await dialogOf(connected.name);
      const {containerId, reconnected} = await rebuilt(
        connected.name,
        connected.folder,
        connected.containerId,
      );
      deepStrictEqual(
        {
          reconnected,
          names: [
            before,
            containerId === ''
              ? undefined
              : (await inspected(containerId)).Name,
          ],
          oldRemains: await inspected(connected.containerId).then(
            () => true,
            () => false,
          ),
          dialogs: [dialogBefore, await dialogOf(connected.name)],
        },
        {
          reconnected: true,
          names: [`/${containerName}`, `/${containerName}`],
          oldRemains: false,
          dialogs: [undefined, undefined],
        },
      );
    } finally {
      await released(connected);
    }
  });
});
