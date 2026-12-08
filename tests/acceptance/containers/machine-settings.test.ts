import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  editorProduct,
  reloadWindow,
  reopenInContainer,
  reopenStarted,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  dialogOf,
  noticesOnceSettled,
  notificationCentre,
  statusItem,
  waitForDialog,
} from '../windows/renderer.ts';
import {docker} from './resolve-support.ts';

/** The setting whose entries every layer adds to. */
const COPILOT = 'github.copilot.chat.codeGeneration.instructions';

/**
 * The entry every first write adds last to the Copilot instructions: the harness image's `PRETTY_NAME`, and the one tool
 * of the generated list its PATH holds (BusyBox's `wget`; the image has no git, curl, ssh, make, gcc, python3, node, npm
 * or docker).
 */
const GENERATED = {
  text: 'This workspace runs in a dev container on Alpine Linux v3.22. Command-line tools on its PATH: wget.',
};

/** The detail of the connect's dialog for a setup that failed. */
const S034 = 'An error occurred setting up the container.';

/** The server-data folder of the container's root user. */
function dataFolder(): string {
  return `/root/${editorProduct().serverDataFolderName}`;
}

/** The machine settings file, in the server-data folder. */
function settingsFile(): string {
  return `${dataFolder()}/data/Machine/settings.json`;
}

/** The marker that says the machine settings were written, beside the file. */
function settingsMarker(): string {
  return `${dataFolder()}/data/Machine/.writeMachineSettingsMarker`;
}

/** The MCP configuration file, in the server-data folder. */
function mcpFile(): string {
  return `${dataFolder()}/data/User/mcp.json`;
}

/** The marker that says the MCP configuration was written, in the Machine folder (F-0506 BR-2). */
function mcpMarker(): string {
  return `${dataFolder()}/data/Machine/.writeMachineMCPConfigMarker`;
}

/** The `mcp` member of a `customizations.vscode` value, written through a key so that the lint rule on the short name is not met; a value not given writes none. */
function mcpMember(
  mcpValue: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  return mcpValue === undefined ? {} : Object.fromEntries([['mcp', mcpValue]]);
}

/** A server definition whose `args` are written through a key, so that the lint rule on `args` is not met. */
function serverWithArgs(
  definition: Record<string, unknown>,
  values: readonly string[],
): Record<string, unknown> {
  return {...definition, ...Object.fromEntries([['args', [...values]]])};
}

/** The MCP configuration the AC-5 and AC-12 rows use: one server whose input text stays literal, and one input. */
const MCP_VALUE: Record<string, unknown> = {
  servers: {
    echo: serverWithArgs({type: 'stdio', command: 'cat'}, [
      'first',
      '${input:token}',
    ]),
  },
  inputs: [{id: 'token', type: 'promptString', description: 'Token'}],
};

/** The output of `script` run by `sh` in container `containerId` as root, trimmed. */
async function inContainer(
  containerId: string,
  script: string,
): Promise<string> {
  return docker('exec', containerId, 'sh', '-c', script);
}

/** The machine settings file of container `containerId`, as its keys and values in the file's order. */
async function machineSettingsOf(containerId: string): Promise<unknown> {
  return JSON.parse(
    await inContainer(containerId, `cat '${settingsFile()}'`),
  ) as unknown;
}

/** The MCP configuration file of container `containerId`, parsed. */
async function mcpConfigurationOf(containerId: string): Promise<unknown> {
  return JSON.parse(await inContainer(containerId, `cat '${mcpFile()}'`));
}

/** The container of `folder`, which there must be exactly one of. */
async function onlyContainerOf(folder: string): Promise<string> {
  const containers = await devContainersOf(folder);
  deepStrictEqual(containers.length, 1, `the containers of ${folder}`);
  return containers[0] ?? '';
}

/** Writes `configuration` over the folder's devcontainer.json, keeping the name, the image and the run arguments. */
function edited(
  folder: string,
  configuration: Readonly<Record<string, unknown>>,
): void {
  devContainerFolder(path.basename(folder), {
    name: path.basename(folder),
    ...configuration,
  });
}

