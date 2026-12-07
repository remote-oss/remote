import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  editorProduct,
  reloadWindow,
  connectedToContainer,
  reopenInContainer,
  reopenStarted,
  variable,
} from '../windows/harness.ts';
import {
  noticesOnceSettled,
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

/** A Feature in the folder's `.devcontainer` that contributes `settings`, referenced by its relative path. */
function localFeature(
  folder: string,
  settings: Readonly<Record<string, unknown>>,
): string {
  const feature = path.join(folder, '.devcontainer', 'settings-feature');
  mkdirSync(feature, {recursive: true});
  writeFileSync(
    path.join(feature, 'devcontainer-feature.json'),
    JSON.stringify({
      id: 'settings-feature',
      version: '1.0.0',
      name: 'Settings Feature',
      customizations: {vscode: {settings}},
    }),
  );
  writeFileSync(path.join(feature, 'install.sh'), '#!/bin/sh\ntrue\n', {
    mode: 0o755,
  });
  return './settings-feature';
}

/**
 * An image of the run's own whose `devcontainer.metadata` label sets `settings`, built from a Dockerfile in the
 * folder, as a base image that bakes in a layer of its own; its tag comes back.
 */
async function labelledImage(
  folder: string,
  settings: Readonly<Record<string, unknown>>,
): Promise<string> {
  const context = path.join(folder, 'labelled-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
      `LABEL devcontainer.metadata='${JSON.stringify([
        {customizations: {vscode: {settings}}},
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

  it('F-0506 AC-3, AC-4 (c3990-rebuild-part): a reconnect to the same container writes nothing, so a configured key keeps its first value and one changed in the file since keeps that change, and a rebuild writes the current values', async () => {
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

  it('F-0506 AC-15 (c3990-home-volume-part): with the home on a named volume a rebuild writes nothing new and the marker keeps its time, and with an anonymous volume on the server folder too it writes the current value', async () => {
    const volume = 'c3990-home';
    await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    const homeOnVolume = {
      remoteUser: 'root',
      mounts: [`source=${volume},target=/root,type=volume`],
    };
    const folder = devContainerFolder('c3990-home', {
      name: 'c3990-home',
      ...homeOnVolume,
      customizations: {vscode: {settings: {'editor.fontSize': 17}}},
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const first = await onlyContainerOf(folder);
      const markedAt = await modifiedAt(first, settingsMarker());
      edited(folder, {
        ...homeOnVolume,
        customizations: {vscode: {settings: {'editor.fontSize': 19}}},
      });
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const kept = await onlyContainerOf(folder);
      const keptSettings = await machineSettingsOf(kept);
      const keptMarkedAt = await modifiedAt(kept, settingsMarker());
      const notices = await noticesOnceSettled(name);
      edited(folder, {
        remoteUser: 'root',
        mounts: [...homeOnVolume.mounts, `target=${dataFolder()},type=volume`],
        customizations: {vscode: {settings: {'editor.fontSize': 19}}},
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
          keptMarkedAt === markedAt,
          notices,
          fresh !== kept,
          await machineSettingsOf(fresh),
        ],
        [
          true,
          {[COPILOT]: [GENERATED], 'editor.fontSize': 17},
          true,
          [],
          true,
          {[COPILOT]: [GENERATED], 'editor.fontSize': 19},
        ],
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
      await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    }
  });

  it('F-0506 AC-16 (c3990-not-a-file-part): a folder where the machine settings file belongs ends the connect with the setup failure dialog, the window stays opening, the container keeps running, and no notification shows', async () => {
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
      deepStrictEqual(
        {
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
        },
        {
          details: S034,
          buttons: [
            'Edit devcontainer.json Locally',
            'More Actions...',
            'Retry',
          ],
          indicator: 'Opening Remote...',
          running: 'true',
          notices: [],
          marker: 'none',
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
      await docker('volume', 'rm', '--force', volume).catch(() => undefined);
    }
  });
});
