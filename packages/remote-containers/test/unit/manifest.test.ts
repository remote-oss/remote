/**
 * @fileoverview The manifest of the package: its identity, activation, proposals, capabilities, string tables and
 * identifiers. Every expected value is written here as a literal.
 */

import {deepStrictEqual, partialDeepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {views} from '../../src/identifiers.generated.ts';
import {
  detailsTreeOf,
  type DetailsRow,
} from '../../src/explorer/details-model.ts';
import {whenHolds} from './when-clause.ts';
import {pseudoLocalize} from '../../../../tools/pseudo-locale.ts';
import {englishEntry} from '../../../../tools/locale-tables.ts';

const PACKAGE = path.join(import.meta.dirname, '..', '..');

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(PACKAGE, file), 'utf8')) as Record<
    string,
    unknown
  >;
}

const MANIFEST = readJson('package.json');

/** The four rebuild commands as the manifest contributes them, after Reopen in Container. */
const REBUILD_COMMANDS = [
  {
    command: 'remote-containers.rebuildContainer',
    title: '%commands.Rebuildcontainer.title%',
    category: 'Dev Containers',
    icon: {
      light: 'resources/light/tools.svg',
      dark: 'resources/dark/tools.svg',
    },
  },
  {
    command: 'remote-containers.rebuildContainerNoCache',
    title: '%commands.Rebuildcontainerwithoutcache.title%',
    category: 'Dev Containers',
  },
  {
    command: 'remote-containers.rebuildAndReopenInContainer',
    title: '%commands.Rebuildandreopenincontainer.title%',
    category: 'Dev Containers',
  },
  {
    command: 'remote-containers.rebuildNoCacheAndReopenInContainer',
    title: '%commands.Rebuildwithoutcacheandreopenincontainer.title%',
    category: 'Dev Containers',
  },
];

/** The names of the menus that hold an entry for `command`. */
function menusOf(
  menus: Record<string, Array<Record<string, unknown>>>,
  command: string,
): string[] {
  return Object.entries(menus)
    .filter(([, entries]) => entries.some(entry => entry.command === command))
    .map(([menu]) => menu);
}

/** Orders menu entries by the number after the `@` of their group. */
function byGroupOrder(
  first: {group?: string},
  second: {group?: string},
): number {
  return (
    Number(first.group?.split('@')[1]) - Number(second.group?.split('@')[1])
  );
}

/** The labels of `rows` and everything below them. */
function flatLabels(rows: readonly DetailsRow[]): string[] {
  return rows.flatMap(entry => [entry.label, ...flatLabels(entry.children)]);
}

/** The `when` clause of the in-container rebuild commands. */
const REBUILD_WHEN =
  '!hideRebuildCommands && remoteName =~ /^dev-container$/ && !remote-containers:standingDown';

/** The `when` clause of Open Folder in Container in the palette: a local window or a dev container window. */
const OPEN_FOLDER_WHEN =
  '!hideConnectCommands && remoteName =~ /^(dev-container)?$/ && !remote-containers:standingDown';

/** The `when` clause of its remote indicator item: only a local window with no folder. */
const OPEN_FOLDER_INDICATOR_WHEN =
  '!hideConnectCommands && workspaceFolderCount == 0 && !remoteName && !virtualWorkspace && !remote-containers:standingDown';

/** The `when` clause of the rebuild commands of a local window, or a WSL, SSH or tunnel window, with a folder. */
const REBUILD_REOPEN_WHEN =
  '!hideRebuildCommands && workspaceFolderCount != 0 && remoteName =~ /^(wsl|ssh-remote|tunnel)?$/ && !virtualWorkspace && !remote-containers:standingDown';

/** The `when` clause of the command's palette entry and menu entry: a local window, or a WSL, SSH or tunnel window, with a folder. */
const REOPEN_WHEN =
  '!hideConnectCommands && workspaceFolderCount != 0 && remoteName =~ /^(wsl|ssh-remote|tunnel)?$/ && !virtualWorkspace && !remote-containers:standingDown';

/** The palette clause of Reopen in Container in a Recovery Container window, which no remote-indicator clause matches (F-0401 BR-2). */
const RECOVERY_REOPEN_WHEN =
  '!hideConnectCommands && workspaceFolderCount != 0 && remoteName == dev-container && isRecoveryContainer && !remote-containers:standingDown';

const STANDING_DOWN = '!remote-containers:standingDown';

/** The welcome texts of the view as 0.4 contributes them: the links to commands the package registers stay, and the other links are gone. */
const WELCOME_TEXTS = {
  'viewsWelcome.targetsContainers.needsDockerStartOrInstall': {
    message:
      'Get started with containers by [installing Docker](command:remote-containers.installDocker) or by visiting the [help view](command:~remote.helpPanel.focus). [Refresh](command:remote-containers.explorerTargetsRefresh) after installation and startup.',
    comment: [
      "{Locked='](command:remote-containers.installDocker)'}",
      "{Locked='](command:~remote.helpPanel.focus)'}",
      "{Locked='](command:remote-containers.explorerTargetsRefresh)'}",
    ],
  },
  'viewsWelcome.targetsContainers.needsSSHCredentials': {
    message:
      '[Refresh](command:remote-containers.explorerTargetsRefresh) to provide SSH credentials.',
    comment: ["{Locked='](command:remote-containers.explorerTargetsRefresh)'}"],
  },
  'viewsWelcome.targetsContainers.noContainersWithFolder': {
    message:
      "Get started with containers by running one of the Dev Containers commands. You can [reopen the current folder in a container](command:remote-containers.reopenInContainer), or open another folder in a container.\n[Open Folder in Container](command:remote-containers.openFolder)\nIf you're new to containers and want to [try a sample](command:remote-containers.trySample), there are several to choose from.",
    comment: [
      "{Locked='](command:remote-containers.reopenInContainer)'}",
      "{Locked='](command:remote-containers.openFolder)'}",
      "{Locked='](command:remote-containers.trySample)'}",
    ],
  },
  'viewsWelcome.targetsContainers.noContainersWithoutFolder': {
    message:
      "Get started with containers by running one of the Dev Containers commands. You can open an existing folder in a container.\n[Open Folder in Container](command:remote-containers.openFolder)\nIf you're new to containers and want to [try a sample](command:remote-containers.trySample), there are several to choose from.",
    comment: [
      "{Locked='](command:remote-containers.openFolder)'}",
      "{Locked='](command:remote-containers.trySample)'}",
    ],
  },
};

/** The `when` of a row action: the view's rows that carry `token`, with `extra` between it and the stand-down clause. */
function rowWhen(token: string, extra = ''): string {
  return `view == targetsContainers && viewItem =~ /(^| )${token}( |$)/${extra} && !remote-containers:standingDown`;
}

/** The `when` of a Reopen Folder entry: its own context key, the connect-commands clause and the stand-down clause. */
function reopenWhen(key: string): string {
  return `${key} && !hideConnectCommands && !remote-containers:standingDown`;
}

/** The row-menu form of it: the window's own dev container row first, and the folder row a Compose dev container has. */
function reopenRowWhen(key: string): string {
  return `view == targetsContainers && viewItem =~ /(^| )own( |$)/ && viewItem =~ /(^| )(dev|folder)( |$)/ && ${reopenWhen(key)}`;
}

/** The entries slice B adds to the row menu, in the manifest's order; every entry carries the clauses of its token and none is staged any more. */
const ROW_ACTION_ENTRIES = [
  ['openFolderInContainerInCurrentWindow', '1_folder@1', 'openFolder', false],
  ['openFolderInContainerInNewWindow', '1_folder@2', 'openFolder', false],
  ['startContainer', '1_container@3', 'start', false],
  ['showDetails', '1_container@4', 'details', false],
  ['inspectDockerResource', '1_container@5', 'inspect', false],
  ['showContainerLog', '1_container@6', 'log', false],
  ['stopContainer', '2_container@2', 'stop', false],
  ['removeContainer', '2_container@3', 'remove', false],
  ['openFolderInContainerInCurrentWindow', 'inline@1', 'openFolder', false],
  ['openFolderInContainerInNewWindow', 'inline@2', 'openFolder', false],
  ['removeContainer', 'inline@3', 'remove', false],
  ['attachToContainerInCurrentWindow', '1_container@1', 'attach', false],
  ['attachToContainerInCurrentWindow', 'inline@1', 'attach', false],
  ['attachToContainerInNewWindow', '1_container@2', 'attach', false],
  ['attachToContainerInNewWindow', 'inline@2', 'attach', false],
  ['removeRecentFolder', '1_folder@3', 'removeFolder', false],
  ['removeRecentFolder', 'inline@3', 'removeFolder', false],
].map(([command, group, token, later]) => ({
  command: `remote-containers.${String(command)}`,
  group: String(group),
  when: rowWhen(String(token), later === true ? ' && false' : ''),
}));

/** The entries the four Reopen Folder commands add to the row menu, in the manifest's order. */
const REOPEN_ROW_ENTRIES = [
  {
    command: 'remote-containers.reopenLocally',
    group: '1_folder@1',
    when: reopenRowWhen('canReopenLocally'),
  },
  {
    command: 'remote-containers.reopenInWSL',
    group: '1_folder@1',
    when: reopenRowWhen('canReopenInWSL'),
  },
  {
    command: 'remote-containers.reopenInSSH',
    group: '1_folder@1',
    when: reopenRowWhen('canReopenInSSH'),
  },
  {
    command: 'remote-containers.reopenInTunnel',
    group: '1_folder@1',
    when: reopenRowWhen('canReopenInTunnel'),
  },
];

/** The Inspect entry of the Details view's Image row and of each of its Volume rows. */
const DETAILS_IMAGE_INSPECT = {
  command: 'remote-containers.inspectDockerResource',
  group: '1_container@5',
  when: 'view == detailsContainers && viewItem =~ /^(image|volume)$/ && !remote-containers:standingDown',
};

/** The inline information action of the hint row under a bind mount in the Details view. */
const DETAILS_MOUNT_PERFORMANCE = {
  command: 'remote-containers.openInformationAboutMountPerformance',
  group: 'inline@1',
  when: 'view == detailsContainers && viewItem == mountPerformanceInfo && !remote-containers:standingDown',
};

const TARGETS_TITLE_WHEN =
  'view == targetsContainers && !remote-containers:needsDockerStartOrInstall && !remote-containers:needsSSHCredentials && !remote-containers:noContainersWithFolder && !remote-containers:noContainersWithoutFolder && !remote-containers:standingDown';

const DETAILS_TITLE_WHEN =
  'view == detailsContainers && !remote-containers:standingDown';

const DETAILS_REBUILD_WHEN =
  '!hideRebuildCommands && view == detailsContainers && remoteName == dev-container && !remote-containers:standingDown';

const CREATE_FILE_WHEN =
  'remoteName =~ /^(dev-container)?$/ && !virtualWorkspace && !remote-containers:standingDown';

const CREATE_FILE_INDICATOR_WHEN =
  'workspaceFolderCount != 0 && !remoteName && !virtualWorkspace && !remote-containers:standingDown';