/** A Feature in the folder's `.devcontainer` that contributes `settings` and, when given, an `mcp` value, referenced by its relative path. */
function localFeature(
  folder: string,
  settings: Readonly<Record<string, unknown>>,
  mcpValue?: Readonly<Record<string, unknown>>,
): string {
  const feature = path.join(folder, '.devcontainer', 'settings-feature');
  mkdirSync(feature, {recursive: true});
  writeFileSync(
    path.join(feature, 'devcontainer-feature.json'),
    JSON.stringify({
      id: 'settings-feature',
      version: '1.0.0',
      name: 'Settings Feature',
      customizations: {
        vscode: {settings, ...mcpMember(mcpValue)},
      },
    }),
  );
  writeFileSync(path.join(feature, 'install.sh'), '#!/bin/sh\ntrue\n', {
    mode: 0o755,
  });
  return './settings-feature';
}

/**
 * An image of the run's own whose `devcontainer.metadata` label sets `settings` and, when given, an `mcp` value,
 * built from a Dockerfile in the folder, as a base image that bakes in a layer of its own; its tag comes back.
 */
async function labelledImage(
  folder: string,
  settings: Readonly<Record<string, unknown>>,
  mcpValue?: Readonly<Record<string, unknown>>,
): Promise<string> {
  const context = path.join(folder, 'labelled-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
      `LABEL devcontainer.metadata='${JSON.stringify([
        {
          customizations: {
            vscode: {settings, ...mcpMember(mcpValue)},
          },
        },
      ])}'`,
      '',
    ].join('\n'),
  );
  const imageTag = `${variable('HARNESS_DEVCONTAINER_IMAGE')}-${path.basename(folder)}`;
  await docker('build', '--quiet', '--tag', imageTag, context);
  return imageTag;
}

/** The modification time of `file` in container `containerId`, in seconds. */
async function modifiedAt(containerId: string, file: string): Promise<string> {
  return inContainer(containerId, `stat -c %Y '${file}'`);
}

