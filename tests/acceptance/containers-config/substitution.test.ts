import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  devContainersOf,
  reloadingCommand,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {connectedWindow, removeContainers} from '../windows/folder-windows.ts';
import {statusItemText, windowTitle} from '../windows/renderer.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {machineSettingsOf} from '../windows/attach-support.ts';
import {noWindowLeft, textOfFile} from './support.ts';

/** The shortest time the indicator is given to follow a connect, in milliseconds. */
const INDICATOR_MILLISECONDS = 30_000;

/** The variables of a container's configured environment, by name. */
async function environmentOf(
  containerId: string,
): Promise<Record<string, string>> {
  const lines = JSON.parse(
    await docker('inspect', '--format', '{{json .Config.Env}}', containerId),
  ) as string[];
  return Object.fromEntries(
    lines.map(line => [
      line.slice(0, line.indexOf('=')),
      line.slice(line.indexOf('=') + 1),
    ]),
  );
}

/** The 52 characters the public computation gives for the id labels: base 32 of the SHA-256 of their sorted JSON. */
function devcontainerIdOf(labels: Readonly<Record<string, string>>): string {
  const sorted = Object.fromEntries(
    Object.entries(labels).sort(([first], [second]) =>
      first < second ? -1 : 1,
    ),
  );
  const digest = createHash('sha256')
    .update(JSON.stringify(sorted))
    .digest('hex');
  return BigInt(`0x${digest}`).toString(32).padStart(52, '0');
}

/** What `initializeCommand` writes for a `${containerEnv:PATH}` it receives: the reference is not substituted (F-0304 AC-27). */
const LITERAL_REFERENCE = '[${containerEnv:PATH}]';