const ENGLISH = {
  description:
    'Develop inside a container that carries its own toolchain, so each project brings its environment with it.',
  'capabilities.untrustedWorkspaces.description':
    'Opening a folder in a container requires workspace trust.',
  'configuration.title': 'Dev Containers',
  'commands.Reopenincontainer.title': 'Reopen in Container',
  'commands.Reopenlocally.title': 'Reopen Folder Locally',
  'commands.Reopeninwsl.title': 'Reopen Folder in WSL',
  'commands.Reopeninssh.title': 'Reopen Folder in SSH',
  'commands.Reopenintunnel.title': 'Reopen Folder in Tunnel',
  'commands.Openfolder.title': 'Open Folder in Container...',
  'commands.openWorkspace.title': 'Open Workspace in Container...',
  'commands.Createdevcontainerfile.title':
    'Add Dev Container Configuration Files...',
  'commands.Rebuildcontainer.title': 'Rebuild Container',
  'commands.Rebuildcontainerwithoutcache.title':
    'Rebuild Container Without Cache',
  'commands.Showreopenincontainernotificationreset.title':
    "Reset Don't Show Reopen Notification",
  'commands.explorerTargetsRefresh.title': 'Refresh',
  'commands.startContainer.title': 'Start Container',
  'commands.stopContainer.title': 'Stop Container',
  'commands.removeContainer.title': 'Remove Container',
  'commands.openFolderInContainerInCurrentWindow.title':
    'Open in Container in Current Window',
  'commands.openFolderInContainerInNewWindow.title':
    'Open in Container in New Window',
  'commands.showDetails.title': 'Show Details',
  'commands.inspectDockerResource.title': 'Inspect',
  'commands.showContainerLog.title': 'Show Container Log',
  'views.targetsContainers.name': 'Dev Containers',
  'commands.explorerDetailsRefresh.title': 'Refresh',
  'views.detailsContainers.name': 'Details (Containers)',
  ...WELCOME_TEXTS,
  'commands.Rebuildandreopenincontainer.title':
    'Rebuild and Reopen in Container',
  'commands.Rebuildwithoutcacheandreopenincontainer.title':
    'Rebuild Without Cache and Reopen in Container',
  'commands.Settings.title': 'Settings',
  'setting.Dockerpath.description':
    'Docker (or Podman or WSLc) executable name or path.',
  'setting.ServerDownloadBaseUrl.description':
    'Base URL for downloading the VS Code server. The path `/commit:{commit}/server-{platform}/{quality}` will be appended to this URL. Platforms include `linux-x64`, `linux-armhf`, `linux-arm64`, `linux-alpine`, and `alpine-arm64`. Quality is `stable` or `insider`.',
  'setting.ServerDownloadBaseUrl.patternError':
    'Must be a URL (e.g., https://example.com or https://example.com:8080/path).',
  'setting.Defaultextensions.description':
    'Configures the list of extensions to always install while creating a container.',
  'setting.Defaultextensions.itemError':
    "Expected format '${publisher}.${name}'. Example: 'vscode.csharp'.",
  'setting.Remotecontainersdefaultextensions.deprecation':
    "Use 'dev.containers.defaultExtensions' instead.",
  'setting.Remotecontainersdefaultextensions.markdownDeprecation':
    'Use `#dev.containers.defaultExtensions#` instead.',
  'setting.ServerDownloadFolder.description':
    "Local folder for downloading and caching VS Code server archives. The archives will be stored as `{downloadFolder}/{commit}/vscode-server-{platform}[-{quality}].tar.gz`. Platforms include `linux-x64`, `linux-armhf`, `linux-arm64`, `linux-alpine`, and `alpine-arm64`. Quality is `stable` or `insider`. The `-{quality}` suffix is omitted for `stable`. The default is in the system's temp folder.",
  'setting.CacheVolume.description':
    'Controls whether a Docker volume should be used to cache the VS Code server and extensions.',
  'setting.CacheVolume.deprecationMessage':
    "Use 'dev.containers.cacheVolume' instead.",
  'setting.CacheVolume.markdownDeprecationMessage':
    'Use `#dev.containers.cacheVolume#` instead.',
  'setting.WorkspaceMountConsistency.description':
    'The consistency level used for the workspace mount (existing containers must be rebuilt to take effect).',
  'setting.WorkspaceMountConsistency.consistent': 'Perfect consistency.',
  'setting.WorkspaceMountConsistency.cached':
    'The host\u2019s view is authoritative.',
  'setting.WorkspaceMountConsistency.delegated':
    'The container\u2019s view is authoritative.',
  'setting.WorkspaceMountConsistency.deprecationMessage':
    "Use 'dev.containers.workspaceMountConsistency' instead.",
  'setting.WorkspaceMountConsistency.markdownDeprecationMessage':
    'Use `#dev.containers.workspaceMountConsistency#` instead.',
  'setting.GpuAvailability.description':
    'Availability of GPUs when a dev container requires any.',
  'setting.GpuAvailability.all':
    'All GPUs are available. This expects the host to have a GPU.',
  'setting.GpuAvailability.detect':
    'Availability should be detected automatically.',
  'setting.GpuAvailability.none': 'No GPUs are available.',
  'setting.MountGitWorktreeCommonDir.description':
    'Mount the Git worktree common dir for Git operations to work in the container. This requires the worktree to be created with relative paths (`git worktree add --relative-paths`).',
  'setting.DefaultFeatures.description':
    'Configures the list of features to always install while creating a container.',
  'setting.Lockfile.description':
    'Controls whether a devcontainer-lock.json should be written.',
  'resourceLabelFormatters.dev-container.workspaceSuffix': 'Dev Container',
  'resourceLabelFormatters.attached-container.workspaceSuffix': 'Container',
  'resourceLabelFormatters.exec.workspaceSuffix': 'Exec',
  'resourceLabelFormatters.k8s-container.workspaceSuffix': 'Kubernetes',
  'resourceLabelFormatters.apple-container.workspaceSuffix': 'Apple Container',
};

const FEATURE_SETTINGS = {
  'dev.containers.defaultFeatures': {
    type: 'object',
    default: {},
    scope: 'application',
    description: '%setting.DefaultFeatures.description%',
  },
  'dev.containers.lockfile': {
    type: 'boolean',
    default: true,
    scope: 'application',
    description: '%setting.Lockfile.description%',
  },
};

const MOUNT_SETTINGS = {
  'dev.containers.workspaceMountConsistency': {
    type: 'string',
    default: 'cached',
    scope: 'application',
    enum: ['consistent', 'cached', 'delegated'],
    enumDescriptions: [
      '%setting.WorkspaceMountConsistency.consistent%',
      '%setting.WorkspaceMountConsistency.cached%',
      '%setting.WorkspaceMountConsistency.delegated%',
    ],
    description: '%setting.WorkspaceMountConsistency.description%',
  },
  'remote.containers.workspaceMountConsistency': {
    scope: 'application',
    deprecationMessage:
      '%setting.WorkspaceMountConsistency.deprecationMessage%',
    markdownDeprecationMessage:
      '%setting.WorkspaceMountConsistency.markdownDeprecationMessage%',
  },
  'dev.containers.experimentalMountGitWorktreeCommonDir': {
    type: 'boolean',
    default: false,
    scope: 'application',
    tags: ['experimental'],
    markdownDescription: '%setting.MountGitWorktreeCommonDir.description%',
  },
};

/** The twins whose `dev.containers.*` side the extension already read (card #3827), with the replacement the twin names. */
const LEGACY_TWINS = [
  ['dockerPath', 'DockerPath'],
  ['dockerComposePath', 'DockerComposePath'],
  ['repositoryConfigurationPaths', 'RepositoryConfigurationPaths'],
] as const;

/** The palette clause of Open Container Configuration File: F-0812 BR-1's three situations, and no stand-down. */
const OPEN_FILE_WHEN =
  '(workspaceFolderCount != 0 && !remoteName && !virtualWorkspace || workspaceFolderCount != 0 && remoteName =~ /^(wsl|ssh-remote|tunnel)$/ || remoteName =~ /^(dev|attached)-container$/) && !remote-containers:standingDown';

/** The activation events F-0101 AC-14 requires, in the order the manifest lists them. */
const ACTIVATION_EVENTS: readonly string[] = [
  'onStartupFinished',
  'workspaceContains:.devcontainer/devcontainer.json',
  'workspaceContains:.devcontainer.json',
  'onResolveRemoteAuthority:dev-container',
  'onResolveRemoteAuthority:attached-container',
  'onResolveRemoteAuthority:k8s-container',
  'onResolveRemoteAuthority:apple-container',
  'onDebugResolve:extensionHost',
];