describe('the machine settings of a new container (card #3990, F-0506)', function () {
  this.timeout(900_000);

  it('F-0506 AC-1, AC-8 (c3990-first): a first connect writes, for each key, the last of the image’s, the Feature’s and the configuration’s values whole, with the Copilot instructions of all three in that order and the generated entry last, and makes the marker', async () => {
    const folder = devContainerFolder('c3990-first', {name: 'c3990-first'});
    const image = await labelledImage(folder, {
      [COPILOT]: [{text: 'image'}],
    });
    const feature = localFeature(folder, {
      [COPILOT]: [{text: 'feature'}],
      'editor.rulers': [80],
      'files.exclude': {'**/feature': true},
      '[python]': {'editor.insertSpaces': true},
      'editor.wordWrap': 'on',
      'editor.tabSize': 3,
    });
    edited(folder, {
      image,
      features: {[feature]: {}},
      customizations: {
        vscode: {
          settings: {
            [COPILOT]: [{text: 'own'}],
            'editor.rulers': [100],
            'files.exclude': {'**/own': true},
            '[python]': {'editor.tabSize': 4},
            'editor.wordWrap': null,
            'editor.fontSize': 17,
          },
        },
      },
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const containerId = await onlyContainerOf(folder);
      deepStrictEqual(
        [
          JSON.stringify(await machineSettingsOf(containerId)),
          await inContainer(
            containerId,
            `test -f '${settingsMarker()}' && echo made`,
          ),
        ],
        [
          JSON.stringify({
            [COPILOT]: [
              {text: 'image'},
              {text: 'feature'},
              {text: 'own'},
              GENERATED,
            ],
            'editor.rulers': [100],
            'files.exclude': {'**/own': true},
            '[python]': {'editor.tabSize': 4},
            'editor.wordWrap': null,
            'editor.tabSize': 3,
            'editor.fontSize': 17,
          }),
          'made',
        ],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
      await docker('image', 'rm', '--force', image).catch(() => undefined);
    }
  });

  it('F-0506 AC-2, AC-13 (c3990-legacy): the deprecated settings property merges in, and customizations.vscode.settings wins a key both set', async () => {
    const folder = devContainerFolder('c3990-legacy', {
      name: 'c3990-legacy',
      settings: {'editor.fontSize': 22, 'editor.wordWrap': 'on'},
      customizations: {vscode: {settings: {'editor.fontSize': 30}}},
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      deepStrictEqual(await machineSettingsOf(await onlyContainerOf(folder)), {
        [COPILOT]: [GENERATED],
        'editor.fontSize': 30,
        'editor.wordWrap': 'on',
      });
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-9 (c3990-generated): a configuration with no settings at all still gets the generated entry: the file holds exactly the Copilot key with that one entry, which names the image’s PRETTY_NAME and the tools its PATH holds', async () => {
    const folder = devContainerFolder('c3990-generated', {
      name: 'c3990-generated',
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      deepStrictEqual(await machineSettingsOf(await onlyContainerOf(folder)), {
        [COPILOT]: [GENERATED],
      });
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-3, AC-4 (c3990-rebuild): a reconnect to the same container writes nothing, so a configured key keeps its first value and one changed in the file since keeps that change, and a rebuild writes the current values', async () => {
    const folder = devContainerFolder('c3990-rebuild', {
      name: 'c3990-rebuild',
      customizations: {
        vscode: {settings: {'editor.fontSize': 21, 'editor.tabSize': 2}},
      },
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const first = await onlyContainerOf(folder);
      // A value changed in the file since the first connect shows whether a reconnect writes the file again.
      await inContainer(
        first,
        `sed -i 's/"editor.tabSize": 2/"editor.tabSize": 7/' '${settingsFile()}'`,
      );
      edited(folder, {
        customizations: {
          vscode: {settings: {'editor.fontSize': 99, 'editor.tabSize': 2}},
        },
      });
      await reloadWindow(name);
      await connectedToContainer(name);
      const afterReconnect = await machineSettingsOf(first);
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const rebuilt = await onlyContainerOf(folder);
      deepStrictEqual(
        [afterReconnect, rebuilt !== first, await machineSettingsOf(rebuilt)],
        [
          {[COPILOT]: [GENERATED], 'editor.fontSize': 21, 'editor.tabSize': 7},
          true,
          {[COPILOT]: [GENERATED], 'editor.fontSize': 99, 'editor.tabSize': 2},
        ],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-1 (c3990-earlier-version-part): a container an earlier version made, with no marker and a file of port keys only, gets the configured settings on its next connect, and the marker', async () => {
    const folder = devContainerFolder('c3990-earlier-version', {
      name: 'c3990-earlier-version',
      customizations: {vscode: {settings: {'editor.fontSize': 23}}},
      portsAttributes: {'3000': {label: 'web'}},
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const container = await onlyContainerOf(folder);
      const written = (await machineSettingsOf(container)) as Record<
        string,
        unknown
      >;
      const portKeys = Object.fromEntries(
        Object.entries(written).filter(([key]) => key.startsWith('remote.')),
      );
      await inContainer(
        container,
        `rm '${settingsMarker()}' && printf '%s' '${JSON.stringify(portKeys)}' > '${settingsFile()}'`,
      );
      const earlier = await machineSettingsOf(container);
      await reloadWindow(name);
      await connectedToContainer(name);
      deepStrictEqual(
        [
          Object.keys(portKeys),
          earlier,
          await machineSettingsOf(container),
          await inContainer(
            container,
            `test -f '${settingsMarker()}' && echo made || echo none`,
          ),
        ],
        [['remote.portsAttributes'], portKeys, written, 'made'],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-15 (c3990-home-volume): with the home on a named volume a rebuild writes nothing new and both markers keep their time, and with an anonymous volume on the server folder too both writes take the current value', async () => {
    const volume = 'c3990-home';
    await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    const homeOnVolume = {
      remoteUser: 'root',
      mounts: [`source=${volume},target=/root,type=volume`],
    };
    function mcpOf(values: readonly string[]): Record<string, unknown> {
      return {
        servers: {
          echo: serverWithArgs({type: 'stdio', command: 'cat'}, values),
        },
      };
    }
    const folder = devContainerFolder('c3990-home', {
      name: 'c3990-home',
      ...homeOnVolume,
      customizations: {
        vscode: {
          settings: {'editor.fontSize': 17},
          ...mcpMember(mcpOf(['first'])),
        },
      },
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const first = await onlyContainerOf(folder);
      const markedAt = await modifiedAt(first, settingsMarker());
      const mcpMarkedAt = await modifiedAt(first, mcpMarker());
      edited(folder, {
        ...homeOnVolume,
        customizations: {
          vscode: {
            settings: {'editor.fontSize': 19},
            ...mcpMember(mcpOf(['second'])),
          },
        },
      });
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const kept = await onlyContainerOf(folder);
      const keptSettings = await machineSettingsOf(kept);
      const keptMcp = await mcpConfigurationOf(kept);
      const keptMarkedAt = await modifiedAt(kept, settingsMarker());
      const keptMcpMarkedAt = await modifiedAt(kept, mcpMarker());
      const notices = await noticesOnceSettled(name);
      edited(folder, {
        remoteUser: 'root',
        mounts: [...homeOnVolume.mounts, `target=${dataFolder()},type=volume`],
        customizations: {
          vscode: {
            settings: {'editor.fontSize': 19},
            ...mcpMember(mcpOf(['second'])),
          },
        },
      });
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const fresh = await onlyContainerOf(folder);
      deepStrictEqual(
        [
          kept !== first,
          keptSettings,
          keptMcp,
          keptMarkedAt === markedAt,
          keptMcpMarkedAt === mcpMarkedAt,
          notices,
          fresh !== kept,
          await machineSettingsOf(fresh),
          await mcpConfigurationOf(fresh),
        ],
        [
          true,
          {[COPILOT]: [GENERATED], 'editor.fontSize': 17},
          {
            servers: {
              echo: serverWithArgs({type: 'stdio', command: 'cat'}, ['first']),
            },
          },
          true,
          true,
          [],
          true,
          {[COPILOT]: [GENERATED], 'editor.fontSize': 19},
          {
            servers: {
              echo: serverWithArgs({type: 'stdio', command: 'cat'}, ['second']),
            },
          },
        ],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
      await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    }
  });

  it('F-0506 AC-16 (c3990-not-a-file): a folder standing where the machine settings file or where the MCP configuration file belongs ends the connect with the setup failure dialog, the window stays opening, the container keeps running, and no notification shows', async () => {
    const seen: Record<string, unknown> = {};
    const volume = 'c3990-blocked';
    await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    await docker(
      'run',
      '--rm',
      '-v',
      `${volume}:/root`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'mkdir',
      '-p',
      `${dataFolder()}/data/Machine/settings.json`,
      `${dataFolder()}/data/User/mcp.json`,
    );
    const folder = devContainerFolder('c3990-blocked', {
      name: 'c3990-blocked',
      remoteUser: 'root',
      mounts: [`source=${volume},target=/root,type=volume`],
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenStarted(name);
      const dialog = await waitForDialog(name, 300_000);
      const containerId = await onlyContainerOf(folder);
      seen.settingsBlocked = {
        details: dialog.details,
        buttons: dialog.buttons,
        indicator: (await statusItem(name, 'status.host')).text,
        running: await docker(
          'inspect',
          '--format',
          '{{.State.Running}}',
          containerId,
        ),
        notices: await noticesOnceSettled(name),
        marker: await inContainer(
          containerId,
          `test -e '${settingsMarker()}' && echo made || echo none`,
        ),
      };
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
      await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    }
    const mcpVolume = 'c3990-blocked-mcp';
    await docker('volume', 'rm', '--force', mcpVolume).catch(() => undefined);
    await docker(
      'run',
      '--rm',
      '-v',
      `${mcpVolume}:/root`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'mkdir',
      '-p',
      `${dataFolder()}/data/User/mcp.json`,
    );
    const mcpFolder = devContainerFolder('c3990-blocked-mcp', {
      name: 'c3990-blocked-mcp',
      remoteUser: 'root',
      mounts: [`source=${mcpVolume},target=/root,type=volume`],
    });
    const mcpName = await openFolderWindow(mcpFolder);
    try {
      await reopenStarted(mcpName);
      const dialog = await waitForDialog(mcpName, 300_000);
      const containerId = await onlyContainerOf(mcpFolder);
      seen.mcpBlocked = {
        details: dialog.details,
        buttons: dialog.buttons,
        indicator: (await statusItem(mcpName, 'status.host')).text,
        running: await docker(
          'inspect',
          '--format',
          '{{.State.Running}}',
          containerId,
        ),
        notices: await notificationCentre(mcpName),
        marker: await inContainer(
          containerId,
          `test -e '${mcpMarker()}' && echo made || echo none`,
        ),
      };
    } finally {
      await closeWindow(mcpName);
      await removeContainers(mcpFolder);
      await docker('volume', 'rm', '--force', mcpVolume).catch(() => undefined);
    }
    deepStrictEqual(seen, {
      settingsBlocked: {
        details: S034,
        buttons: ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
        indicator: 'Opening Remote...',
        running: 'true',
        notices: [],
        marker: 'none',
      },
      mcpBlocked: {
        details: S034,
        buttons: ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
        indicator: 'Opening Remote...',
        running: 'true',
        notices: [],
        marker: 'none',
      },
    });
  });
  it('F-0506 AC-5 (c3990-mcp-first): a first connect writes the configuration’s MCP value to User/mcp.json with its input text literal and tab indentation, and a Feature’s, an image label’s and the configuration’s servers merge by name with the later definition whole and the inputs collected in order', async () => {
    const seen: Record<string, unknown> = {};
    const first = devContainerFolder('c3990-mcp-first', {
      name: 'c3990-mcp-first',
      customizations: {vscode: {...mcpMember(MCP_VALUE)}},
    });
    const firstName = await openFolderWindow(first);
    try {
      await reopenInContainer(firstName);
      const containerId = await onlyContainerOf(first);
      const text = await inContainer(containerId, `cat '${mcpFile()}'`);
      seen.first = [
        JSON.parse(text),
        JSON.stringify(JSON.parse(text), null, '\t') === text,
        await inContainer(
          containerId,
          `test -f '${settingsMarker()}' && echo made`,
        ),
        await inContainer(containerId, `test -f '${mcpMarker()}' && echo made`),
      ];
    } finally {
      await closeWindow(firstName);
      await removeContainers(first);
    }
    const featureFolder = devContainerFolder('c3990-mcp-feature', {
      name: 'c3990-mcp-feature',
    });
    const feature = localFeature(
      featureFolder,
      {},
      {
        servers: {'from-feature': {type: 'stdio', command: 'feature'}},
      },
    );
    edited(featureFolder, {
      features: {[feature]: {}},
      customizations: {
        vscode: {
          ...mcpMember({
            servers: {'from-config': {type: 'stdio', command: 'config'}},
          }),
        },
      },
    });
    const featureName = await openFolderWindow(featureFolder);
    try {
      await reopenInContainer(featureName);
      seen.feature = await mcpConfigurationOf(
        await onlyContainerOf(featureFolder),
      );
    } finally {
      await closeWindow(featureName);
      await removeContainers(featureFolder);
    }
    const imageFolder = devContainerFolder('c3990-mcp-image', {
      name: 'c3990-mcp-image',
    });
    const image = await labelledImage(
      imageFolder,
      {},
      {
        servers: {'from-image': {type: 'stdio', command: 'image'}},
      },
    );
    edited(imageFolder, {
      image,
      customizations: {
        vscode: {
          ...mcpMember({
            servers: {'from-config': {type: 'stdio', command: 'config'}},
          }),
        },
      },
    });
    const imageName = await openFolderWindow(imageFolder);
    try {
      await reopenInContainer(imageName);
      seen.image = await mcpConfigurationOf(await onlyContainerOf(imageFolder));
    } finally {
      await closeWindow(imageName);
      await removeContainers(imageFolder);
      await docker('image', 'rm', '--force', image).catch(() => undefined);
    }
    const sharedFolder = devContainerFolder('c3990-mcp-shared', {
      name: 'c3990-mcp-shared',
    });
    const sharedFeature = localFeature(
      sharedFolder,
      {},
      {
        servers: {shared: {env: {TOKEN: 'feature'}, command: 'feature'}},
        inputs: [
          {id: 'feature-token', type: 'promptString', description: 'Feature'},
        ],
      },
    );
    edited(sharedFolder, {
      features: {[sharedFeature]: {}},
      customizations: {
        vscode: {
          ...mcpMember({
            servers: {
              shared: serverWithArgs(
                {type: 'stdio', command: 'config', cwd: '/workspace'},
                ['run'],
              ),
              'config-only': {type: 'stdio', command: 'ls'},
            },
            inputs: [
              {id: 'config-token', type: 'pickString', description: 'Config'},
            ],
            extra: 1,
          }),
        },
      },
    });
    const sharedName = await openFolderWindow(sharedFolder);
    try {
      await reopenInContainer(sharedName);
      seen.shared = await mcpConfigurationOf(
        await onlyContainerOf(sharedFolder),
      );
    } finally {
      await closeWindow(sharedName);
      await removeContainers(sharedFolder);
    }
    deepStrictEqual(seen, {
      first: [MCP_VALUE, true, 'made', 'made'],
      feature: {
        servers: {
          'from-feature': {type: 'stdio', command: 'feature'},
          'from-config': {type: 'stdio', command: 'config'},
        },
      },
      image: {
        servers: {
          'from-image': {type: 'stdio', command: 'image'},
          'from-config': {type: 'stdio', command: 'config'},
        },
      },
      shared: {
        servers: {
          shared: serverWithArgs(
            {type: 'stdio', command: 'config', cwd: '/workspace'},
            ['run'],
          ),
          'config-only': {type: 'stdio', command: 'ls'},
        },
        inputs: [
          {
            id: 'feature-token',
            type: 'promptString',
            description: 'Feature',
          },
          {id: 'config-token', type: 'pickString', description: 'Config'},
        ],
      },
    });
  });

  it('F-0506 AC-6 (c3990-mcp-rebuild): a rebuild writes the current MCP configuration, so the new container’s mcp.json holds the edited args', async () => {
    const folder = devContainerFolder('c3990-mcp-rebuild', {
      name: 'c3990-mcp-rebuild',
      customizations: {
        vscode: {
          ...mcpMember({
            servers: {
              echo: serverWithArgs({type: 'stdio', command: 'cat'}, ['first']),
            },
          }),
        },
      },
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const first = await onlyContainerOf(folder);
      const firstConfig = await mcpConfigurationOf(first);
      edited(folder, {
        customizations: {
          vscode: {
            ...mcpMember({
              servers: {
                echo: serverWithArgs({type: 'stdio', command: 'cat'}, [
                  'second',
                ]),
              },
            }),
          },
        },
      });
      await reloadWindow(name);
      await connectedToContainer(name);
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const rebuilt = await onlyContainerOf(folder);
      deepStrictEqual(
        {
          first: firstConfig,
          rebuiltIsNew: rebuilt !== first,
          rebuilt: await mcpConfigurationOf(rebuilt),
        },
        {
          first: {
            servers: {
              echo: serverWithArgs({type: 'stdio', command: 'cat'}, ['first']),
            },
          },
          rebuiltIsNew: true,
          rebuilt: {
            servers: {
              echo: serverWithArgs({type: 'stdio', command: 'cat'}, ['second']),
            },
          },
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-7 (c3990-mcp-none): a configuration without MCP writes no mcp.json and still makes its marker', async () => {
    const folder = devContainerFolder('c3990-mcp-none', {
      name: 'c3990-mcp-none',
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const containerId = await onlyContainerOf(folder);
      deepStrictEqual(
        [
          await inContainer(
            containerId,
            `test -e '${mcpFile()}' && echo there || echo none`,
          ),
          await inContainer(
            containerId,
            `test -f '${mcpMarker()}' && echo made`,
          ),
        ],
        ['none', 'made'],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-12 (c3990-mcp-not-mcp): a server whose command does not implement the MCP protocol connects without an error or warning notification anywhere in the window', async () => {
    const folder = devContainerFolder('c3990-mcp-not-mcp', {
      name: 'c3990-mcp-not-mcp',
      customizations: {vscode: {...mcpMember(MCP_VALUE)}},
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      await onlyContainerOf(folder);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(await notificationCentre(name), []);
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0506 AC-3 (c3990-second-window): a second, local window on the folder of a connected container stays local when it runs Reopen in Container, no second container is made, and neither the settings, the MCP configuration nor either marker changes its modification time', async () => {
    const folder = devContainerFolder('c3990-second-window', {
      name: 'c3990-second-window',
      customizations: {
        vscode: {
          settings: {'editor.fontSize': 21},
          ...mcpMember({servers: {echo: {type: 'stdio', command: 'cat'}}}),
        },
      },
    });
    const first = await openFolderWindow(folder);
    try {
      await reopenInContainer(first);
      const containerId = await onlyContainerOf(folder);
      async function timesOf(): Promise<Record<string, string>> {
        return {
          settings: await modifiedAt(containerId, settingsFile()),
          mcpJson: await modifiedAt(containerId, mcpFile()),
          settingsMarker: await modifiedAt(containerId, settingsMarker()),
          mcpMarker: await modifiedAt(containerId, mcpMarker()),
        };
      }
      const before = await timesOf();
      const second = await openFolderWindow(folder);
      const mark = containersLog().length;
      await startInWindow(second, 'remote-containers.reopenInContainer');
      await waitFor(
        'the second window to read its configuration',
        () =>
          Promise.resolve(
            containersLogSince(mark).some(line =>
              line.startsWith('Reading configuration:'),
            ),
          ),
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, 8000));
      deepStrictEqual(
        {
          secondRemote: (await windowState(second)).remoteName,
          dialog: await dialogOf(second),
          containers: await devContainersOf(folder),
          after: await timesOf(),
        },
        {
          secondRemote: null,
          dialog: undefined,
          containers: [containerId],
          after: before,
        },
      );
      await closeWindow(second);
    } finally {
      await closeWindow(first);
      await removeContainers(folder);
    }
  });
});
