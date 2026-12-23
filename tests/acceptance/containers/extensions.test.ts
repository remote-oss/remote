import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer, type IncomingMessage} from 'node:http';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Duplex} from 'node:stream';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reloadingCommand,
  reopenInContainer,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  attachedToIn,
  docker,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {installedIn} from '../windows/container-extensions.ts';
import {ownExtensionsOf} from '../windows/own-extensions.ts';
import {
  dialogOf,
  extensionStatusShown,
  extensionsViewSections,
  notificationCentre,
  openNotificationCentre,
  toastFacts,
  toastsSeen,
  watchToasts,
} from '../windows/renderer.ts';

/** How long the install may take after the window is connected: the window does not wait for it (F-0505 BR-8). */
const INSTALL_MILLISECONDS = 90_000;

/** The folder of the extension the configuration lists. */
const DRACULA_ID = 'dracula-theme.theme-dracula';

const DRACULA_PREFIX = `${DRACULA_ID}-`;

/** The ESLint extension, which Open VSX publishes at the version the row pins. */
const ESLINT_ID = 'dbaeumer.vscode-eslint';

const ESLINT_PREFIX = `${ESLINT_ID}-`;

/** The version the configuration pins, in the upper-case form of the id. */
const ESLINT_PINNED = 'DBAEUMER.VSCODE-ESLINT@3.0.10';

/** The display name Open VSX gives dracula, which the Extensions view lists it under. */
const DRACULA_NAME = 'Dracula Theme Official';

/** The YAML extension, whose newest pre-release is newer than its newest stable version on Open VSX. */
const YAML_ID = 'redhat.vscode-yaml';

const YAML_PREFIX = `${YAML_ID}-`;

/** A small extension of the run's third install: with the others it is held past the connect by a proxy. */
const TOML_ID = 'tamasfe.even-better-toml';

const TOML_PREFIX = `${TOML_ID}-`;