describe('Variable substitution in a connected dev container (card coverage-112)', function () {
  this.timeout(900_000);

  beforeEach(noWindowLeft);

  it('F-0304 AC-1, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-20, AC-21, AC-24, AC-41, AC-47, AC-48, AC-51, AC-59, AC-66 (c112-env): the references of containerEnv, mounts and name resolve as the spec gives them, and the resolved values reach Config.Env, the mounts, the title and the indicator', async () => {
    const label = 'c112-env';
    const {name, containerId, folder} = await connectedWindow(label, {
      name: `${label}-\${localWorkspaceFolderBasename}-\${localEnv:C112_EMPTY:dflt}`,
      containerEnv: {
        C112_HOME: '${localEnv:HOME}',
        C112_SET: '${localEnv:C112_SET:dflt}',
        C112_UNSET: '${localEnv:C112_UNSET:dflt}',
        C112_NODEFAULT: '${localEnv:C112_UNSET}',
        C112_NONAME: '${localEnv:}',
        C112_EXTRA: '${localEnv:C112_UNSET:a:b:c}',
        C112_BOGUS: '${bogusVariable}',
        C112_CONTAINER: '${containerEnv:PATH}',
        C112_ENV: '${env:C112_SET}',
        C112_NESTED: '${localEnv:C112_UNSET:${localEnv:HOME}}',
        C112_UPPER: '${LocalEnv:HOME}',
        C112_SPACED: '${ localEnv:HOME }',
        C112_LEADING: '${localEnv: HOME}',
        C112_BACKSLASH: '\\${localEnv:HOME}',
        C112_DOLLAR: '$${localEnv:HOME}',
        C112_BLANKDEFAULT: '${localEnv:C112_UNSET:}',
        C112_EMPTYSET: '${localEnv:C112_EMPTY:dflt}',
        C112_EMPTYENV: '${env:C112_EMPTY:dflt}',
        C112_ID: '${devcontainerId}',
      },
      mounts: [
        'type=volume,source=c112-${localWorkspaceFolderBasename},target=/c112-basename',
        {
          type: 'volume',
          source: 'c112-${devcontainerId}',
          target: '/c112-${localWorkspaceFolderBasename}',
        },
      ],
    });
    const {HOME: home = ''} = process.env;
    const created: string[] = [];
    try {
      const environment = await environmentOf(containerId);
      const labels = JSON.parse(
        await docker(
          'inspect',
          '--format',
          '{{json .Config.Labels}}',
          containerId,
        ),
      ) as Record<string, string>;
      const mounts = JSON.parse(
        await docker('inspect', '--format', '{{json .Mounts}}', containerId),
      ) as Array<{Type: string; Name?: string; Destination: string}>;
      created.push(
        ...mounts.flatMap(mount =>
          mount.Type === 'volume' && mount.Name?.startsWith('c112-')
            ? [mount.Name]
            : [],
        ),
      );
      const {C112_ID: identifier = ''} = environment;
      const expectedName = `${label}-${label}-dflt`;
      deepStrictEqual(
        {
          values: Object.fromEntries(
            Object.entries(environment).filter(([key]) =>
              key.startsWith('C112_'),
            ),
          ),
          identifier: [
            /^[0-9a-v]{52}$/.test(identifier),
            identifier ===
              devcontainerIdOf({
                'devcontainer.local_folder':
                  labels['devcontainer.local_folder'] ?? '',
                'devcontainer.config_file':
                  labels['devcontainer.config_file'] ?? '',
              }),
          ],
          volumes: mounts
            .filter(mount => created.includes(mount.Name ?? ''))
            .map(mount => [mount.Name, mount.Destination])
            .sort(),
          title: await windowTitle(name),
          indicator: await statusItemText(
            name,
            'status.host',
            `Dev Container: ${expectedName}`,
            INDICATOR_MILLISECONDS,
          ),
        },
        {
          values: {
            C112_HOME: home,
            C112_SET: 'from-host',
            C112_UNSET: 'dflt',
            C112_NODEFAULT: '',
            C112_NONAME: '',
            C112_EXTRA: 'a',
            C112_BOGUS: '${bogusVariable}',
            C112_CONTAINER: '${containerEnv:PATH}',
            C112_ENV: 'from-host',
            C112_NESTED: '${localEnv}',
            C112_UPPER: '${LocalEnv:HOME}',
            C112_SPACED: '${ localEnv:HOME }',
            C112_LEADING: '',
            C112_BACKSLASH: `\\${home}`,
            C112_DOLLAR: `$${home}`,
            C112_BLANKDEFAULT: '',
            C112_EMPTYSET: 'dflt',
            C112_EMPTYENV: 'dflt',
            C112_ID: identifier,
          },
          identifier: [true, true],
          volumes: [
            [`c112-${path.basename(folder)}`, '/c112-basename'],
            [`c112-${identifier}`, `/c112-${path.basename(folder)}`],
          ].sort(),
          title: `[${path.basename(folder)} [Dev Container: ${expectedName}]]`,
          indicator: `Dev Container: ${expectedName}`,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      if (created.length > 0) {
        await docker('volume', 'rm', '--force', ...created).catch(
          () => undefined,
        );
      }
    }
  });

  /** The 52 characters of a `${devcontainerId}`. */
  const DEVCONTAINER_ID = /^[0-9a-v]{52}$/;

  /** The names of the volumes mounted into container `containerId` whose names start with `prefix`. */
  async function volumesWith(
    containerId: string,
    prefix: string,
  ): Promise<string[]> {
    const mounts = JSON.parse(
      await docker('inspect', '--format', '{{json .Mounts}}', containerId),
    ) as Array<{Type: string; Name?: string}>;
    return mounts.flatMap(mount =>
      mount.Type === 'volume' && mount.Name?.startsWith(prefix)
        ? [mount.Name]
        : [],
    );
  }

  it('F-0304 AC-12 (c5646-id-rebuild): ${devcontainerId} resolves to the same value after Rebuild Container, which makes a new container', async () => {
    const {name, containerId, folder} = await connectedWindow(
      'c5646-id-rebuild',
      {containerEnv: {C5646_ID: '${devcontainerId}'}},
    );
    try {
      const {C5646_ID: first = ''} = await environmentOf(containerId);
      await reloadingCommand(name, 'remote-containers.rebuildContainer');
      await connectedToContainer(name);
      const [rebuilt = ''] = await devContainersOf(folder);
      const {C5646_ID: second = ''} = await environmentOf(rebuilt);
      deepStrictEqual(
        [
          DEVCONTAINER_ID.test(first),
          second === first,
          rebuilt !== containerId,
        ],
        [true, true, true],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0304 AC-13 (c5646-id-folders): two folders with an otherwise identical configuration get different ${devcontainerId} values', async () => {
    const configuration = {
      name: 'c5646-same',
      containerEnv: {C5646_ID: '${devcontainerId}'},
    };
    const identifiers: string[] = [];
    for (const label of ['c5646-id-folder-a', 'c5646-id-folder-b']) {
      const {name, containerId, folder} = await connectedWindow(
        label,
        configuration,
      );
      try {
        identifiers.push((await environmentOf(containerId)).C5646_ID ?? '');
      } finally {
        await closeWindow(name).catch(() => undefined);
        await removeContainers(folder);
      }
    }
    const [first = '', second = ''] = identifiers;
    deepStrictEqual(
      [
        DEVCONTAINER_ID.test(first),
        DEVCONTAINER_ID.test(second),
        first !== second,
      ],
      [true, true, true],
    );
  });

  it('F-0304 AC-14 (c5646-metadata-raw): the devcontainer.metadata label keeps every ${...} of the configuration unsubstituted', async () => {
    const {name, containerId, folder} = await connectedWindow(
      'c5646-metadata-raw',
      {
        containerEnv: {C5646_HOME: '${localEnv:HOME}'},
        remoteEnv: {C5646_PATH: '${containerEnv:PATH}'},
        mounts: ['type=volume,source=c5646-${devcontainerId},target=/c5646-id'],
      },
    );
    const {HOME: home = ''} = process.env;
    let created: string[] = [];
    try {
      created = await volumesWith(containerId, 'c5646-');
      const metadata = await docker(
        'inspect',
        '--format',
        '{{index .Config.Labels "devcontainer.metadata"}}',
        containerId,
      );
      deepStrictEqual(
        [
          ...[
            '${localEnv:HOME}',
            '${containerEnv:PATH}',
            'c5646-${devcontainerId}',
          ].map(text => metadata.includes(text)),
          metadata.includes(home),
        ],
        [true, true, true, false],
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      if (created.length > 0) {
        await docker('volume', 'rm', '--force', ...created).catch(
          () => undefined,
        );
      }
    }
  });

  it('F-0304 AC-43 (c5646-basename-shared): two folders with the base name shared, and a mount source built from ${localWorkspaceFolderBasename}, use the same volume name', async () => {
    const volumes: string[][] = [];
    for (const label of ['c5646-base-one/shared', 'c5646-base-two/shared']) {
      const {name, containerId, folder} = await connectedWindow(label, {
        name: 'c5646-shared',
        mounts: [
          'type=volume,source=c5646-${localWorkspaceFolderBasename},target=/c5646-base',
        ],
      });
      try {
        volumes.push(await volumesWith(containerId, 'c5646-'));
      } finally {
        await closeWindow(name).catch(() => undefined);
        await removeContainers(folder);
      }
    }
    await docker('volume', 'rm', '--force', 'c5646-shared').catch(
      () => undefined,
    );
    deepStrictEqual(volumes, [['c5646-shared'], ['c5646-shared']]);
  });

  it('F-0304 AC-26 (c5660-creation-values): ${containerEnv:PATH} in a runArgs label is used literally', async () => {
    const label = 'c5660-creation-values';
    const {name, containerId, folder} = await connectedWindow(label, {
      runArgs: [
        ...runLabelArguments(),
        '--label',
        'c5660.runarg=${containerEnv:PATH}',
      ],
    });
    try {
      deepStrictEqual(
        await docker(
          'inspect',
          '--format',
          '{{index .Config.Labels "c5660.runarg"}}',
          containerId,
        ),
        '${containerEnv:PATH}',
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  /** Connects a window whose `initializeCommand` is `command(directory)`, and gives the text of each file of `files` once it has. */
  async function initializedWith(
    label: string,
    command: (directory: string) => unknown,
    files: readonly string[],
  ): Promise<string[]> {
    const directory = variable('HARNESS_RUN_FOLDER');
    const paths = files.map(file => path.join(directory, file));
    const {name, folder} = await connectedWindow(label, {
      initializeCommand: command(directory),
    });
    try {
      return paths.map(file => readFileSync(file, 'utf8'));
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
      for (const file of paths) {
        rmSync(file, {force: true});
      }
    }
  }

  it('F-0304 AC-27 (c5683-initialize-array): ${containerEnv:PATH} in the array form of initializeCommand reaches the command as written', async () => {
    deepStrictEqual(
      await initializedWith(
        'c5683-initialize-array',
        directory => [
          'sh',
          '-c',
          'printf "[%s]" "$1" > "$2"',
          'sh',
          '${containerEnv:PATH}',
          path.join(directory, 'c5683-init-array.txt'),
        ],
        ['c5683-init-array.txt'],
      ),
      [LITERAL_REFERENCE],
    );
  });

  it('F-0304 AC-27 (c5683-initialize-string): ${containerEnv:PATH} in the string form of initializeCommand reaches the shell as written', async () => {
    deepStrictEqual(
      await initializedWith(
        'c5683-initialize-string',
        directory =>
          `printf '[%s]' '\${containerEnv:PATH}' > ${path.join(directory, 'c5683-init-string.txt')}`,
        ['c5683-init-string.txt'],
      ),
      [LITERAL_REFERENCE],
    );
  });

  it('F-0304 AC-27 (c5683-initialize-object): ${containerEnv:PATH} in each entry of the object form of initializeCommand reaches its command as written', async () => {
    deepStrictEqual(
      await initializedWith(
        'c5683-initialize-object',
        directory => ({
          string: `printf '[%s]' '\${containerEnv:PATH}' > ${path.join(directory, 'c5683-init-object-string.txt')}`,
          array: [
            'sh',
            '-c',
            'printf "[%s]" "$1" > "$2"',
            'sh',
            '${containerEnv:PATH}',
            path.join(directory, 'c5683-init-object-array.txt'),
          ],
        }),
        ['c5683-init-object-string.txt', 'c5683-init-object-array.txt'],
      ),
      [LITERAL_REFERENCE, LITERAL_REFERENCE],
    );
  });

  it('F-0304 AC-49, AC-50 (c5660-keys-depth): a remoteEnv key and a settings key with ${localEnv:USER} stay as written, strings resolve at any depth, and a number and a boolean stay unchanged', async () => {
    const label = 'c5660-keys-depth';
    const {HOME: home = '', USER: user = ''} = process.env;
    if (user === '') {
      throw new Error('USER is empty in the launch');
    }
    const {name, containerId, folder} = await connectedWindow(label, {
      remoteEnv: {'${localEnv:USER}_KEY': 'k'},
      postCreateCommand: 'env > /tmp/c5660-env',
      customizations: {
        vscode: {
          settings: {
            '${localEnv:USER}': 'kept',
            'c5660.string': '${localEnv:HOME}',
            'c5660.nested': {inner: '${localEnv:HOME}'},
            'c5660.array': ['${localEnv:HOME}'],
            'c5660.number': 7,
            'c5660.flag': true,
          },
        },
      },
    });
    try {
      let settings: Record<string, unknown> | undefined;
      await waitFor(
        'the machine settings of the container',
        async () => {
          settings = await machineSettingsOf(containerId);
          return settings !== undefined;
        },
        60_000,
      );
      const environment = await textOfFile(containerId, '/tmp/c5660-env');
      deepStrictEqual(
        {
          literalKey: settings?.['${localEnv:USER}'],
          substitutedKey: Object.keys(settings ?? {}).includes(user),
          string: settings?.['c5660.string'],
          nested: settings?.['c5660.nested'],
          array: settings?.['c5660.array'],
          number: settings?.['c5660.number'],
          flag: settings?.['c5660.flag'],
          envSubstitutedKey: environment
            .split('\n')
            .some(line => line.startsWith(`${user}_KEY=`)),
          envKeyAsWritten: environment
            .split('\n')
            .includes('${localEnv:USER}_KEY=k'),
        },
        {
          literalKey: 'kept',
          substitutedKey: false,
          string: home,
          nested: {inner: home},
          array: [home],
          number: 7,
          flag: true,
          envSubstitutedKey: false,
          envKeyAsWritten: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