describe('the manifest', () => {
  it('F-0101 AC-4: the identity is ours, field by field, and the contributions the card lists are contributed with their values', () => {
    partialDeepStrictEqual(MANIFEST, {
      name: 'remote-containers',
      displayName: 'Dev Containers',
      description: '%description%',
      version: '0.1.0',
      publisher: 'remote-oss',
      private: true,
      license: 'MIT',
      repository: {
        type: 'git',
        url: 'https://github.com/remote-oss/remote.git',
        directory: 'packages/remote-containers',
      },
      bugs: {url: 'https://github.com/remote-oss/remote/issues'},
      engines: {vscode: '^1.125.0'},
      categories: ['Other'],
      main: './dist/extension.js',
      keywords: [
        'remote development',
        'remote',
        'containers',
        'docker',
        'devcontainer',
      ],
      extensionKind: ['ui'],
      capabilities: {
        virtualWorkspaces: true,
        untrustedWorkspaces: {
          supported: 'limited',
          description: '%capabilities.untrustedWorkspaces.description%',
        },
      },
      activationEvents: ACTIVATION_EVENTS,
      enabledApiProposals: [
        'resolvers',
        'tunnels',
        'workspaceTrust',
        'terminalDimensions',
        'contribViewsRemote',
        'contribRemoteHelp',
      ],
      l10n: './l10n',
      contributes: {
        commands: [
          {
            command: 'remote-containers.reopenInContainer',
            title: '%commands.Reopenincontainer.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.openFolder',
            title: '%commands.Openfolder.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.openWorkspace',
            title: '%commands.openWorkspace.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.createDevContainerFile',
            title: '%commands.Createdevcontainerfile.title%',
            category: 'Dev Containers',
          },
          ...REBUILD_COMMANDS,
          {
            command: 'remote-containers.reopenLocally',
            title: '%commands.Reopenlocally.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.reopenInWSL',
            title: '%commands.Reopeninwsl.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.reopenInSSH',
            title: '%commands.Reopeninssh.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.reopenInTunnel',
            title: '%commands.Reopenintunnel.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.showReopenInContainerNotificationReset',
            title: '%commands.Showreopenincontainernotificationreset.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.showRecoveryContainerNotificationReset',
            title: '%commands.showRecoveryContainerNotificationReset.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.explorerTargetsRefresh',
            title: '%commands.explorerTargetsRefresh.title%',
            category: 'Dev Containers',
            icon: {
              light: 'resources/light/refresh.svg',
              dark: 'resources/dark/refresh.svg',
            },
          },
          {
            command: 'remote-containers.startContainer',
            title: '%commands.startContainer.title%',
            category: 'Dev Containers',
            icon: {
              light: 'resources/light/vm-start.svg',
              dark: 'resources/dark/vm-start.svg',
            },
          },
          {
            command: 'remote-containers.stopContainer',
            title: '%commands.stopContainer.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.removeContainer',
            title: '%commands.removeContainer.title%',
            category: 'Dev Containers',
            icon: {
              light: 'resources/light/remove.svg',
              dark: 'resources/dark/remove.svg',
            },
          },
          {
            command: 'remote-containers.openFolderInContainerInCurrentWindow',
            title: '%commands.openFolderInContainerInCurrentWindow.title%',
            category: 'Dev Containers',
            icon: '$(arrow-right)',
          },
          {
            command: 'remote-containers.openFolderInContainerInNewWindow',
            title: '%commands.openFolderInContainerInNewWindow.title%',
            category: 'Dev Containers',
            icon: '$(empty-window)',
          },
          {
            command: 'remote-containers.showDetails',
            title: '%commands.showDetails.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.inspectDockerResource',
            title: '%commands.inspectDockerResource.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.showContainerLog',
            title: '%commands.showContainerLog.title%',
            category: 'Dev Containers',
          },
          {
            command: 'remote-containers.explorerDetailsRefresh',
            title: '%commands.explorerDetailsRefresh.title%',
            category: 'Dev Containers',
            icon: {
              light: 'resources/light/refresh.svg',
              dark: 'resources/dark/refresh.svg',
            },
          },
          {
            command: 'remote-containers.settings',
            title: '%commands.Settings.title%',
            category: 'Dev Containers',
          },
        ],
        menus: {
          commandPalette: [
            {
              command: 'remote-containers.reopenInContainer',
              when: REOPEN_WHEN,
            },
            {
              command: 'remote-containers.openFolder',
              when: OPEN_FOLDER_WHEN,
            },
            {
              command: 'remote-containers.openWorkspace',
              when: OPEN_FOLDER_WHEN,
            },
            {
              command: 'remote-containers.createDevContainerFile',
              when: CREATE_FILE_WHEN,
            },
            {
              command: 'remote-containers.rebuildContainer',
              when: REBUILD_WHEN,
            },
            {
              command: 'remote-containers.rebuildContainerNoCache',
              when: REBUILD_WHEN,
            },
            {
              command: 'remote-containers.rebuildAndReopenInContainer',
              when: REBUILD_REOPEN_WHEN,
            },
            {
              command: 'remote-containers.rebuildNoCacheAndReopenInContainer',
              when: REBUILD_REOPEN_WHEN,
            },
            {
              command: 'remote-containers.reopenLocally',
              when: reopenWhen('canReopenLocally'),
            },
            {
              command: 'remote-containers.reopenInWSL',
              when: reopenWhen('canReopenInWSL'),
            },
            {
              command: 'remote-containers.reopenInSSH',
              when: reopenWhen('canReopenInSSH'),
            },
            {
              command: 'remote-containers.reopenInTunnel',
              when: reopenWhen('canReopenInTunnel'),
            },
            {
              command: 'remote-containers.explorerTargetsRefresh',
              when: 'false',
            },
            {
              command: 'remote-containers.explorerDetailsRefresh',
              when: 'false',
            },
            {command: 'remote-containers.startContainer', when: 'false'},
            {command: 'remote-containers.stopContainer', when: 'false'},
            {command: 'remote-containers.removeContainer', when: 'false'},
            {
              command: 'remote-containers.openFolderInContainerInCurrentWindow',
              when: 'false',
            },
            {
              command: 'remote-containers.openFolderInContainerInNewWindow',
              when: 'false',
            },
            {command: 'remote-containers.showDetails', when: 'false'},
            {command: 'remote-containers.inspectDockerResource', when: 'false'},
            {command: 'remote-containers.showContainerLog', when: 'false'},
            {
              command: 'remote-containers.settings',
              when: '!remote-containers:standingDown',
            },
          ],
          'view/title': [
            {
              command: 'remote-containers.explorerTargetsRefresh',
              group: 'navigation@3',
              when: TARGETS_TITLE_WHEN,
            },
            {
              command: 'remote-containers.rebuildContainer',
              group: 'navigation@3',
              when: DETAILS_REBUILD_WHEN,
            },
            {
              command: 'remote-containers.explorerDetailsRefresh',
              group: 'navigation@4',
              when: DETAILS_TITLE_WHEN,
            },
          ],
          'view/item/context': [
            {
              command: 'workbench.action.closeFolder',
              group: '1_folder@1',
              when: 'view == targetsContainers && viewItem =~ /(^| )activeFolder( |$)/ && !remote-containers:standingDown',
            },
            {
              command: 'remote-containers.rebuildContainer',
              group: '2_container@1',
              when: 'view == targetsContainers && viewItem =~ /(^| )own( |$)/ && viewItem =~ /(^| )dev( |$)/ && !hideRebuildCommands && !remote-containers:standingDown',
            },
            ...REOPEN_ROW_ENTRIES,
            ...ROW_ACTION_ENTRIES,
            DETAILS_IMAGE_INSPECT,
            DETAILS_MOUNT_PERFORMANCE,
          ],
          'statusBar/remoteIndicator': [
            {
              command: 'remote-containers.reopenInContainerFromRemoteIndicator',
              group: 'remote_30_dev-container_2_actions@8',
              when: REOPEN_WHEN,
            },
            {
              command: 'remote-containers.openFolder',
              group: 'remote_30_dev-container_2_actions@8',
              when: OPEN_FOLDER_INDICATOR_WHEN,
            },
            {
              command: 'remote-containers.reopenLocally',
              group: 'remote_30_dev-container_2_actions@7',
              when: reopenWhen('canReopenLocally'),
            },
            {
              command: 'remote-containers.reopenInWSL',
              group: 'remote_30_dev-container_2_actions@7',
              when: reopenWhen('canReopenInWSL'),
            },
            {
              command: 'remote-containers.reopenInSSH',
              group: 'remote_30_dev-container_2_actions@7',
              when: reopenWhen('canReopenInSSH'),
            },
            {
              command: 'remote-containers.reopenInTunnel',
              group: 'remote_30_dev-container_2_actions@7',
              when: reopenWhen('canReopenInTunnel'),
            },
            {
              command: 'remote-containers.createDevContainerFile',
              group: 'remote_30_dev-container_2_actions@4',
              when: CREATE_FILE_INDICATOR_WHEN,
            },
            {
              command: 'remote-containers.rebuildContainer',
              group: 'remote_30_dev-container_2_actions@5',
              when: REBUILD_WHEN,
            },
          ],
        },
        views: {
          remote: [
            {
              id: 'targetsContainers',
              name: '%views.targetsContainers.name%',
              group: 'targets@2',
              when: '!hideConnectCommands',
              remoteName: [
                'dev-container',
                'attached-container',
                'exec',
                'k8s-container',
                'apple-container',
              ],
            },
            {
              id: 'detailsContainers',
              name: '%views.detailsContainers.name%',
              group: 'details@1',
              when: '!hideConnectCommands && remote-containers:showDetails',
              remoteName: ['dev-container', 'attached-container'],
            },
          ],
        },
        viewsWelcome: [
          {
            view: 'targetsContainers',
            contents:
              '%viewsWelcome.targetsContainers.needsDockerStartOrInstall%',
            when: 'remote-containers:needsDockerStartOrInstall && !remote-containers:standingDown',
          },
          {
            view: 'targetsContainers',
            contents: '%viewsWelcome.targetsContainers.needsSSHCredentials%',
            when: 'remote-containers:needsSSHCredentials && !remote-containers:standingDown',
          },
          {
            view: 'targetsContainers',
            contents: '%viewsWelcome.targetsContainers.noContainersWithFolder%',
            when: 'remote-containers:noContainersWithFolder && !remote-containers:standingDown',
          },
          {
            view: 'targetsContainers',
            contents:
              '%viewsWelcome.targetsContainers.noContainersWithoutFolder%',
            when: 'remote-containers:noContainersWithoutFolder && !remote-containers:standingDown',
          },
        ],
        configuration: {
          title: '%configuration.title%',
          properties: {
            'dev.containers.dockerPath': {
              type: 'string',
              default: 'docker',
              scope: 'application',
              description: '%setting.Dockerpath.description%',
            },
            'dev.containers.dockerComposePath': {
              type: 'string',
              default: 'docker-compose',
              scope: 'application',
              description: '%setting.Dockercomposepath.description%',
            },
            'remote.serverDownloadBaseUrl': {
              type: 'string',
              scope: 'application',
              pattern: '^(?:[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/?#]+[^\\s]*)?$',
              patternErrorMessage:
                '%setting.ServerDownloadBaseUrl.patternError%',
              description: '%setting.ServerDownloadBaseUrl.description%',
            },
            'remote.serverDownloadFolder': {
              type: 'string',
              scope: 'application',
              description: '%setting.ServerDownloadFolder.description%',
            },
            'remote.serverDownloadRedirectHosts': {
              type: 'array',
              scope: 'application',
              default: [],
              items: {
                type: 'string',
                pattern:
                  '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$',
              },
              markdownDescription:
                '%setting.ServerDownloadRedirectHosts.description%',
            },
            'dev.containers.cacheVolume': {
              type: 'boolean',
              default: true,
              scope: 'application',
              description: '%setting.CacheVolume.description%',
            },
            'remote.containers.cacheVolume': {
              scope: 'application',
              deprecationMessage: '%setting.CacheVolume.deprecationMessage%',
              markdownDeprecationMessage:
                '%setting.CacheVolume.markdownDeprecationMessage%',
            },
            'dev.containers.defaultExtensions': {
              type: 'array',
              default: [],
              scope: 'application',
              items: {
                type: 'string',
                pattern:
                  '([a-z0-9A-Z][a-z0-9-A-Z]*)\\.([a-z0-9A-Z][a-z0-9-A-Z]*)',
                errorMessage: '%setting.Defaultextensions.itemError%',
              },
              description: '%setting.Defaultextensions.description%',
            },
            'remote.containers.defaultExtensions': {
              scope: 'application',
              deprecationMessage:
                '%setting.Remotecontainersdefaultextensions.deprecation%',
              markdownDeprecationMessage:
                '%setting.Remotecontainersdefaultextensions.markdownDeprecation%',
            },
            ...MOUNT_SETTINGS,
            ...FEATURE_SETTINGS,
          },
        },
      },
      dependencies: {
        '@devcontainers/cli': '0.89.0',
        'jsonc-parser': '3.3.1',
        'lib-authority': 'workspace:*',
        'lib-forwarding': 'workspace:*',
        'lib-helper': 'workspace:*',
        'lib-host': 'workspace:*',
        'lib-identifiers': 'workspace:*',
        'lib-log': 'workspace:*',
        'lib-product': 'workspace:*',
        'lib-server': 'workspace:*',
        'lib-standdown': 'workspace:*',
      },
    });
  });

  it('F-0101.BR-3: the extension runs on the UI side', () => {
    deepStrictEqual(MANIFEST.extensionKind, ['ui']);
  });

  it('F-0501 3.3, BR-5 (card #4397): the five label formatters of the vscode-remote scheme, one per authority family, with the one shape and their suffixes from the string table', () => {
    const contributes = MANIFEST.contributes as {
      resourceLabelFormatters: unknown;
    };
    deepStrictEqual(
      contributes.resourceLabelFormatters,
      [
        'dev-container',
        'attached-container',
        'exec',
        'k8s-container',
        'apple-container',
      ].map(family => ({
        scheme: 'vscode-remote',
        authority: `${family}+*`,
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          workspaceSuffix: `%resourceLabelFormatters.${family}.workspaceSuffix%`,
        },
      })),
    );
  });

  it('F-0101.AC-14 (the proposals), BR-9, F-0707 BR-8: the six proposals of our route are declared, as a set, and contribEditSessions, which the reference’s seven include, is not', () => {
    deepStrictEqual([...(MANIFEST.enabledApiProposals as string[])].sort(), [
      'contribRemoteHelp',
      'contribViewsRemote',
      'resolvers',
      'terminalDimensions',
      'tunnels',
      'workspaceTrust',
    ]);
  });

  it('card #3738: the redirect hosts are contributed under Dev Containers’ key only, not under Remote - SSH’s', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, Record<string, unknown>>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        'remote.serverDownloadRedirectHosts' in properties,
        'remote.SSH.serverDownloadRedirectHosts' in properties,
        properties['remote.serverDownloadRedirectHosts']?.scope,
        (
          JSON.parse(
            readFileSync(path.join(PACKAGE, 'package.nls.json'), 'utf8'),
          ) as Record<string, string>
        )['setting.ServerDownloadRedirectHosts.description'],
      ],
      [
        true,
        false,
        'application',
        "Host names that a VS Code Server download may also be redirected to, besides the hosts the editor's product allows. Each entry is an exact host name in lower case, such as `downloads.example.com`, with no scheme, port, path or wildcard. A download from `#remote.serverDownloadBaseUrl#` may already be redirected to any host.",
      ],
    );
  });

  it('F-0419 3.2 and 6.1: both cache-volume settings are contributed, with their English texts', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, Record<string, unknown>>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        properties['dev.containers.cacheVolume'],
        properties['remote.containers.cacheVolume'],
        ENGLISH['setting.CacheVolume.description'],
        ENGLISH['setting.CacheVolume.deprecationMessage'],
        ENGLISH['setting.CacheVolume.markdownDeprecationMessage'],
      ],
      [
        {
          type: 'boolean',
          default: true,
          scope: 'application',
          description: '%setting.CacheVolume.description%',
        },
        {
          scope: 'application',
          deprecationMessage: '%setting.CacheVolume.deprecationMessage%',
          markdownDeprecationMessage:
            '%setting.CacheVolume.markdownDeprecationMessage%',
        },
        'Controls whether a Docker volume should be used to cache the VS Code server and extensions.',
        "Use 'dev.containers.cacheVolume' instead.",
        'Use `#dev.containers.cacheVolume#` instead.',
      ],
    );
  });
  it('F-0104 AC-18 (card #4817): the log level is contributed as an application string of info, debug and trace, debug by default, with the spec’s English text', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, unknown>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        properties['dev.containers.logLevel'],
        readJson('package.nls.json')['setting.LogLevel.description'],
      ],
      [
        {
          type: 'string',
          default: 'debug',
          enum: ['info', 'debug', 'trace'],
          scope: 'application',
          description: '%setting.LogLevel.description%',
        },
        'The log level for the extension.',
      ],
    );
  });

  it('F-0411 3.2, F-0102 3.2: the two mount settings and the deprecated consistency key are contributed with their shapes, and nothing else', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, unknown>};
      }
    ).configuration.properties;
    deepStrictEqual(
      Object.keys(MOUNT_SETTINGS).map(key => properties[key]),
      Object.values(MOUNT_SETTINGS),
    );
  });

  it('F-0102 3.2, BR-1: each legacy twin of the docker program, the Compose program and the repository roots has the one shape the spec gives, naming its replacement, and its English texts', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, unknown>};
      }
    ).configuration.properties;
    const english = readJson('package.nls.json');
    deepStrictEqual(
      LEGACY_TWINS.map(([name, message]) => [
        properties[`remote.containers.${name}`],
        english[`setting.${message}.deprecationMessage`],
        english[`setting.${message}.markdownDeprecationMessage`],
      ]),
      LEGACY_TWINS.map(([name, message]) => [
        {
          scope: 'application',
          deprecationMessage: `%setting.${message}.deprecationMessage%`,
          markdownDeprecationMessage: `%setting.${message}.markdownDeprecationMessage%`,
        },
        `Use 'dev.containers.${name}' instead.`,
        `Use \`#dev.containers.${name}#\` instead.`,
      ]),
    );
  });

  it('F-0102 3.2: the repository roots setting describes itself in markdown with the reference text, and the experimental worktree setting is tagged', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, Record<string, unknown>>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        properties['dev.containers.repositoryConfigurationPaths'],
        readJson('package.nls.json')[
          'setting.RepositoryConfigurationPaths.description'
        ],
      ],
      [
        {
          type: 'array',
          default: [],
          scope: 'application',
          items: {type: 'string'},
          markdownDescription:
            '%setting.RepositoryConfigurationPaths.description%',
        },
        'List of additional paths to search for [repository configurations](https://code.visualstudio.com/docs/devcontainers/create-dev-container#_alternative-repository-configuration-folders).',
      ],
    );
  });

  it('F-0206 3.2: the GPU availability setting is contributed with machine scope, the three values and the default detect, and its English texts are the spec’s', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, unknown>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        properties['dev.containers.gpuAvailability'],
        (
          [
            'setting.GpuAvailability.description',
            'setting.GpuAvailability.all',
            'setting.GpuAvailability.detect',
            'setting.GpuAvailability.none',
          ] as const
        ).map(key => ENGLISH[key]),
      ],
      [
        {
          type: 'string',
          default: 'detect',
          scope: 'machine',
          enum: ['all', 'detect', 'none'],
          enumDescriptions: [
            '%setting.GpuAvailability.all%',
            '%setting.GpuAvailability.detect%',
            '%setting.GpuAvailability.none%',
          ],
          description: '%setting.GpuAvailability.description%',
        },
        [
          'Availability of GPUs when a dev container requires any.',
          'All GPUs are available. This expects the host to have a GPU.',
          'Availability should be detected automatically.',
          'No GPUs are available.',
        ],
      ],
    );
  });

  it('F-0414 3.2: the two Feature settings are contributed with their shapes, and their English texts are the reference’s', () => {
    const properties = (
      MANIFEST.contributes as {
        configuration: {properties: Record<string, unknown>};
      }
    ).configuration.properties;
    deepStrictEqual(
      [
        Object.keys(FEATURE_SETTINGS).map(key => properties[key]),
        ENGLISH['setting.DefaultFeatures.description'],
        ENGLISH['setting.Lockfile.description'],
      ],
      [
        Object.values(FEATURE_SETTINGS),
        'Configures the list of features to always install while creating a container.',
        'Controls whether a devcontainer-lock.json should be written.',
      ],
    );
  });

  it('F-0101.AC-14: the manifest declares the eight activation events (athena, decisions 17344ac), extensionKind ui, the virtual workspaces and limited untrusted workspaces capabilities and the six enabled API proposals, and not contribEditSessions', () => {
    deepStrictEqual(
      [
        [...(MANIFEST.activationEvents as string[])].sort(),
        MANIFEST.extensionKind,
        (MANIFEST.capabilities as {virtualWorkspaces: boolean})
          .virtualWorkspaces,
        (
          MANIFEST.capabilities as {
            untrustedWorkspaces: {supported: string};
          }
        ).untrustedWorkspaces.supported,
        [...(MANIFEST.enabledApiProposals as string[])].sort(),
      ],
      [
        [...ACTIVATION_EVENTS].sort(),
        ['ui'],
        true,
        'limited',
        [
          'contribRemoteHelp',
          'contribViewsRemote',
          'resolvers',
          'terminalDimensions',
          'tunnels',
          'workspaceTrust',
        ],
      ],
    );
  });

  it('containers-01, containers-30, #3361, containers-218: the manifest has no browser entry, its icon is icon.png, and it contributes the commands, their menus, the view with its welcome texts, the settings, the two edit-session entries, the schema bindings, the label formatters and the remote help', () => {
    deepStrictEqual(
      [
        'browser' in MANIFEST,
        MANIFEST.icon,
        Object.keys(MANIFEST.contributes as object),
      ],
      [
        false,
        'icon.png',
        [
          'commands',
          'menus',
          'views',
          'viewsWelcome',
          'configuration',
          'continueEditSession',
          'remoteHelp',
          'jsonValidation',
          'resourceLabelFormatters',
        ],
      ],
    );
  });

  it('F-0401 3.1, F-1406: the reopen command has its id, category and title, and no command has a keybinding', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<{command: string}>;
      keybindings?: unknown;
    };
    deepStrictEqual(
      [
        contributes.commands.find(
          entry => entry.command === 'remote-containers.reopenInContainer',
        ),
        readJson('package.nls.json')['commands.Reopenincontainer.title'],
        contributes.keybindings,
      ],
      [
        {
          command: 'remote-containers.reopenInContainer',
          title: '%commands.Reopenincontainer.title%',
          category: 'Dev Containers',
        },
        'Reopen in Container',
        undefined,
      ],
    );
  });

  it('F-0207 AC-30: the remote indicator’s reopen row runs a twin of the command with its title and category, which is in no palette and has no keybinding, and the palette keeps the command itself', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<{command: string; title?: string; category?: string}>;
      menus: Record<string, Array<{command: string; when?: string}>>;
    };
    /** The title and category of the contributed command `command`. */
    function labelOf(command: string) {
      const found = contributes.commands.find(
        entry => entry.command === command,
      );
      return [found?.title, found?.category];
    }
    /** The `when` clauses the menu `menu` gives `command`. */
    function clausesOf(menu: string, command: string) {
      return (contributes.menus[menu] ?? [])
        .filter(entry => entry.command === command)
        .map(entry => entry.when);
    }
    const twin = 'remote-containers.reopenInContainerFromRemoteIndicator';
    const reopen = 'remote-containers.reopenInContainer';
    deepStrictEqual(
      [
        labelOf(twin),
        clausesOf('commandPalette', twin),
        clausesOf('statusBar/remoteIndicator', twin),
        clausesOf('statusBar/remoteIndicator', reopen),
        clausesOf('commandPalette', reopen).length,
      ],
      [labelOf(reopen), ['false'], [REOPEN_WHEN], [], 2],
    );
  });

  it('F-0705 AC-9: Explore in Dev Container is in no palette and sits on the dev volume and unique dev volume rows of the Dev Volumes view', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.inspectInBasicDevContainer';
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')[
          'commands.inspectInBasicDevContainer.title'
        ],
        contributes.menus.commandPalette?.find(
          entry => entry.command === command,
        ),
        contributes.menus['view/item/context']?.filter(
          entry => entry.command === command,
        ),
      ],
      [
        {
          command,
          title: '%commands.inspectInBasicDevContainer.title%',
          category: 'Dev Containers',
        },
        'Explore in Dev Container',
        {command, when: 'false'},
        [
          {
            command,
            group: '1_volume@2',
            when: 'view == devVolumes && viewItem =~ /(^| )(devVolume|uniqueDevVolume)( |$)/ && !remote-containers:standingDown',
          },
        ],
      ],
    );
  });

  it('F-0904 AC-4 (c6097-manifest): Clone Repository in Volume has its title and category, no palette entry, and one menu entry, first of the volumes group, whose clause matches a devVolume row and a unique volume’s not', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.cloneInVolume';
    const [entry] =
      contributes.menus['view/item/context']?.filter(
        each => each.command === command,
      ) ?? [];
    const clause = /viewItem =~ \/(.*?)\//.exec(String(entry?.when))?.[1];
    deepStrictEqual(
      [
        contributes.commands.find(each => each.command === command),
        readJson('package.nls.json')['commands.cloneInVolume.title'],
        contributes.menus.commandPalette?.find(
          each => each.command === command,
        ),
        entry,
        ['devVolume', 'uniqueDevVolume'].map(item =>
          new RegExp(clause ?? '').test(item),
        ),
      ],
      [
        {
          command,
          title: '%commands.cloneInVolume.title%',
          category: 'Dev Containers',
        },
        'Clone Repository in Volume',
        {command, when: 'false'},
        {
          command,
          group: '1_volumes@1',
          when: 'view == devVolumes && viewItem =~ /(^| )devVolume( |$)/ && !remote-containers:standingDown',
        },
        [true, false],
      ],
    );
  });

  it('F-0204 AC-1, AC-2: Install Docker in WSL has its title and category, the palette clause of a local Windows window, and no other menu entry', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.installDockerInWSL';
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')['commands.installDockerInWSL.title'],
        Object.entries(contributes.menus).flatMap(([menu, entries]) =>
          entries
            .filter(entry => entry.command === command)
            .map(entry => [menu, entry.when]),
        ),
      ],
      [
        {
          command,
          title: '%commands.installDockerInWSL.title%',
          category: 'Dev Containers',
        },
        'Install Docker in WSL',
        [
          [
            'commandPalette',
            '!hideConnectCommands && isWindows && !remoteName && !virtualWorkspace && !remote-containers:standingDown',
          ],
        ],
      ],
    );
  });

  it('F-0601 BR-1, F-0906 AC-5: Attach to Running Container has its title and category, the allow-list of remote names in the palette, the remote indicator’s own condition (the connect commands shown, not standing down) there, in the actions group at place 2', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.attachToRunningContainer';
    const when =
      '!hideConnectCommands && remoteName =~ /^(dev-container|attached-container|exec|k8s-container|apple-container|wsl|ssh-remote|tunnel)?$/ && !remote-containers:standingDown';
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')['commands.attachToRunningContainer.title'],
        contributes.menus.commandPalette?.find(
          entry => entry.command === command,
        ),
        contributes.menus['statusBar/remoteIndicator']?.find(
          entry => entry.command === command,
        ),
      ],
      [
        {
          command,
          title: '%commands.attachToRunningContainer.title%',
          category: 'Dev Containers',
        },
        'Attach to Running Container...',
        {command, when},
        {
          command,
          group: 'remote_30_dev-container_2_actions@2',
          when: '!hideConnectCommands && !remote-containers:standingDown',
        },
      ],
    );
  });

  it('F-0604 AC-14, AC-15 (c190-manifest): Attach to Running Kubernetes Container has attach’s condition in the palette, and its explorer command is never in the palette and sits on the pod rows of the Kubernetes explorer', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.attachToK8sContainer';
    const viewlet = 'remote-containers.attachToK8sContainerFromViewlet';
    const attachWhen = contributes.menus.commandPalette?.find(
      entry => entry.command === 'remote-containers.attachToRunningContainer',
    )?.when;
    deepStrictEqual(
      [
        contributes.commands.filter(entry =>
          [command, viewlet].includes(String(entry.command)),
        ),
        [
          readJson('package.nls.json')['commands.attachToK8sContainer.title'],
          readJson('package.nls.json')[
            'commands.attachToK8sContainerFromViewlet.title'
          ],
        ],
        contributes.menus.commandPalette?.filter(entry =>
          [command, viewlet].includes(String(entry.command)),
        ),
        contributes.menus['view/item/context']?.filter(
          entry => entry.command === viewlet,
        ),
        String(attachWhen).includes('!hideConnectCommands'),
      ],
      [
        [
          {
            command,
            title: '%commands.attachToK8sContainer.title%',
            category: 'Dev Containers',
          },
          {
            command: viewlet,
            title: '%commands.attachToK8sContainerFromViewlet.title%',
            category: 'Dev Containers',
          },
        ],
        [
          'Attach to Running Kubernetes Container...',
          'Attach Visual Studio Code',
        ],
        [
          {command, when: attachWhen},
          {command: viewlet, when: 'false'},
        ],
        [
          {
            command: viewlet,
            group: '2@4',
            when: '!hideConnectCommands && view == extension.vsKubernetesExplorer && viewItem =~ /vsKubernetes\\.resource\\.pod/i && !remote-containers:standingDown',
          },
        ],
        true,
      ],
    );
  });

  it('F-0707 BR-1, BR-2, AC-3: the two edit-session commands have the same title, the category and the icon, a palette entry that hides each, and no keybinding', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: {commandPalette: Array<Record<string, unknown>>};
      keybindings?: unknown;
    };
    const commandIds = [
      'remote-containers.openRepositoryFromRemoteHubWithEditSession',
      'remote-containers.openRepositoryFromGitWithEditSession',
    ];
    const keys = [
      'commands.openRepositoryFromRemoteHubWithEditSession.title',
      'commands.openRepositoryFromGitWithEditSession.title',
    ];
    deepStrictEqual(
      [
        commandIds.map(name =>
          contributes.commands.find(each => each.command === name),
        ),
        keys.map(key => readJson('package.nls.json')[key]),
        commandIds.map(name =>
          contributes.menus.commandPalette.find(each => each.command === name),
        ),
        contributes.keybindings,
      ],
      [
        keys.map((key, position) => ({
          command: commandIds[position],
          title: `%${key}%`,
          category: 'Dev Containers',
          icon: '$(repo-clone)',
        })),
        [
          'Clone Repository in a Container Volume',
          'Clone Repository in a Container Volume',
        ],
        commandIds.map(name => ({command: name, when: 'false'})),
        undefined,
      ],
    );
  });

  it('F-0707 BR-3, BR-4, AC-1, AC-8: the two continueEditSession entries are declared with their groups, name and conditions, and contribEditSessions is not among the declared proposals', () => {
    const contributes = MANIFEST.contributes as {
      continueEditSession: Array<Record<string, unknown>>;
    };
    function entry(name: string, when: string): Record<string, unknown> {
      return {
        command: `remote-containers.${name}`,
        group: '0_local@2',
        remoteGroup: 'remote_30_dev-container_2_actions@8',
        qualifiedName: '%continueEditSession.qualifiedName%',
        when,
      };
    }
    deepStrictEqual(
      [
        contributes.continueEditSession,
        readJson('package.nls.json')['continueEditSession.qualifiedName'],
        (MANIFEST.enabledApiProposals as string[]).includes(
          'contribEditSessions',
        ),
      ],
      [
        [
          entry(
            'openRepositoryFromRemoteHubWithEditSession',
            '!isWeb && remoteHub:hasVirtualFolders && !remote-containers:standingDown',
          ),
          entry(
            'openRepositoryFromGitWithEditSession',
            'git.state == initialized && gitOpenRepositoryCount != 0 && remoteName =~ /(codespaces*.*|tunnel)/ && false && !remote-containers:standingDown',
          ),
        ],
        'Continue Working in Container Volume',
        false,
      ],
    );
  });

  it('F-0410 AC-18 (card #4403): the recovery notice’s reset command is contributed under Dev Containers, with no entry in the palette that hides it and its title in the translation', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<{command: string; title: string}>;
      menus: {commandPalette: Array<{command: string}>};
    };
    const command = 'remote-containers.showRecoveryContainerNotificationReset';
    const entry = contributes.commands.find(each => each.command === command);
    deepStrictEqual(
      [
        entry?.title,
        contributes.menus.commandPalette.some(each => each.command === command),
        readJson('package.nls.json')[
          'commands.showRecoveryContainerNotificationReset.title'
        ],
      ],
      [
        '%commands.showRecoveryContainerNotificationReset.title%',
        false,
        "Reset Don't Show Recovery Container Notification",
      ],
    );
  });

  it('F-0402 3.1: the reset command is contributed under Dev Containers, with no entry in the palette that hides it', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<{command: string}>;
      menus: {commandPalette: Array<{command: string}>};
    };
    deepStrictEqual(
      [
        contributes.commands.find(
          entry =>
            entry.command ===
            'remote-containers.showReopenInContainerNotificationReset',
        ),
        contributes.menus.commandPalette.some(
          entry =>
            entry.command ===
            'remote-containers.showReopenInContainerNotificationReset',
        ),
      ],
      [
        {
          command: 'remote-containers.showReopenInContainerNotificationReset',
          title: '%commands.Showreopenincontainernotificationreset.title%',
          category: 'Dev Containers',
        },
        false,
      ],
    );
  });

  it('F-1202 AC-14: Test Connection is offered in dev-container and attached-container windows only, and not while standing down', () => {
    const contributes = MANIFEST.contributes as {
      menus: {commandPalette: Array<{command: string; when: string}>};
    };
    const when = contributes.menus.commandPalette.find(
      entry => entry.command === 'remote-containers.testConnection',
    )?.when;
    const pattern = /remoteName =~ \/(.*)\/ /.exec(`${when ?? ''} `)?.[1] ?? '';
    deepStrictEqual(
      [
        when?.endsWith(' && !remote-containers:standingDown'),
        ...[
          'dev-container',
          'attached-container',
          'k8s-container',
          'apple-container',
          'exec',
          '',
        ].map(name => new RegExp(pattern).test(name)),
      ],
      [true, true, true, false, false, false, false],
    );
  });

  it('F-0405 3.1: the four rebuild commands have the titles of the reference, in the category Dev Containers', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<{command: string; title: string; category: string}>;
    };
    deepStrictEqual(
      [
        contributes.commands.filter(entry =>
          entry.command.startsWith('remote-containers.rebuild'),
        ),
        [
          'commands.Rebuildcontainer.title',
          'commands.Rebuildcontainerwithoutcache.title',
          'commands.Rebuildandreopenincontainer.title',
          'commands.Rebuildwithoutcacheandreopenincontainer.title',
        ].map(key => readJson('package.nls.json')[key]),
      ],
      [
        [...REBUILD_COMMANDS],
        [
          'Rebuild Container',
          'Rebuild Container Without Cache',
          'Rebuild and Reopen in Container',
          'Rebuild Without Cache and Reopen in Container',
        ],
      ],
    );
  });

  /** The menu entries of the manifest that name one of `commands`. */
  function menusOf(commands: readonly string[]): Record<string, unknown[]> {
    const menus = (
      MANIFEST.contributes as {
        menus: Record<string, Array<{command: string}>>;
      }
    ).menus;
    return Object.fromEntries(
      Object.entries(menus)
        .filter(([name]) => name !== 'extension/context')
        .map(([name, entries]) => [
          name,
          entries.filter(entry => commands.includes(entry.command)),
        ]),
    );
  }

  it('F-0809 AC-1, AC-2, AC-3, AC-34 (c207-manifest): Add to devcontainer.json is in the Extensions view menu of rows that are not built in, in a group of its own between Copy and Settings, and is hidden from the palette', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.addExtensionToConfig';
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')['commands.addExtensionToConfig.title'],
        contributes.menus.commandPalette?.find(
          entry => entry.command === command,
        ),
        contributes.menus['extension/context'],
      ],
      [
        {command, title: '%commands.addExtensionToConfig.title%'},
        'Add to devcontainer.json',
        {command, when: 'false'},
        [
          {
            command,
            group: '1_devcontainer@1',
            when: '!isBuiltinExtension && !remote-containers:standingDown',
          },
        ],
      ],
    );
  });

  it('F-0602 3.1, 3.3, AC-11, AC-22 (c3829-manifest): the three configuration file commands have their titles under Dev Containers, the by-name command is in the palette of an attached window alone, Open Container Configuration File is in the palette of the three situations of F-0812 and first in the remote indicator of every window, the picker is in the palette of every window kind, and the two folders of files are bound to the schema', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
      jsonValidation: unknown;
    };
    const commandIds = [
      'remote-containers.openAttachConfigByNameFile',
      'remote-containers.openAttachDevContainerFile',
      'remote-containers.openDevContainerFile',
    ];
    function titleKey(command: string): string {
      return `commands.${command.replace('remote-containers.', '')}.title`;
    }
    const titles = readJson('package.nls.json');
    deepStrictEqual(
      [
        commandIds.map(command =>
          contributes.commands.find(entry => entry.command === command),
        ),
        commandIds.map(command => titles[titleKey(command)]),
        contributes.menus.commandPalette?.filter(entry =>
          commandIds.includes(String(entry.command)),
        ),
        contributes.menus['statusBar/remoteIndicator']?.filter(entry =>
          commandIds.includes(String(entry.command)),
        ),
        contributes.jsonValidation,
      ],
      [
        commandIds.map(command => ({
          command,
          title: `%${titleKey(command)}%`,
          category: 'Dev Containers',
          ...(command === 'remote-containers.openDevContainerFile'
            ? {icon: '$(gear)'}
            : {}),
        })),
        [
          'Open Named Container Configuration File',
          'Open Attached Container Configuration File...',
          'Open Container Configuration File',
        ],
        [
          {
            command: commandIds[0],
            when: 'remoteName == attached-container && !remote-containers:standingDown',
          },
          {
            command: commandIds[1],
            when: 'remoteName =~ /^(dev-container|attached-container|exec|k8s-container|apple-container|wsl|ssh-remote|tunnel)?$/ && !remote-containers:standingDown',
          },
          {command: commandIds[2], when: OPEN_FILE_WHEN},
        ],
        [
          {
            command: commandIds[2],
            group: 'remote_30_dev-container_2_actions@0',
            when: '!remote-containers:standingDown',
          },
        ],
        ['imageConfigs', 'nameConfigs'].map(folder => ({
          fileMatch: `%APP_SETTINGS_HOME%/globalStorage/remote-oss.remote-containers/${folder}/*.json`,
          url: './resources/attach-config.schema.json',
        })),
      ],
    );
  });

  it('F-0812 AC-19, AC-20 (c4295-manifest-when): the palette (BR-1) offers Open Container Configuration File in a local window with a folder, in a WSL, SSH or tunnel window with a folder and in every dev-container and attached-container window, and in no Kubernetes, Apple container, exec, empty local, virtual-folder or stood-down window; the remote indicator lists it first everywhere but when stood down, and a Kubernetes window has no Details (Containers) view', () => {
    const contributes = MANIFEST.contributes as {
      menus: Record<string, Array<{command: string; when?: string}>>;
      views: {remote: Array<{id: string; remoteName?: string[]}>};
    };
    const command = 'remote-containers.openDevContainerFile';
    function clauseOf(menu: string): string {
      return (
        contributes.menus[menu]?.find(entry => entry.command === command)
          ?.when ?? 'false'
      );
    }
    const windows: Array<[string, Record<string, string | number | boolean>]> =
      [
        ['local with a folder', {workspaceFolderCount: 1}],
        ['local, no folder', {workspaceFolderCount: 0}],
        [
          'local, virtual folder',
          {workspaceFolderCount: 1, virtualWorkspace: 'vscode-vfs'},
        ],
        ['wsl with a folder', {remoteName: 'wsl', workspaceFolderCount: 1}],
        ['wsl, no folder', {remoteName: 'wsl'}],
        [
          'ssh-remote with a folder',
          {remoteName: 'ssh-remote', workspaceFolderCount: 1},
        ],
        ['ssh-remote, no folder', {remoteName: 'ssh-remote'}],
        [
          'tunnel with a folder',
          {remoteName: 'tunnel', workspaceFolderCount: 1},
        ],
        ['tunnel, no folder', {remoteName: 'tunnel'}],
        [
          'dev-container with a folder',
          {remoteName: 'dev-container', workspaceFolderCount: 1},
        ],
        ['dev-container, no folder', {remoteName: 'dev-container'}],
        [
          'attached-container with a folder',
          {remoteName: 'attached-container', workspaceFolderCount: 1},
        ],
        ['attached-container, no folder', {remoteName: 'attached-container'}],
        [
          'k8s-container with a folder',
          {remoteName: 'k8s-container', workspaceFolderCount: 1},
        ],
        ['k8s-container, no folder', {remoteName: 'k8s-container'}],
        ['apple-container, no folder', {remoteName: 'apple-container'}],
        ['exec, no folder', {remoteName: 'exec'}],
      ];
    function offered(
      menu: string,
      keys: Record<string, string | number | boolean>,
    ): Array<[string, boolean]> {
      return windows.map(([name, window]) => [
        name,
        whenHolds(clauseOf(menu), {
          workspaceFolderCount: 0,
          ...window,
          ...keys,
        }),
      ]);
    }
    deepStrictEqual(
      {
        palette: offered('commandPalette', {}),
        standingDown: [
          whenHolds(clauseOf('commandPalette'), {
            remoteName: 'attached-container',
            'remote-containers:standingDown': true,
          }),
          whenHolds(clauseOf('statusBar/remoteIndicator'), {
            'remote-containers:standingDown': true,
          }),
        ],
        indicator: offered('statusBar/remoteIndicator', {}).every(
          ([, listed]) => listed,
        ),
        first: contributes.menus['statusBar/remoteIndicator']
          ?.filter(entry => entry.command === command)
          .map(entry => (entry as {group?: string}).group),
        k8sViews: contributes.views.remote
          .filter(view => view.remoteName?.includes('k8s-container'))
          .map(view => view.id),
      },
      {
        palette: [
          ['local with a folder', true],
          ['local, no folder', false],
          ['local, virtual folder', false],
          ['wsl with a folder', true],
          ['wsl, no folder', false],
          ['ssh-remote with a folder', true],
          ['ssh-remote, no folder', false],
          ['tunnel with a folder', true],
          ['tunnel, no folder', false],
          ['dev-container with a folder', true],
          ['dev-container, no folder', true],
          ['attached-container with a folder', true],
          ['attached-container, no folder', true],
          ['k8s-container with a folder', false],
          ['k8s-container, no folder', false],
          ['apple-container, no folder', false],
          ['exec, no folder', false],
        ],
        standingDown: [false, false],
        indicator: true,
        first: ['remote_30_dev-container_2_actions@0'],
        k8sViews: ['targetsContainers'],
      },
    );
  });

  it('F-0812 AC-26 (c4295-empty-window-part): a local window with no folder and no remote is not offered the command in the palette, and the remote indicator lists it, alone at the first position of the Dev Containers group; that it is the focused entry is core’s', () => {
    const contributes = MANIFEST.contributes as {
      menus: Record<
        string,
        Array<{command: string; group?: string; when?: string}>
      >;
    };
    const keys = {workspaceFolderCount: 0};
    const command = 'remote-containers.openDevContainerFile';
    const palette = contributes.menus.commandPalette?.find(
      entry => entry.command === command,
    );
    const first = contributes.menus['statusBar/remoteIndicator']?.filter(
      entry =>
        entry.group === 'remote_30_dev-container_2_actions@0' &&
        whenHolds(entry.when ?? 'true', keys),
    );
    deepStrictEqual(
      [
        whenHolds(palette?.when ?? 'false', keys),
        first?.map(entry => entry.command),
      ],
      [false, [command]],
    );
  });

  it('F-0812 AC-8, AC-9 (c4295-attached-details): in a window attached to a container the Command Palette offers Open Container Configuration File with no folder, the Details toolbar has Attach in New Window, Open Container Configuration File and Refresh with no Rebuild Container, and a container with no configuration label has a Details tree with no Configuration row, titled with its image', () => {
    const contributes = MANIFEST.contributes as {
      menus: Record<
        string,
        Array<{command: string; group?: string; when?: string}>
      >;
    };
    const keys = {
      remoteName: 'attached-container',
      view: 'detailsContainers',
      workspaceFolderCount: 0,
    };
    const toolbar = contributes.menus['view/title']
      ?.filter(
        entry =>
          entry.group?.startsWith('navigation@') === true &&
          whenHolds(entry.when ?? 'true', keys) &&
          entry.when?.includes('detailsContainers') === true,
      )
      .sort(byGroupOrder)
      .map(entry => entry.command);
    const palette = contributes.menus.commandPalette?.find(
      entry => entry.command === 'remote-containers.openDevContainerFile',
    );
    const tree = detailsTreeOf(
      {
        id: 'b'.repeat(64),
        name: '/web',
        image: 'alpine:latest',
        labels: {},
        mounts: [],
      },
      template => template,
      false,
      'linux',
    );
    deepStrictEqual(
      [
        whenHolds(palette?.when ?? 'false', keys),
        toolbar,
        tree.title,
        flatLabels(tree.sections).includes('Configuration'),
      ],
      [
        true,
        [
          'remote-containers.attachToContainerInNewWindow',
          'remote-containers.openDevContainerFile',
          'remote-containers.explorerDetailsRefresh',
        ],
        'alpine:latest',
        false,
      ],
    );
  });

  it('the remote indicator’s New Dev Container... entry has the indicator’s own condition, the connect commands shown and the extension not standing down, not the palette’s allow-list of remote names (athena’s design check of #5782)', () => {
    const contributes = MANIFEST.contributes as {
      menus: Record<string, Array<{command: string; when?: string}>>;
    };
    deepStrictEqual(
      contributes.menus['statusBar/remoteIndicator']?.find(
        entry => entry.command === 'remote-containers.createDevContainer',
      )?.when,
      '!hideConnectCommands && !remote-containers:standingDown',
    );
  });

  it('F-0906 AC-21 (c4295-apple-window-part): in a window attached to an Apple container the remote indicator lists Open Container Configuration File first, New Dev Container... second and Attach to Running Container... third, and the Remote Explorer has the targets view and no Details (Containers) view', () => {
    const contributes = MANIFEST.contributes as {
      menus: Record<
        string,
        Array<{command: string; group?: string; when?: string}>
      >;
      views: {remote: Array<{id: string; remoteName?: string[]}>};
    };
    const keys = {remoteName: 'apple-container'};
    const listed = contributes.menus['statusBar/remoteIndicator']
      ?.filter(
        entry =>
          entry.group?.startsWith('remote_30_dev-container_2_actions@') ===
            true && whenHolds(entry.when ?? 'true', keys),
      )
      .sort(byGroupOrder)
      .map(entry => entry.command);
    const viewIds = contributes.views.remote
      .filter(view => view.remoteName?.includes('apple-container') === true)
      .map(view => view.id);
    deepStrictEqual(
      {listed, viewIds},
      {
        listed: [
          'remote-containers.openDevContainerFile',
          'remote-containers.createDevContainer',
          'remote-containers.attachToRunningContainer',
        ],
        viewIds: ['targetsContainers'],
      },
    );
  });

  it('F-0401 AC-5: the palette and the remote indicator list the command, the indicator by its twin, with the local clause of the reference, which has no workspace-trust term, so Restricted Mode lists it (PRE-7, AC-21)', () => {
    deepStrictEqual(
      menusOf([
        'remote-containers.reopenInContainer',
        'remote-containers.reopenInContainerFromRemoteIndicator',
      ]),
      {
        commandPalette: [
          {command: 'remote-containers.reopenInContainer', when: REOPEN_WHEN},
          {
            command: 'remote-containers.reopenInContainer',
            when: RECOVERY_REOPEN_WHEN,
          },
          {
            command: 'remote-containers.reopenInContainerFromRemoteIndicator',
            when: 'false',
          },
        ],
        'statusBar/remoteIndicator': [
          {
            command: 'remote-containers.reopenInContainerFromRemoteIndicator',
            group: 'remote_30_dev-container_2_actions@8',
            when: REOPEN_WHEN,
          },
        ],
        'view/title': [],
        'view/item/context': [],
      },
    );
  });

  it("F-0405 3.1, F-0901 3.3 #21: both in-container rebuild commands are in the palette, only the cached one is in the remote indicator and in the view's item menu", () => {
    deepStrictEqual(
      menusOf([
        'remote-containers.rebuildContainer',
        'remote-containers.rebuildContainerNoCache',
      ]),
      {
        commandPalette: [
          {command: 'remote-containers.rebuildContainer', when: REBUILD_WHEN},
          {
            command: 'remote-containers.rebuildContainerNoCache',
            when: REBUILD_WHEN,
          },
        ],
        'statusBar/remoteIndicator': [
          {
            command: 'remote-containers.rebuildContainer',
            group: 'remote_30_dev-container_2_actions@5',
            when: REBUILD_WHEN,
          },
        ],
        'view/title': [
          {
            command: 'remote-containers.rebuildContainer',
            group: 'navigation@3',
            when: DETAILS_REBUILD_WHEN,
          },
        ],
        'view/item/context': [
          {
            command: 'remote-containers.rebuildContainer',
            group: '2_container@1',
            when: 'view == targetsContainers && viewItem =~ /(^| )own( |$)/ && viewItem =~ /(^| )dev( |$)/ && !hideRebuildCommands && !remote-containers:standingDown',
          },
        ],
      },
    );
  });

  it('F-0403 3.1: Open Folder in Container has its title, the palette clause of release 1’s windows, and the indicator item only in an empty local window', () => {
    deepStrictEqual(
      [
        menusOf(['remote-containers.openFolder']),
        readJson('package.nls.json')['commands.Openfolder.title'],
      ],
      [
        {
          commandPalette: [
            {
              command: 'remote-containers.openFolder',
              when: OPEN_FOLDER_WHEN,
            },
          ],
          'statusBar/remoteIndicator': [
            {
              command: 'remote-containers.openFolder',
              group: 'remote_30_dev-container_2_actions@8',
              when: OPEN_FOLDER_INDICATOR_WHEN,
            },
          ],
          'view/title': [],
          'view/item/context': [],
        },
        'Open Folder in Container...',
      ],
    );
  });

  it('F-0801 AC-1: Add Dev Container Configuration Files has its title, the palette clause of a local window and of a dev container window, and the indicator item only in a local window with a folder (the reference’s dev container menu has none, F-0101 AC-21)', () => {
    deepStrictEqual(
      [
        menusOf(['remote-containers.createDevContainerFile']),
        readJson('package.nls.json')['commands.Createdevcontainerfile.title'],
      ],
      [
        {
          commandPalette: [
            {
              command: 'remote-containers.createDevContainerFile',
              when: CREATE_FILE_WHEN,
            },
          ],
          'statusBar/remoteIndicator': [
            {
              command: 'remote-containers.createDevContainerFile',
              group: 'remote_30_dev-container_2_actions@4',
              when: CREATE_FILE_INDICATOR_WHEN,
            },
          ],
          'view/title': [],
          'view/item/context': [],
        },
        'Add Dev Container Configuration Files...',
      ],
    );
  });

  it('F-0405 3.1: the and-reopen rebuild commands are in the palette for a local, SSH or tunnel window with a folder, and in no other menu', () => {
    deepStrictEqual(
      menusOf([
        'remote-containers.rebuildAndReopenInContainer',
        'remote-containers.rebuildNoCacheAndReopenInContainer',
      ]),
      {
        commandPalette: [
          {
            command: 'remote-containers.rebuildAndReopenInContainer',
            when: REBUILD_REOPEN_WHEN,
          },
          {
            command: 'remote-containers.rebuildNoCacheAndReopenInContainer',
            when: REBUILD_REOPEN_WHEN,
          },
        ],
        'statusBar/remoteIndicator': [],
        'view/title': [],
        'view/item/context': [],
      },
    );
  });

  /** The parts of `contributes` the Dev Containers view is made of. */
  const VIEW_PARTS = MANIFEST.contributes as {
    commands: Array<{command: string}>;
    views: Record<string, Array<Record<string, unknown>>>;
    viewsWelcome: Array<{view: string; contents: string; when: string}>;
    menus: Record<string, Array<{command: string; when: string}>>;
  };

  it('F-0906 3.3, containers-30: the view is the one the proposal probe asks for, in the remote container with the reference group, clause and remote names, and no stand-down clause', () => {
    deepStrictEqual(
      [
        views.targetsContainers,
        Object.keys(VIEW_PARTS.views),
        VIEW_PARTS.views.remote?.slice(0, 1),
      ],
      [
        'targetsContainers',
        ['remote'],
        [
          {
            id: 'targetsContainers',
            name: '%views.targetsContainers.name%',
            group: 'targets@2',
            when: '!hideConnectCommands',
            remoteName: [
              'dev-container',
              'attached-container',
              'exec',
              'k8s-container',
              'apple-container',
            ],
          },
        ],
      ],
    );
  });

  it('F-0904 3.1, 3.3, F-0906 AC-2: the Dev Volumes view is in the remote container below the details with no reference to the targets, its welcome has the key and the one link, its three title buttons are in the order of the spec, its row menu has Explore, Inspect and Remove for both kinds, and Refresh and Remove are out of the palette', () => {
    function own(entry: {when: string}): boolean {
      return entry.when.includes('view == devVolumes');
    }
    deepStrictEqual(
      [
        VIEW_PARTS.views.remote?.find(entry => entry.id === 'devVolumes'),
        VIEW_PARTS.viewsWelcome.filter(
          welcome => welcome.view === 'devVolumes',
        ),
        englishEntry(
          readJson('package.nls.json')['viewsWelcome.devVolumes.noDevVolumes'],
        ).text,
        (VIEW_PARTS.menus['view/title'] ?? []).filter(own),
        (VIEW_PARTS.menus['view/item/context'] ?? []).filter(own),
        VIEW_PARTS.menus.commandPalette
          ?.filter(entry =>
            [
              'remote-containers.explorerVolumesRefresh',
              'remote-containers.removeVolume',
            ].includes(entry.command),
          )
          .map(entry => entry.when),
      ],
      [
        {
          id: 'devVolumes',
          name: '%views.devVolumes.name%',
          group: 'details@2',
          when: '!hideConnectCommands',
          remoteName: ['dev-container', 'attached-container'],
        },
        [
          {
            view: 'devVolumes',
            contents: '%viewsWelcome.devVolumes.noDevVolumes%',
            when: 'remote-containers:noDevVolumes && !remote-containers:standingDown',
          },
        ],
        "If there's a repository you want to work with you can clone that directly in a container volume. [Clone Repository in Container Volume](command:remote-containers.openRepositoryInUniqueVolume)",
        [
          {
            command: 'remote-containers.openRepositoryInUniqueVolume',
            group: 'navigation@1',
            when: 'view == devVolumes && !remote-containers:standingDown',
          },
          {
            command: 'remote-containers.pruneVolumes',
            group: 'navigation@2',
            when: 'view == devVolumes && !remote-containers:standingDown',
          },
          {
            command: 'remote-containers.explorerVolumesRefresh',
            group: 'navigation@3',
            when: 'view == devVolumes && !remote-containers:standingDown',
          },
        ],
        [
          {
            command: 'remote-containers.cloneInVolume',
            group: '1_volumes@1',
            when: 'view == devVolumes && viewItem =~ /(^| )devVolume( |$)/ && !remote-containers:standingDown',
          },
          {
            command: 'remote-containers.inspectInBasicDevContainer',
            group: '1_volume@2',
            when: 'view == devVolumes && viewItem =~ /(^| )(devVolume|uniqueDevVolume)( |$)/ && !remote-containers:standingDown',
          },
          {
            command: 'remote-containers.inspectDockerResource',
            group: '2_volumes@2',
            when: 'view == devVolumes && viewItem =~ /^(devVolume|uniqueDevVolume)$/ && !remote-containers:standingDown',
          },
          {
            command: 'remote-containers.removeVolume',
            group: '3_volumes-destructive@1',
            when: 'view == devVolumes && viewItem =~ /^(devVolume|uniqueDevVolume)$/ && !remote-containers:standingDown',
          },
        ],
        ['false', 'false'],
      ],
    );
  });

  it('#960 link rule: every link of a welcome text names a command the package registers, and the words of the links to others stay as plain words', () => {
    // The help view's focus command is the editor's own, whose view is the Remote Explorer's help panel.
    const registered = [
      ...VIEW_PARTS.commands.map(entry => entry.command),
      '~remote.helpPanel.focus',
    ];
    const linked = VIEW_PARTS.viewsWelcome.flatMap(welcome =>
      [
        ...englishEntry(
          readJson('package.nls.json')[welcome.contents.replaceAll('%', '')],
        ).text.matchAll(/\]\(command:([^)]+)\)/g),
      ].map(match => String(match[1])),
    );
    deepStrictEqual(
      [
        linked.filter(command => !registered.includes(command)),
        linked.sort(),
        VIEW_PARTS.viewsWelcome.map(welcome => welcome.view),
      ],
      [
        [],
        [
          'remote-containers.explorerTargetsRefresh',
          'remote-containers.explorerTargetsRefresh',
          'remote-containers.installDocker',
          'remote-containers.openFolder',
          'remote-containers.openFolder',
          'remote-containers.openRepositoryInUniqueVolume',
          'remote-containers.reopenInContainer',
          'remote-containers.trySample',
          'remote-containers.trySample',
          '~remote.helpPanel.focus',
        ],
        [
          'devVolumes',
          'targetsContainers',
          'targetsContainers',
          'targetsContainers',
          'targetsContainers',
        ],
      ],
    );
  });

  it('#960 §3: every welcome and every menu entry of the view stands down with the package, and the view itself does not', () => {
    const clauses = [
      ...VIEW_PARTS.viewsWelcome.map(welcome => welcome.when),
      ...(VIEW_PARTS.menus['view/title'] ?? []).map(entry => entry.when),
      ...(VIEW_PARTS.menus['view/item/context'] ?? []).map(entry => entry.when),
    ];
    deepStrictEqual(
      [
        clauses.length,
        clauses.every(clause => clause.endsWith(` && ${STANDING_DOWN}`)),
        JSON.stringify(VIEW_PARTS.views).includes('standingDown'),
      ],
      [47, true, false],
    );
  });

  it('F-0901 AC-15: F-0901 3.1, BR-6, BR-7: Refresh is out of the palette, and the view title shows it only with Docker reachable and at least one container', () => {
    deepStrictEqual(
      [
        VIEW_PARTS.menus.commandPalette?.find(
          entry => entry.command === 'remote-containers.explorerTargetsRefresh',
        ),
        VIEW_PARTS.menus['view/title']?.slice(0, 1),
      ],
      [
        {command: 'remote-containers.explorerTargetsRefresh', when: 'false'},
        [
          {
            command: 'remote-containers.explorerTargetsRefresh',
            group: 'navigation@3',
            when: TARGETS_TITLE_WHEN,
          },
        ],
      ],
    );
  });

  it('F-0905 3.1, F-0901 AC-3, AC-12: Clean Up Dev Containers and Clean Up Dev Volumes are commands of the palette with the clear-all icon, and the Dev Containers view shows the first in its title between New and Refresh, with the clause of Refresh', () => {
    const commandsOf = VIEW_PARTS.commands as Array<Record<string, unknown>>;
    deepStrictEqual(
      [
        ['cleanUpDevContainers', 'pruneVolumes'].map(name =>
          commandsOf.find(
            entry => entry.command === `remote-containers.${name}`,
          ),
        ),
        ['cleanUpDevContainers', 'pruneVolumes'].map(name =>
          VIEW_PARTS.menus.commandPalette?.find(
            entry => entry.command === `remote-containers.${name}`,
          ),
        ),
        VIEW_PARTS.menus['view/title']?.slice(1, 2),
        readJson('package.nls.json')['commands.cleanUpDevContainers.title'],
        readJson('package.nls.json')['commands.pruneVolumes.title'],
      ],
      [
        [
          {
            command: 'remote-containers.cleanUpDevContainers',
            title: '%commands.cleanUpDevContainers.title%',
            category: 'Dev Containers',
            icon: '$(clear-all)',
          },
          {
            command: 'remote-containers.pruneVolumes',
            title: '%commands.pruneVolumes.title%',
            category: 'Dev Containers',
            icon: '$(clear-all)',
          },
        ],
        [
          {
            command: 'remote-containers.cleanUpDevContainers',
            when: '!remote-containers:standingDown',
          },
          {
            command: 'remote-containers.pruneVolumes',
            when: '!remote-containers:standingDown',
          },
        ],
        [
          {
            command: 'remote-containers.cleanUpDevContainers',
            group: 'navigation@2',
            when: TARGETS_TITLE_WHEN,
          },
        ],
        'Clean Up Dev Containers...',
        'Clean Up Dev Volumes...',
      ],
    );
  });

  it('F-0903 3.3: the Details view is in the remote container with the reference group, clause and remote names and no stand-down clause, its Refresh is out of the palette, and the toolbar has Attach in New Window, Open Container Configuration File, Rebuild and Refresh in that order, with the stand-down clause', () => {
    deepStrictEqual(
      [
        views.detailsContainers,
        VIEW_PARTS.views.remote?.[1],
        VIEW_PARTS.menus.commandPalette?.find(
          entry => entry.command === 'remote-containers.explorerDetailsRefresh',
        ),
        VIEW_PARTS.menus['view/title']
          ?.filter(entry => !entry.when.includes('devVolumes'))
          .slice(2),
        ENGLISH['views.detailsContainers.name'],
      ],
      [
        'detailsContainers',
        {
          id: 'detailsContainers',
          name: '%views.detailsContainers.name%',
          group: 'details@1',
          when: '!hideConnectCommands && remote-containers:showDetails',
          remoteName: ['dev-container', 'attached-container'],
        },
        {command: 'remote-containers.explorerDetailsRefresh', when: 'false'},
        [
          {
            command: 'remote-containers.attachToContainerInNewWindow',
            group: 'navigation@1',
            when: DETAILS_TITLE_WHEN,
          },
          {
            command: 'remote-containers.openDevContainerFile',
            group: 'navigation@2',
            when: DETAILS_TITLE_WHEN,
          },
          {
            command: 'remote-containers.rebuildContainer',
            group: 'navigation@3',
            when: DETAILS_REBUILD_WHEN,
          },
          {
            command: 'remote-containers.explorerDetailsRefresh',
            group: 'navigation@4',
            when: DETAILS_TITLE_WHEN,
          },
        ],
        'Details (Containers)',
      ],
    );
  });

  it('F-0901 3.3 #10, #21: Close Workspace is on the active folder row, and Rebuild Container on the window own dev container row, in the groups of the reference', () => {
    deepStrictEqual(VIEW_PARTS.menus['view/item/context']?.slice(0, 2), [
      {
        command: 'workbench.action.closeFolder',
        group: '1_folder@1',
        when: 'view == targetsContainers && viewItem =~ /(^| )activeFolder( |$)/ && !remote-containers:standingDown',
      },
      {
        command: 'remote-containers.rebuildContainer',
        group: '2_container@1',
        when: 'view == targetsContainers && viewItem =~ /(^| )own( |$)/ && viewItem =~ /(^| )dev( |$)/ && !hideRebuildCommands && !remote-containers:standingDown',
      },
    ]);
  });

  it('F-0902 3.1, 3.3: Start, Stop and Remove are out of the palette; the row menu and the inline bar carry the actions of the tokens in the groups of the reference, and the three commands of containers-104 stay shut with false', () => {
    deepStrictEqual(
      [
        VIEW_PARTS.menus['view/item/context']
          ?.filter(entry => !entry.when.includes('devVolumes'))
          .slice(2, -6),
        VIEW_PARTS.commands
          .map(entry => entry.command)
          .filter(command =>
            ['startContainer', 'stopContainer', 'removeContainer'].some(
              name => command === `remote-containers.${name}`,
            ),
          ),
      ],
      [
        [...REOPEN_ROW_ENTRIES, ...ROW_ACTION_ENTRIES],
        [
          'remote-containers.startContainer',
          'remote-containers.stopContainer',
          'remote-containers.removeContainer',
        ],
      ],
    );
  });

  it('F-0603 AC-7, AC-8 (c3826-viewlet-placements): the two row commands sit in Container Tools’ row menus in the groups of the reference, only on its views, each with a palette entry of false; the third is contributed, hidden from the palette and in no menu', () => {
    function viewlet(command: string): string {
      return `remote-containers.${command}FromViewlet`;
    }
    const placed = Object.entries(VIEW_PARTS.menus).flatMap(
      ([menu, entries]): Array<Array<string | undefined>> =>
        entries
          .filter(entry => entry.command.endsWith('FromViewlet'))
          .map(entry => [
            menu,
            entry.command,
            (entry as {group?: string}).group,
            entry.when,
          ]),
    );
    deepStrictEqual(
      [
        placed.filter(entry => entry[0] === 'view/item/context'),
        placed.filter(entry => entry[0] === 'commandPalette'),
        placed.filter(
          entry =>
            entry[0] !== 'view/item/context' && entry[0] !== 'commandPalette',
        ),
        VIEW_PARTS.commands
          .filter(entry => entry.command.includes('InVolumeFromViewlet'))
          .map(entry => entry.command),
      ],
      [
        [
          [
            'view/item/context',
            'remote-containers.attachToK8sContainerFromViewlet',
            '2@4',
            '!hideConnectCommands && view == extension.vsKubernetesExplorer && viewItem =~ /vsKubernetes\\.resource\\.pod/i && !remote-containers:standingDown',
          ],
          [
            'view/item/context',
            viewlet('attachToRunningContainer'),
            'containers_1_general@2',
            '!hideConnectCommands && (view == dockerContainers || view == vscode-containers.views.containers) && viewItem =~ /runningContainer/i && !remote-containers:standingDown',
          ],
          [
            'view/item/context',
            viewlet('inspectVolume'),
            'volumes_1_general@2',
            '!hideConnectCommands && (view == dockerVolumes || view == vscode-containers.views.volumes) && viewItem == volume && !remote-containers:standingDown',
          ],
        ],
        [
          'attachToK8sContainer',
          'attachToRunningContainer',
          'inspectVolume',
          'cloneInVolume',
        ].map(name => ['commandPalette', viewlet(name), undefined, 'false']),
        [],
        [viewlet('cloneInVolume')],
      ],
    );
  });

  it('F-0902 3.1, containers-103: the two Open in Container commands are registered, and none of their row menu, inline or palette entries holds a staging false', () => {
    const opens = [
      'remote-containers.openFolderInContainerInCurrentWindow',
      'remote-containers.openFolderInContainerInNewWindow',
    ];
    const entries = [
      ...(VIEW_PARTS.menus['view/item/context'] ?? []),
      ...(VIEW_PARTS.menus.commandPalette ?? []),
    ].filter(entry => opens.includes(entry.command));
    deepStrictEqual(
      [
        VIEW_PARTS.commands
          .map(entry => entry.command)
          .filter(command => opens.includes(command)),
        entries.length,
        entries.filter(entry => / && false\b/.test(entry.when)).length,
      ],
      [opens, 6, 0],
    );
  });

  it('F-0902 3.1, containers-104: Show Details, Inspect and Show Container Log are registered, are in the row menu, the Image row and the Dev Volumes row of Inspect, are out of the palette, and no menu entry is staged', () => {
    const names = [
      'remote-containers.showDetails',
      'remote-containers.inspectDockerResource',
      'remote-containers.showContainerLog',
    ];
    const menu = (VIEW_PARTS.menus['view/item/context'] ?? []).filter(entry =>
      names.includes(entry.command),
    );
    const palette = (VIEW_PARTS.menus.commandPalette ?? []).filter(entry =>
      names.includes(entry.command),
    );
    deepStrictEqual(
      [
        VIEW_PARTS.commands
          .map(entry => entry.command)
          .filter(command => names.includes(command)),
        menu.length,
        menu.filter(entry => / && false\b/.test(entry.when)),
        palette.map(entry => entry.when),
      ],
      [names, 5, [], ['false', 'false', 'false']],
    );
  });

  /** The nls references of the manifest's string values; a value that is a URL is data, and an encoded byte of it names no key. */
  function nlsReferencesOf(value: unknown): Array<string | undefined> {
    if (typeof value === 'string') {
      return /^https?:/.test(value)
        ? []
        : [...value.matchAll(/%([^%"]+)%/g)].map(match => match[1]);
    }
    if (Array.isArray(value)) {
      return value.flatMap(nlsReferencesOf);
    }
    if (value !== null && typeof value === 'object') {
      return Object.values(value).flatMap(nlsReferencesOf);
    }
    return [];
  }

  it('F-1406.5: package.nls.json holds the card’s keys with their texts, every key package.json uses is one of them, and every key it holds is used', () => {
    const table = readJson('package.nls.json');
    // `%APP_SETTINGS_HOME%` is the editor's own variable in a file match, not a key.
    const used = new Set(
      [...nlsReferencesOf(MANIFEST)].filter(key => key !== 'APP_SETTINGS_HOME'),
    );
    partialDeepStrictEqual(table, ENGLISH);
    deepStrictEqual(
      {
        unresolved: [...used].filter(
          key => key === undefined || !(key in table),
        ),
        unused: Object.keys(table).filter(key => !used.has(key)),
      },
      {unresolved: [], unused: []},
    );
  });

  // The qps-ploc tables as the generator makes them: the English tables letter for letter, the locked strings
  // of an object entry standing in its text.
  function qpsPlocTables(): [Record<string, unknown>, Record<string, unknown>] {
    const nlsTable = readJson('package.nls.json');
    return [
      Object.fromEntries(
        Object.entries(nlsTable).map(([key, value]) => {
          const entry = englishEntry(value);
          return [key, pseudoLocalize(entry.text, entry.locked)];
        }),
      ),
      Object.fromEntries(
        Object.keys(readJson('l10n/bundle.l10n.json')).map(text => [
          text,
          pseudoLocalize(text),
        ]),
      ),
    ];
  }

  it('F-1406.5: every locale of identifiers.json has a table and a runtime bundle with the English values, qps-ploc pseudo-localized when the package declares it', () => {
    const identifiers = readJson('identifiers.json');
    const locales = (identifiers.locales ?? []) as string[];
    const nlsTable = readJson('package.nls.json');
    const englishTexts = Object.fromEntries(
      Object.entries(nlsTable).map(([key, value]) => [
        key,
        englishEntry(value).text,
      ]),
    );
    const bundle = Object.keys(readJson('l10n/bundle.l10n.json'));
    function expected(
      locale: string,
    ): [Record<string, unknown>, Record<string, unknown>] {
      if (locale !== 'qps-ploc' || identifiers.pseudoLocalized !== true) {
        return [
          englishTexts,
          Object.fromEntries(bundle.map(text => [text, text])),
        ];
      }
      return qpsPlocTables();
    }
    deepStrictEqual(
      [
        locales.length > 0,
        locales.map(locale => [
          readJson(`package.nls.${locale}.json`),
          readJson(`l10n/bundle.l10n.${locale}.json`),
        ]),
      ],
      [true, locales.map(expected)],
    );
  });

  it('F-0103 AC-3 (c2503-qps-letters): the qps-ploc tables are the English ones letter for letter, so a {0} placeholder and a command: link come through substituted', () => {
    deepStrictEqual(
      [
        readJson('package.nls.qps-ploc.json'),
        readJson('l10n/bundle.l10n.qps-ploc.json'),
      ],
      qpsPlocTables(),
    );
  });

  it('F-0103 AC-9 (c2503-qps-locked): a manifest value whose base entry locks a string keeps that string byte for byte in qps-ploc', () => {
    const nlsTable = readJson('package.nls.json');
    const ploc = readJson('package.nls.qps-ploc.json');
    const locked: Array<[string, string]> = Object.entries(nlsTable).flatMap(
      ([key, value]) =>
        englishEntry(value).locked.map(kept => [key, kept] as [string, string]),
    );
    deepStrictEqual(
      [
        locked.length > 0,
        locked.every(([key, kept]) => (ploc[key] as string).includes(kept)),
      ],
      [true, true],
    );
  });

  it('F-1406.5: identifiers.json names the identity of the family and the identifiers the card lists', () => {
    partialDeepStrictEqual(readJson('identifiers.json'), {
      source: 'remote-oss/remote-containers#107 (F-1406)',
      standsDownFor: 'ms-vscode-remote.remote-containers',
      standingDownKey: 'remote-containers:standingDown',
      namespaces: {
        commands: ['remote-containers.'],
        settings: [
          'dev.containers.',
          'remote.containers.',
          'remote.serverDownload',
        ],
        contextKeys: ['remote-containers:'],
        internalCommands: ['remote-oss.'],
      },
      contextKeys: [
        {id: 'remote-containers:standingDown', setter: 'extension'},
        {id: 'hideConnectCommands', setter: 'extension'},
        {id: 'hideRebuildCommands', setter: 'extension'},
        {id: 'canReopenLocally', setter: 'extension'},
        {id: 'canReopenInWSL', setter: 'extension'},
        {id: 'canReopenInSSH', setter: 'extension'},
        {id: 'canReopenInTunnel', setter: 'extension'},
        {id: 'isRecoveryContainer', setter: 'extension'},
        {
          id: 'remote-containers:needsDockerStartOrInstall',
          setter: 'extension',
        },
        {id: 'remote-containers:needsSSHCredentials', setter: 'extension'},
        {id: 'remote-containers:noContainersWithFolder', setter: 'extension'},
        {
          id: 'remote-containers:noContainersWithoutFolder',
          setter: 'extension',
        },
        {id: 'remote-containers:showDetails', setter: 'extension'},
      ],
      infoLineCommands: [],
      runtimeCommands: [],
      internal: [{id: 'remote-oss.gate.claim', role: 'called', kind: 'query'}],
      invented: [
        {
          id: 'remote-containers:standingDown',
          kind: 'contextKeys',
          spec: 'F-1406',
          date: '2026-10-14',
        },
        {
          id: 'remote.serverDownloadRedirectHosts',
          kind: 'settings',
          spec: 'F-1406',
          date: '2026-12-03',
        },
      ],
      settingPairs: [
        {
          current: 'dev.containers.cacheVolume',
          legacy: 'remote.containers.cacheVolume',
          winner: 'current',
        },
        {
          current: 'dev.containers.defaultExtensions',
          legacy: 'remote.containers.defaultExtensions',
          winner: 'current',
        },
        {
          current: 'dev.containers.workspaceMountConsistency',
          legacy: 'remote.containers.workspaceMountConsistency',
          winner: 'current',
        },
        ...LEGACY_TWINS.map(([name]) => ({
          current: `dev.containers.${name}`,
          legacy: `remote.containers.${name}`,
          winner: 'current',
        })),
      ],
      ungated: [],
    });
  });
});

describe('where Configure Container Features is offered (F-0807 AC-1 to AC-5)', () => {
  const contributes = MANIFEST.contributes as {
    menus: {
      commandPalette: Array<{command: string; when: string}>;
      'statusBar/remoteIndicator': Array<{
        command: string;
        group: string;
        when: string;
      }>;
    };
  };
  const COMMAND = 'remote-containers.configureContainerFeatures';

  /** The remote names a `when` clause of the form `remoteName =~ /.../` lets through, of those tried. */
  function remoteNamesAllowedBy(when: string): string[] {
    const pattern = /remoteName =~ \/(.*?)\//.exec(when)?.[1] ?? '';
    return [
      '',
      'dev-container',
      'wsl',
      'ssh-remote',
      'tunnel',
      'attached-container',
      'codespaces',
    ].filter(name => new RegExp(pattern).test(name));
  }

  it('F-0807 AC-1, AC-2, AC-3, AC-4: the palette offers it in a local window and in a dev container, WSL, SSH and tunnel window, unless every root is virtual', () => {
    const entry = contributes.menus.commandPalette.find(
      each => each.command === COMMAND,
    );
    deepStrictEqual(
      [
        remoteNamesAllowedBy(entry?.when ?? ''),
        (entry?.when ?? '').includes('!virtualWorkspace'),
        (entry?.when ?? '').includes('!remote-containers:standingDown'),
      ],
      [['', 'dev-container', 'wsl', 'ssh-remote', 'tunnel'], true, true],
    );
  });

  it('F-0807 AC-5: the remote indicator offers it in a dev container window only, as the fourth entry of the Dev Containers group', () => {
    const entry = contributes.menus['statusBar/remoteIndicator'].find(
      each => each.command === COMMAND,
    );
    deepStrictEqual(
      [remoteNamesAllowedBy(entry?.when ?? ''), entry?.group],
      [['dev-container'], 'remote_30_dev-container_2_actions@4'],
    );
  });
});

describe('where Try a Dev Container Sample is offered (card containers-158)', () => {
  const contributes = MANIFEST.contributes as {
    menus: {
      'statusBar/remoteIndicator': Array<{command: string}>;
      commandPalette: Array<{when: string; command: string}>;
    };
    commands: Array<{category: string; command: string; title: string}>;
  };
  const COMMAND = 'remote-containers.trySample';

  it('F-0808 AC-11 (try-sample-palette): the palette offers it in a local, a WSL, an SSH and a tunnel window, in no dev container window and for no window whose roots are all virtual, and the remote indicator does not list it', () => {
    const entry = contributes.menus.commandPalette.find(
      each => each.command === COMMAND,
    );
    const pattern = /remoteName =~ \/(.*?)\//.exec(entry?.when ?? '')?.[1];
    deepStrictEqual(
      [
        [
          '',
          'dev-container',
          'attached-container',
          'wsl',
          'ssh-remote',
          'tunnel',
        ].filter(name => new RegExp(pattern ?? '').test(name)),
        (entry?.when ?? '').includes('!virtualWorkspace'),
        (entry?.when ?? '').includes('!remote-containers:standingDown'),
        contributes.menus['statusBar/remoteIndicator'].some(
          each => each.command === COMMAND,
        ),
        contributes.commands.find(each => each.command === COMMAND),
      ],
      [
        ['', 'wsl', 'ssh-remote', 'tunnel'],
        true,
        true,
        false,
        {
          command: COMMAND,
          title: '%commands.trySample.title%',
          category: 'Dev Containers',
        },
      ],
    );
  });
});

/**
 * Where the manifest offers `command`: the remote names among a local, dev container, WSL, SSH, tunnel and attached
 * container window whose palette entry holds, the command's declaration, and whether the remote indicator lists it.
 */
function offeredIn(command: string): [string[], unknown, boolean] {
  const contributes = MANIFEST.contributes as {
    commands: Array<{command: string; title: string; category: string}>;
    menus: {
      commandPalette: Array<{command: string; when: string}>;
      'statusBar/remoteIndicator': Array<{command: string}>;
    };
  };
  const entry = contributes.menus.commandPalette.find(
    each => each.command === command,
  );
  const pattern = /remoteName =~ \/(.*?)\//.exec(entry?.when ?? '')?.[1] ?? '';
  return [
    [
      '',
      'dev-container',
      'wsl',
      'ssh-remote',
      'tunnel',
      'attached-container',
    ].filter(name => new RegExp(pattern).test(name)),
    contributes.commands.find(each => each.command === command),
    contributes.menus['statusBar/remoteIndicator'].some(
      each => each.command === command,
    ),
  ];
}

describe('where Switch Container is offered (F-0407 AC-1)', () => {
  it('F-0407 AC-1: the palette offers it in a dev container window only, with the title and category of the command, and the remote indicator does not', () => {
    deepStrictEqual(offeredIn('remote-containers.switchContainer'), [
      ['dev-container'],
      {
        command: 'remote-containers.switchContainer',
        title: '%commands.switchContainer.title%',
        category: 'Dev Containers',
      },
      false,
    ]);
  });
});

describe('the WSL settings (card #3680, containers-203 #2156)', () => {
  const properties = (
    MANIFEST.contributes as {
      configuration: {properties: Record<string, Record<string, unknown>>};
    }
  ).configuration.properties;
  const wslKeys = Object.keys(properties).filter(key => key.includes('WSL'));

  it('F-0207 AC-1, AC-2, #3680: executeInWSL and executeInWSLDistro are contributed, in that order and with application scope, now that a command routes through WSL; forwardWSLServices waits for its relays', () => {
    deepStrictEqual(
      wslKeys.map(key => [
        key,
        properties[key]?.scope,
        properties[key]?.type,
        properties[key]?.default,
      ]),
      [
        ['dev.containers.executeInWSL', 'application', 'boolean', false],
        [
          'dev.containers.executeInWSLDistro',
          'application',
          'string',
          undefined,
        ],
      ],
    );
  });

  it('F-0605 AC-1, AC-12: the Apple container command is in the palette alone, while its experimental setting is on, and the setting is off by default', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
      configuration: {properties: Record<string, unknown>};
    };
    const command = 'remote-containers.attachToAppleContainer';
    const inMenus = menusOf(contributes.menus, command);
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')['commands.attachToAppleContainer.title'],
        contributes.menus.commandPalette?.find(
          entry => entry.command === command,
        ),
        inMenus,
        contributes.configuration.properties[
          'dev.containers.experimentalAppleContainerSupport'
        ],
        readJson('package.nls.json')[
          'setting.ExperimentalAppleContainerSupport.description'
        ],
      ],
      [
        {
          command,
          title: '%commands.attachToAppleContainer.title%',
          category: 'Dev Containers',
        },
        'Attach to Running Apple Container...',
        {
          command,
          when: '!hideConnectCommands && config.dev.containers.experimentalAppleContainerSupport && remoteName =~ /^(dev-container|attached-container|exec|k8s-container|apple-container|wsl|ssh-remote|tunnel)?$/ && !remote-containers:standingDown',
        },
        ['commandPalette'],
        {
          type: 'boolean',
          default: false,
          scope: 'application',
          tags: ['experimental'],
          markdownDescription:
            '%setting.ExperimentalAppleContainerSupport.description%',
        },
        '**Experimental:** Enable support for attaching to Apple Containerization containers. Requires the `container` command to be available on macOS.',
      ],
    );
  });

  it('F-1201 AC-1: the install command is in the Command Palette alone, with no condition but the other extension standing in', () => {
    const contributes = MANIFEST.contributes as {
      commands: Array<Record<string, unknown>>;
      menus: Record<string, Array<Record<string, unknown>>>;
    };
    const command = 'remote-containers.installUserCLI';
    const inMenus = menusOf(contributes.menus, command);
    deepStrictEqual(
      [
        contributes.commands.find(entry => entry.command === command),
        readJson('package.nls.json')['commands.installUserCLI.title'],
        contributes.menus.commandPalette?.find(
          entry => entry.command === command,
        ),
        inMenus,
      ],
      [
        {
          command,
          title: '%commands.installUserCLI.title%',
          category: 'Dev Containers',
        },
        'Install devcontainer CLI',
        {command, when: '!remote-containers:standingDown'},
        ['commandPalette'],
      ],
    );
  });
});

describe('where Open Workspace in Container is offered (card #3256, F-0404 3.1)', () => {
  it('F-0404 3.1 (c3256-palette): the palette offers it in a local window and a dev container window, as Open Folder in Container does, with the title and category of the command and no remote indicator entry of its own', () => {
    deepStrictEqual(offeredIn('remote-containers.openWorkspace'), [
      ['', 'dev-container'],
      {
        command: 'remote-containers.openWorkspace',
        title: '%commands.openWorkspace.title%',
        category: 'Dev Containers',
      },
      false,
    ]);
  });
});