/** A proxy for the container that opens each tunnel only after `holdMillis`, and the targets it was asked for. */
async function holdingProxy(holdMillis: number): Promise<{
  port: number;
  asked: string[];
  stop(): void;
}> {
  const asked: string[] = [];
  const server = createServer();
  server.on('connect', (request: IncomingMessage, client: Duplex) => {
    const target = request.url ?? '';
    asked.push(target);
    const [host = '', port = '443'] = target.split(':');
    client.on('error', () => undefined);
    const timer = setTimeout(() => {
      const upstream = connect(Number(port), host, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
    }, holdMillis);
    client.on('close', () => {
      clearTimeout(timer);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : 0,
    asked,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The newest stable version of the YAML extension on Open VSX when this row was written; its pre-releases are newer. */
const STABLE_YAML = '2.0.0';

/** The gallery the editor installs from, the product's service address (Open VSX), which answers the extension query. */
const GALLERY_SERVICE = 'https://open-vsx.org/vscode/gallery';

/** The gallery query flags that bring every version with its properties. */
const GALLERY_VERSIONS_AND_PROPERTIES = 17;

/** The suffix the server gives the folder of a universal extension it installs from the gallery, which one it installs from a package file lacks. */
const UNIVERSAL = '-universal';

/** Core's own progress while a window activates its extensions: it is listed for a moment after any connect. */
const CORE_ACTIVATION_PROGRESS = 'Activating Extensions...';

/** The notification centre of window `name` once core's activation progress has left it, within 30 s. */
async function settledCentre(name: string): Promise<string[]> {
  let notices: string[] = [];
  await waitFor(
    `core's ${CORE_ACTIVATION_PROGRESS} to leave the notification centre of ${name}`,
    async () => {
      notices = await notificationCentre(name);
      return !notices.includes(CORE_ACTIVATION_PROGRESS);
    },
    30_000,
  );
  return notices;
}

describe('the configuration’s extensions in the container (card containers-16)', function () {
  this.timeout(600_000);

  it('F-0505 AC-1, AC-12, AC-34 (gate-row-12): an id of the configuration is installed in the new container without holding the window, and a malformed id beside it is no notice', async () => {
    const folder = devContainerFolder('gate-extensions', {
      customizations: {
        vscode: {extensions: ['dracula-theme.theme-dracula', 'not-an-id']},
      },
    });
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    const connectedAt = Date.now();
    const [containerId = ''] = await devContainersOf(folder);
    await waitFor(
      'the extension folder of dracula-theme.theme-dracula',
      async () =>
        (await installedIn(containerId)).some(entry =>
          entry.startsWith(DRACULA_PREFIX),
        ),
      INSTALL_MILLISECONDS,
    );
    console.log(
      `containers-16 row 12: the window was connected ${String(Date.now() - connectedAt)} ms before the extension folder existed`,
    );
    const installed = await installedIn(containerId);
    const notices = await settledCentre(name);
    if (notices.length > 0) {
      await openNotificationCentre(name);
      console.log(
        `gate-row-12 notices with their sources: ${JSON.stringify(await toastFacts(name))}`,
      );
    }
    await closeWindow(name);
    deepStrictEqual(
      [
        installed.filter(entry => entry.startsWith(DRACULA_PREFIX)).length,
        notices,
        ownExtensionsOf(installed),
      ],
      [1, [], []],
    );
  });

  it('F-0505 AC-1, AC-34 (c5497-no-install-progress): with several plain ids, installs held past the connect, the window is connected before any install ends, each id gets one folder, and no toast but the connect’s own and core’s activation one appears while they install', async () => {
    const cacheRoot = path.join(
      variable('HARNESS_RUN_FOLDER'),
      `c5497-cache-${String(Date.now())}`,
    );
    const proxy = await holdingProxy(30_000);
    const proxyAddress = `http://host.docker.internal:${String(proxy.port)}`;
    const folder = devContainerFolder('c5497-no-install-progress', {
      customizations: {
        vscode: {extensions: [DRACULA_ID, YAML_ID, TOML_ID]},
      },
      containerEnv: {HTTPS_PROXY: proxyAddress, https_proxy: proxyAddress},
      runArgs: [
        ...runLabelArguments(),
        '--add-host=host.docker.internal:host-gateway',
      ],
    });
    await setUserSetting('remote.serverDownloadFolder', cacheRoot);
    await setUserSetting('dev.containers.cacheVolume', false);
    try {
      const {name, containerId} = await connected(folder);
      await watchToasts(name, '');
      const atConnect = await installedIn(containerId);
      await waitFor(
        'the three extension folders',
        async () => {
          const folders = await installedIn(containerId);
          return [DRACULA_PREFIX, YAML_PREFIX, TOML_PREFIX].every(
            prefix => startingWith(folders, prefix).length > 0,
          );
        },
        300_000,
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      const installed = await installedIn(containerId);
      const seen = (await toastsSeen(name)).filter(
        entry =>
          !entry.startsWith('Connecting to Dev Container') &&
          !entry.startsWith(CORE_ACTIVATION_PROGRESS),
      );
      await closeWindow(name);
      deepStrictEqual(
        [
          atConnect.filter(entry => entry !== 'extensions.json'),
          startingWith(installed, DRACULA_PREFIX).length,
          startingWith(installed, YAML_PREFIX).length,
          startingWith(installed, TOML_PREFIX).length,
          seen,
          proxy.asked.some(target => target.startsWith('open-vsx.org:')),
        ],
        [[], 1, 1, 1, [], true],
      );
    } finally {
      proxy.stop();
      await setUserSetting('dev.containers.cacheVolume', undefined);
      await setUserSetting('remote.serverDownloadFolder', undefined);
      rmSync(cacheRoot, {recursive: true, force: true});
      await removeContainers(folder);
    }
  }).timeout(600_000);

  /** The latest stable version of dracula on Open VSX, which an unpinned id installs. */
  async function latestDracula(): Promise<string> {
    return openVsxVersion('dracula-theme/theme-dracula');
  }

  /** The `version` field of Open VSX's answer for `path`, read when the row runs. */
  async function openVsxVersion(path: string): Promise<string> {
    const answer = await fetch(`https://open-vsx.org/api/${path}`);
    return ((await answer.json()) as {version: string}).version;
  }

  /** The newest pre-release version the gallery lists for `extensionId`, asked of the same service and with the same query the editor installs from. */
  async function galleryPrerelease(extensionId: string): Promise<string> {
    const answer = await fetch(`${GALLERY_SERVICE}/extensionquery`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json;api-version=3.0-preview.1',
      },
      body: JSON.stringify({
        filters: [
          {
            criteria: [{filterType: 7, value: extensionId}],
            pageNumber: 1,
            pageSize: 1,
          },
        ],
        flags: GALLERY_VERSIONS_AND_PROPERTIES,
      }),
    });
    if (!answer.ok) {
      throw new Error(
        `the gallery answered ${String(answer.status)} to the query for ${extensionId}`,
      );
    }
    const versions = (
      (await answer.json()) as {
        results: Array<{
          extensions: Array<{
            versions: Array<{
              version: string;
              properties?: Array<{key: string; value: string}>;
            }>;
          }>;
        }>;
      }
    ).results[0]?.extensions[0]?.versions;
    if (versions === undefined) {
      throw new Error(`the gallery lists no extension ${extensionId}`);
    }
    const prerelease = versions.find(entry =>
      entry.properties?.some(
        property =>
          property.key === 'Microsoft.VisualStudio.Code.PreRelease' &&
          property.value === 'true',
      ),
    );
    if (prerelease === undefined) {
      throw new Error(`the gallery lists no pre-release of ${extensionId}`);
    }
    return prerelease.version;
  }

  /** Opens `folder`, reopens it in its container and gives the window and the container's id. */
  async function connected(
    folder: string,
  ): Promise<{name: string; containerId: string}> {
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    const [containerId = ''] = await devContainersOf(folder);
    return {name, containerId};
  }

  /** Waits until the folders installed in `containerId` satisfy `ready`, and gives them. */
  async function installedWhen(
    containerId: string,
    ready: (folders: string[]) => boolean,
  ): Promise<string[]> {
    await waitFor(
      'the extension folders',
      async () => ready(await installedIn(containerId)),
      INSTALL_MILLISECONDS,
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    return installedIn(containerId);
  }

  /** Sets the setting to the YAML extension’s `@prerelease` and a -id entry that takes dracula out, connects `folder`, waits until the YAML extension is installed, closes the window and gives the installed folders. */
  async function installedWithout(folder: string): Promise<string[]> {
    await setUserSetting('dev.containers.defaultExtensions', [
      `${YAML_ID}@prerelease`,
      `-${DRACULA_ID}`,
    ]);
    const {name, containerId} = await connected(folder);
    const installed = await installedWhen(
      containerId,
      folders => startingWith(folders, YAML_PREFIX).length > 0,
    );
    await closeWindow(name);
    return installed;
  }

  /** The folders of `folders` that begin with `prefix`. */
  function startingWith(folders: string[], prefix: string): string[] {
    return folders.filter(entry => entry.startsWith(prefix));
  }

  /** What a container whose configuration lists `invalid` before dracula shows, read once dracula is installed and again 60 s later: the folder count, the centre, the container section's entries, whether dracula's status marker is shown, and the centre again. */
  async function invalidBeside(
    label: string,
    invalid: string,
  ): Promise<unknown[]> {
    const folder = devContainerFolder(label, {
      customizations: {vscode: {extensions: [invalid, DRACULA_ID]}},
    });
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      const centre = await settledCentre(name);
      await new Promise(resolve => setTimeout(resolve, 60_000));
      await inWindow(name, 'workbench.view.extensions');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const sections = await extensionsViewSections(name);
      const container = sections.find(section =>
        /dev container/i.test(section.title),
      );
      const indicator = await extensionStatusShown(name, DRACULA_NAME);
      const later = await notificationCentre(name);
      await closeWindow(name);
      return [
        startingWith(installed, DRACULA_PREFIX).length,
        centre,
        container?.entries,
        indicator,
        later,
      ];
    } finally {
      await removeContainers(folder);
    }
  }

  it('F-0505 AC-2 (c66-pin): an id suffixed with an exact version installs exactly that version', async () => {
    const folder = devContainerFolder('c66-pin', {
      customizations: {vscode: {extensions: [`${DRACULA_ID}@2.24.2`]}},
    });
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(
        [startingWith(installed, DRACULA_PREFIX), ownExtensionsOf(installed)],
        [[`${DRACULA_PREFIX}2.24.2${UNIVERSAL}`], []],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-3 (c66-prerelease): an id suffixed with @prerelease installs the latest pre-release when the extension has one, one that is not its stable version, and the latest version when it has none', async () => {
    const folder = devContainerFolder('c66-prerelease', {
      customizations: {
        vscode: {
          extensions: [`${YAML_ID}@prerelease`, `${DRACULA_ID}@prerelease`],
        },
      },
    });
    try {
      const prereleaseBefore = await galleryPrerelease(YAML_ID);
      const latest = await latestDracula();
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders =>
          startingWith(folders, YAML_PREFIX).length > 0 &&
          startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      await closeWindow(name);
      const prereleaseAfter = await galleryPrerelease(YAML_ID);
      deepStrictEqual(
        [
          startingWith(installed, YAML_PREFIX).length,
          [prereleaseBefore, prereleaseAfter].some(version =>
            installed.includes(`${YAML_PREFIX}${version}${UNIVERSAL}`),
          ),
          prereleaseAfter === STABLE_YAML,
          startingWith(installed, DRACULA_PREFIX),
        ],
        [1, true, false, [`${DRACULA_PREFIX}${latest}${UNIVERSAL}`]],
        `the gallery listed ${prereleaseBefore} before the connect and ${prereleaseAfter} after it; the container has ${installed.join(', ')}`,
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-5 (c66-default): an id of dev.containers.defaultExtensions is installed in a container whose configuration lists none', async () => {
    const folder = devContainerFolder('c66-default');
    await setUserSetting('dev.containers.defaultExtensions', [DRACULA_ID]);
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(startingWith(installed, DRACULA_PREFIX).length, 1);
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-7 (c5472-setting-prerelease): an @prerelease entry of dev.containers.defaultExtensions installs the extension’s latest pre-release in a container whose configuration lists nothing', async () => {
    const folder = devContainerFolder('c5472-setting-prerelease');
    await setUserSetting('dev.containers.defaultExtensions', [
      `${YAML_ID}@prerelease`,
      `-${DRACULA_ID}`,
    ]);
    try {
      const before = await galleryPrerelease(YAML_ID);
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, YAML_PREFIX).length > 0,
      );
      await closeWindow(name);
      const after = await galleryPrerelease(YAML_ID);
      deepStrictEqual(
        [
          startingWith(installed, YAML_PREFIX).length,
          [before, after].some(version =>
            installed.includes(`${YAML_PREFIX}${version}${UNIVERSAL}`),
          ),
          after === STABLE_YAML,
        ],
        [1, true, false],
      );
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-7 (c5472-minus-image): a -id entry of dev.containers.defaultExtensions keeps the id out of a container whose image’s metadata lists it', async () => {
    const image = 'remote-oss-acceptance-c5472-minus:1';
    const context = mkdtempSync(path.join(tmpdir(), 'c5472-'));
    writeFileSync(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"customizations":{"vscode":{"extensions":["${DRACULA_ID}"]}}}]'\n`,
    );
    await docker('build', '--tag', image, context);
    const folder = devContainerFolder('c5472-minus-image', {
      image,
      customizations: {vscode: {extensions: [YAML_ID]}},
    });
    try {
      const installed = await installedWithout(folder);
      deepStrictEqual(
        [
          startingWith(installed, YAML_PREFIX).length,
          startingWith(installed, DRACULA_PREFIX),
        ],
        [1, []],
      );
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await removeContainers(folder);
      await docker('rmi', '-f', image);
    }
  });

  it('F-0505 AC-7 (c5472-minus-config): a -id entry of dev.containers.defaultExtensions keeps the id out of a container whose devcontainer.json lists it', async () => {
    const folder = devContainerFolder('c5472-minus-config', {
      customizations: {vscode: {extensions: [DRACULA_ID, YAML_ID]}},
    });
    try {
      const installed = await installedWithout(folder);
      deepStrictEqual(
        [
          startingWith(installed, YAML_PREFIX).length,
          startingWith(installed, DRACULA_PREFIX),
        ],
        [1, []],
      );
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-22 (c5471-attach-default): an id of dev.containers.defaultExtensions is installed in a running container without devcontainer metadata the first time a window attaches to it', async () => {
    const group = 'c5471';
    const name = runScopedName('c5471-attach-default');
    await setUserSetting('dev.containers.defaultExtensions', [DRACULA_ID]);
    try {
      const containerId = await started(name, group);
      const metadata = await docker(
        'inspect',
        '-f',
        '{{index .Config.Labels "devcontainer.metadata"}}',
        containerId,
      );
      const window = await attachedToIn(group, name);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      await closeWindow(window);
      deepStrictEqual(
        [
          metadata === '' || metadata === '<no value>',
          startingWith(installed, DRACULA_PREFIX).length,
        ],
        [true, 1],
      );
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await setUserSetting('dev.containers.dockerPath', undefined);
      await removeGroup(group);
    }
  });

  it('F-0505 AC-39 (c5333-folder-only): an id that only the folder’s own settings name, under either key, is not installed in the new container', async () => {
    const folder = devContainerFolder('c5333-folder-only', {
      customizations: {vscode: {extensions: [YAML_ID]}},
    });
    mkdirSync(path.join(folder, '.vscode'), {recursive: true});
    writeFileSync(
      path.join(folder, '.vscode', 'settings.json'),
      JSON.stringify({
        'dev.containers.defaultExtensions': [DRACULA_ID],
        'remote.containers.defaultExtensions': [DRACULA_ID],
      }),
    );
    await setUserSetting('dev.containers.defaultExtensions', undefined);
    await setUserSetting('remote.containers.defaultExtensions', undefined);
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, YAML_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(
        [
          startingWith(installed, YAML_PREFIX).length,
          startingWith(installed, DRACULA_PREFIX),
        ],
        [1, []],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-8 (c66-deprecated): the deprecated top-level extensions list alone installs its ids', async () => {
    const folder = devContainerFolder('c66-deprecated', {
      extensions: [DRACULA_ID],
    });
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(startingWith(installed, DRACULA_PREFIX).length, 1);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-9 (c66-both): the top-level extensions and customizations.vscode.extensions with different ids install all of them', async () => {
    const folder = devContainerFolder('c66-both', {
      extensions: [DRACULA_ID],
      customizations: {vscode: {extensions: [YAML_ID]}},
    });
    try {
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders =>
          startingWith(folders, DRACULA_PREFIX).length > 0 &&
          startingWith(folders, YAML_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(
        [
          startingWith(installed, DRACULA_PREFIX).length,
          startingWith(installed, YAML_PREFIX).length,
        ],
        [1, 1],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-11 (c66-unpublished): an id with a version that was never published installs nothing and shows no notification, dialog or Extensions-view indicator', async () => {
    const folder = devContainerFolder('c66-unpublished', {
      customizations: {vscode: {extensions: [`${DRACULA_ID}@0.0.1`]}},
    });
    try {
      const {name, containerId} = await connected(folder);
      await new Promise(resolve => setTimeout(resolve, 20_000));
      await inWindow(name, 'workbench.view.extensions');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const result = [
        startingWith(await installedIn(containerId), DRACULA_PREFIX),
        await notificationCentre(name),
        await dialogOf(name),
        await extensionStatusShown(name, DRACULA_NAME),
      ];
      await closeWindow(name);
      deepStrictEqual(result, [[], [], undefined, undefined]);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-13 (c66-later-source): an unpinned dev.containers.defaultExtensions entry replaces a devcontainer.json pin of the same id without a notification', async () => {
    const folder = devContainerFolder('c66-later-source', {
      customizations: {vscode: {extensions: [`${DRACULA_ID}@2.24.2`]}},
    });
    await setUserSetting('dev.containers.defaultExtensions', [DRACULA_ID]);
    try {
      const latest = await latestDracula();
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, DRACULA_PREFIX).length > 0,
      );
      const notices = await notificationCentre(name);
      await closeWindow(name);
      deepStrictEqual(
        [
          startingWith(installed, DRACULA_PREFIX).map(folder =>
            folder.endsWith(UNIVERSAL)
              ? folder.slice(0, -UNIVERSAL.length)
              : folder,
          ),
          notices,
        ],
        [[`${DRACULA_PREFIX}${latest}`], []],
      );
    } finally {
      await setUserSetting('dev.containers.defaultExtensions', undefined);
      await removeContainers(folder);
    }
  });

  /**
   * Makes the container of `folder` with dracula installed, closes its window, edits the list to the YAML extension and
   * reopens the folder in a container, which is the existing one. By brief-release-1 ruling 15 no prompt is looked for.
   */
  async function reopenedAfterEdit(
    folder: string,
  ): Promise<{name: string; before: string; containerId: string}> {
    const first = await connected(folder);
    await installedWhen(
      first.containerId,
      folders => startingWith(folders, DRACULA_PREFIX).length > 0,
    );
    await closeWindow(first.name);
    const file = path.join(folder, '.devcontainer', 'devcontainer.json');
    writeFileSync(
      file,
      JSON.stringify({
        ...(JSON.parse(readFileSync(file, 'utf8')) as object),
        customizations: {vscode: {extensions: [YAML_ID]}},
      }),
    );
    const second = await connected(folder);
    return {
      name: second.name,
      before: first.containerId,
      containerId: second.containerId,
    };
  }

  it('F-0505 AC-14 (c66-ignore): by ruling 15, a reopen after the extension list was edited, with no rebuild, reuses the container and adds, removes and changes no extension', async () => {
    const folder = devContainerFolder('c66-ignore', {
      customizations: {vscode: {extensions: [DRACULA_ID]}},
    });
    try {
      const {name, before, containerId} = await reopenedAfterEdit(folder);
      await new Promise(resolve => setTimeout(resolve, 20_000));
      const installed = await installedIn(containerId);
      await closeWindow(name);
      deepStrictEqual(
        [
          containerId === before,
          startingWith(installed, YAML_PREFIX),
          startingWith(installed, DRACULA_PREFIX).length,
        ],
        [true, [], 1],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-15 (c66-rebuild): by ruling 15, rebuilding the container after the extension list was edited makes a new container that installs the current list and not dracula', async () => {
    const folder = devContainerFolder('c66-rebuild', {
      customizations: {vscode: {extensions: [DRACULA_ID]}},
    });
    try {
      const {name, before} = await reopenedAfterEdit(folder);
      await reloadingCommand(name, 'remote-containers.rebuildContainer');
      let rebuilt = '';
      await waitFor(
        'the rebuild to make a new container',
        async () => {
          const containerIds = await devContainersOf(folder);
          rebuilt = containerIds.find(each => each !== before) ?? '';
          return rebuilt !== '' && containerIds.length === 1;
        },
        240_000,
      );
      await connectedToContainer(name, 240_000);
      const installed = await installedWhen(
        rebuilt,
        folders => startingWith(folders, YAML_PREFIX).length > 0,
      );
      await closeWindow(name);
      deepStrictEqual(
        [
          startingWith(installed, DRACULA_PREFIX),
          startingWith(installed, YAML_PREFIX).length,
        ],
        [[], 1],
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0505 AC-32 (c5494-eslint-case): an image that lists eslint and a configuration that pins it in another case log both entries, and the container gets one eslint folder at the pinned version', async () => {
    const context = mkdtempSync(path.join(tmpdir(), 'c5494-'));
    writeFileSync(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='[{"customizations":{"vscode":{"extensions":["${ESLINT_ID}"]}}}]'\n`,
    );
    const image = 'remote-oss-acceptance-c5494-eslint:1';
    await docker('build', '--tag', image, context);
    const folder = devContainerFolder('c5494-eslint-case', {
      image,
      customizations: {vscode: {extensions: [ESLINT_PINNED]}},
    });
    try {
      const mark = containersLog().length;
      const {name, containerId} = await connected(folder);
      const installed = await installedWhen(
        containerId,
        folders => startingWith(folders, ESLINT_PREFIX).length > 0,
      );
      await closeWindow(name);
      const listing = 'extensions to install in the new container: ';
      const listed = containersLog()
        .slice(mark)
        .find(line => line.includes(listing));
      const entries = listed?.split(listing)[1]?.split(', ') ?? [];
      deepStrictEqual(
        [
          entries.includes(ESLINT_ID),
          entries.includes(ESLINT_PINNED),
          startingWith(installed, ESLINT_PREFIX).length,
          startingWith(installed, ESLINT_PREFIX).every(entry =>
            entry.startsWith(`${ESLINT_PREFIX}3.0.10`),
          ),
        ],
        [true, true, 1, true],
      );
    } finally {
      await removeContainers(folder);
      await docker('rmi', '--force', image).catch(() => undefined);
      rmSync(context, {recursive: true, force: true});
    }
  });

  it('F-0505 AC-12 (c5496-not-an-id): a configuration that lists an id that is not one before dracula installs dracula, keeps the notification centre empty, and lists only dracula in the container section of the Extensions view with no indicator, also 60 seconds later', async () => {
    deepStrictEqual(await invalidBeside('c5496-not-an-id', 'not-an-id'), [
      1,
      [],
      [DRACULA_NAME],
      false,
      [],
    ]);
  });

  it('F-0505 AC-12 (c5496-unpublished-beside): a configuration that lists a version that was never published before dracula installs dracula, keeps the notification centre empty, and lists only dracula in the container section of the Extensions view with no indicator, also 60 seconds later', async () => {
    deepStrictEqual(
      await invalidBeside('c5496-unpublished-beside', `${YAML_ID}@0.0.1`),
      [1, [], [DRACULA_NAME], false, []],
    );
  });
});
