/**
 * @fileoverview The Dev Containers view of the Remote Explorer: it reads the engine's containers and the window's
 * facts, has the model build the tree, and hands the tree to the editor. It rebuilds when the view becomes visible and
 * on Refresh, replaces the whole tree in one change and never shows an empty one in between.
 */

import type {FolderHistory} from '../attach/folder-history.ts';
import type {Logger} from 'lib-log';
import type {HeldConnection} from '../connect/connector.ts';
import {dockerConnectionOf} from './docker-connection.ts';
import type {EngineHost} from '../engine/engine-host.ts';
import {executableOf} from '../engine/executable.ts';
import {contextKeys, views} from '../identifiers.generated.ts';
import {
  configFileOf,
  isDevContainer,
  localFolderOf,
} from '../lifecycle/labels.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {ContainerEventsSource} from './targets-events.ts';
import {
  inspectArguments,
  LIST_ARGUMENTS,
  type ListedContainer,
  listedContainersOf,
} from './listed-containers.ts';
import {whenRegistered} from './when-registered.ts';
import {
  type RowIcon,
  type TargetGroup,
  type TargetRow,
  type TargetsTree,
  targetsTreeOf,
  type WelcomeKey,
} from './targets-model.ts';

/** The context key that each welcome of the model switches on. */
const WELCOME_CONTEXT_KEYS: Readonly<Record<WelcomeKey, string>> = {
  needsDockerStartOrInstall:
    contextKeys.remoteContainersNeedsDockerStartOrInstall.id,
  needsSSHCredentials: contextKeys.remoteContainersNeedsSSHCredentials.id,
  noContainersWithFolder: contextKeys.remoteContainersNoContainersWithFolder.id,
  noContainersWithoutFolder:
    contextKeys.remoteContainersNoContainersWithoutFolder.id,
};

/** The icon of a row: a codicon of the editor, or a file of the package's `resources`. */
type TreeIcon = {kind: 'theme'; id: string} | {kind: 'resource'; file: string};

/** The icon of a row of the model. */
function iconOf(icon: RowIcon): TreeIcon {
  switch (icon) {
    case 'vmActive':
      return {kind: 'resource', file: 'vm-active.svg'};
    case 'vmRunning':
      return {kind: 'theme', id: 'vm-running'};
    case 'vm':
      return {kind: 'theme', id: 'vm'};
    case 'folder':
      return {kind: 'resource', file: 'folder.svg'};
    case 'folderActive':
      return {kind: 'resource', file: 'folder-active.svg'};
    default:
      return {kind: 'theme', id: 'vm-outline'};
  }
}

/** What the editor's tree item of a node is made from. */
export interface TreeItemSpec {
  id: string;
  label: string;
  description: string | undefined;
  tooltip: string | undefined;
  /** Whether the tooltip is shown as a markdown text of the same words, so that the row's accessibility label stays its label and description. */
  tooltipAsText?: true;
  contextValue: string | undefined;
  /** Whether the node starts expanded; a node with nothing under it never does. */
  expanded: boolean;
  icon: TreeIcon | undefined;
}

/** A node of the tree: a group header or a row. */
export type TargetsNode = TargetGroup | TargetRow;

/** What the editor asks of the tree. */
export interface TargetsProvider {
  /** Calls the listener when the whole tree has been replaced. */
  onDidChangeTreeData(listener: () => void): {dispose(): void};
  getChildren(node: TargetsNode | undefined): Promise<readonly TargetsNode[]>;
  getTreeItem(node: TargetsNode): TreeItemSpec;
}

/** The tree view the editor made. */
interface EditorTreeView {
  onDidChangeVisibility(listener: (visible: boolean) => void): {
    dispose(): void;
  };
  dispose(): void;
}

/** The parts of the editor the view uses. */
interface TargetsEditor {
  /** The ids of the commands the editor has registered now. */
  commandIds(): PromiseLike<readonly string[]>;
  setContext(key: string, value: boolean): PromiseLike<unknown>;
  createTreeView(viewId: string, provider: TargetsProvider): EditorTreeView;
}

/** Everything the view needs. */
export interface TargetsViewPorts {
  editor: TargetsEditor;
  /** The platform of the editor's UI, which decides how a row's name is split from its folder label. */
  platform: string;
  /** Called once, after the first time the view's data has loaded. */
  loaded(): void;
  /** Whether the Docker host in effect is an `ssh://` one whose host name starts with a dash, which no process may be started for. */
  dashHost?(): Promise<boolean>;
  /** The connection the window holds, from the connector. */
  held(): HeldConnection | undefined;
  /** `dev.containers.dockerPath` as the editor reports it now. */
  dockerPath(): unknown;
  /** Whether the window's workspace is trusted now. */
  trusted(): boolean;
  /** The paths of the window's workspace folders. */
  folders(): readonly string[];
  /** The folders opened in attached containers, which the profile keeps. */
  folderHistory(): Promise<FolderHistory>;
  /** The Docker CLI for a program. */
  engineFor(file: string): EngineHost;
  /** The Docker events of the window, shared with the other views. */
  events: ContainerEventsSource;
  /** Whether a file exists on this machine. */
  exists(file: string): Promise<boolean>;
  now(): number;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer(milliseconds: number, callback: () => void): () => void;
  /** Calls the listener when the effective engine changes; the watch behind it runs only while there is a listener. */
  onEngineChange(listener: () => void): {dispose(): void};
  /** Calls the listener when `dev.containers.dockerPath` changes. */
  onDockerPathChange(listener: () => void): {dispose(): void};
  /** Calls the listener when the window's workspace is granted trust. */
  onTrustGranted(listener: () => void): {dispose(): void};
  translate: Translate;
  logger: Logger;
}

/** The view while it is shown. */
export interface TargetsView {
  /** Rebuilds the tree now, or joins the rebuild that is running. */
  refresh(): Promise<void>;
  /**
   * Rebuilds the tree for a change that has been made: a rebuild that is running may have read before it, so another
   * follows that one. With none running it is a refresh.
   */
  changed(): Promise<void>;
  dispose(): void;
}

/** The tree item a node is shown as: groups start expanded, rows only when something is under them. */
export function specOf(node: TargetsNode): TreeItemSpec {
  if ('rows' in node) {
    return {
      id: node.id,
      label: node.label,
      description: undefined,
      tooltip: undefined,
      contextValue: undefined,
      expanded: true,
      icon: undefined,
    };
  }
  return {
    id: node.id,
    label: node.label,
    description: node.description,
    tooltip: node.tooltip,
    tooltipAsText: true,
    contextValue: node.viewItem,
    expanded: node.children.length > 0,
    icon: iconOf(node.icon),
  };
}

/** The children of a node of `tree`; the root's are its groups. */
function childrenOf(
  tree: TargetsTree,
  node: TargetsNode | undefined,
): readonly TargetsNode[] {
  if (node === undefined) {
    return tree.groups;
  }
  return 'rows' in node ? node.rows : node.children;
}

/**
 * The engine of the connection the window holds, else the one the setting names; none when it names no program. A
 * relative value is the folder's own file, so it names a program only once the folder is trusted.
 */
export function engineOfWindow(
  ports: Pick<
    TargetsViewPorts,
    'dockerPath' | 'folders' | 'engineFor' | 'trusted' | 'platform'
  >,
  held: HeldConnection | undefined,
): EngineHost | undefined {
  const docker = dockerConnectionOf(held);
  if (docker !== undefined) {
    return docker.engine;
  }
  const executable = executableOf(
    ports.dockerPath(),
    ports.trusted() ? ports.folders()[0] : undefined,
    ports.platform,
  );
  return executable.kind === 'spawn'
    ? ports.engineFor(executable.file)
    : undefined;
}

/** Shows the view when core registered it; otherwise shows nothing and returns undefined. */
export async function showTargets(
  ports: TargetsViewPorts,
): Promise<TargetsView | undefined> {
  const {editor, logger} = ports;
  const commands = await editor.commandIds();
  if (!commands.includes(`${views.targetsContainers}.focus`)) {
    return undefined;
  }
  const listeners = new Set<() => void>();
  const stopping = new AbortController();
  let current: TargetsTree | undefined;
  let reading: Promise<TargetsTree> | undefined;
  let visible = false;

  /** Says in the log why the containers could not be listed. */
  function unreachable(reason: string): 'unreachable' {
    logger.info(`the containers could not be listed: ${reason}`);
    return 'unreachable';
  }

  /** The containers the engine lists, or why it can't. */
  async function listedBy(
    engine: EngineHost | undefined,
  ): Promise<readonly ListedContainer[] | 'unreachable'> {
    if (engine === undefined) {
      return unreachable('no Docker program is named');
    }
    if ((await ports.dashHost?.()) === true) {
      return unreachable('the Docker host over ssh starts with a dash');
    }
    const options = {cancellation: stopping.signal};
    const listed = await engine.run(LIST_ARGUMENTS, {kind: 'none'}, options);
    if (listed.kind !== 'ran' || listed.status !== 0) {
      return unreachable(
        listed.kind === 'failed'
          ? listed.detail
          : `exit status ${String(listed.status)}`,
      );
    }
    const wanted = listed.stdout
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== '');
    if (wanted.length === 0) {
      return [];
    }
    const inspected = await engine.run(
      inspectArguments(wanted),
      {kind: 'none'},
      options,
    );
    if (inspected.kind !== 'ran') {
      return unreachable(inspected.detail);
    }
    return (
      listedContainersOf(inspected.stdout) ??
      unreachable('the engine answered with something that is not a list')
    );
  }

  /** Whether the configuration of a dev container exists on this machine (BR-11). */
  async function hasConfiguration(
    labels: Readonly<Record<string, string>>,
  ): Promise<boolean> {
    const folder = localFolderOf(labels);
    if (folder === undefined) {
      return true;
    }
    const named = configFileOf(labels);
    if (named !== undefined) {
      return ports.exists(named);
    }
    return (
      (await ports.exists(`${folder}/.devcontainer/devcontainer.json`)) ||
      (await ports.exists(`${folder}/.devcontainer.json`))
    );
  }

  /** The ids of the dev containers whose configuration exists. */
  async function withConfigurationOf(
    containers: readonly ListedContainer[],
  ): Promise<ReadonlySet<string>> {
    const found = await Promise.all(
      containers
        .filter(container => isDevContainer(container.labels))
        .map(async container =>
          (await hasConfiguration(container.labels)) ? container.id : undefined,
        ),
    );
    return new Set(found.filter(containerId => containerId !== undefined));
  }

  /** Reads the engine and the window, builds the next tree and swaps it in. */
  async function build(): Promise<TargetsTree> {
    const held = dockerConnectionOf(ports.held());
    const containers = await listedBy(engineOfWindow(ports, held));
    const next = targetsTreeOf({
      containers,
      window: {
        folderOpen: ports.folders().length > 0,
        connection:
          held === undefined
            ? undefined
            : {
                containerId: held.containerId,
                hostPath: held.hostPath,
                remoteWorkspaceFolder: held.remoteWorkspaceFolder,
              },
      },
      folderHistory: await ports.folderHistory(),
      withConfiguration:
        containers === 'unreachable'
          ? new Set()
          : await withConfigurationOf(containers),
      now: ports.now(),
      translate: ports.translate,
      platform: ports.platform,
    });
    if (stopping.signal.aborted) {
      return next;
    }
    const replaced = current !== undefined;
    current = next;
    if (!replaced) {
      ports.loaded();
    }
    await Promise.all(
      Object.entries(WELCOME_CONTEXT_KEYS).map(([welcome, key]) =>
        editor.setContext(key, next.welcome === welcome),
      ),
    );
    if (replaced) {
      listeners.forEach(listener => {
        listener();
      });
    }
    if (visible) {
      events.start();
    }
    return next;
  }

  const events = ports.events.watch(() => rebuild());

  /** Whether a change came while a rebuild ran, which the rebuild may have read before. */
  let changedWhileReading = false;

  function rebuild(): Promise<TargetsTree> {
    reading ??= (async () => {
      try {
        let tree = await build();
        while (changedWhileReading) {
          changedWhileReading = false;
          tree = await build();
        }
        return tree;
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  }

  const treeView = editor.createTreeView(views.targetsContainers, {
    onDidChangeTreeData: listener => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    getChildren: async node => childrenOf(current ?? (await rebuild()), node),
    getTreeItem: specOf,
  });
  function rebuildLogged(): void {
    rebuild().catch((caught: unknown) => {
      logger.error(
        `the Dev Containers view could not be rebuilt: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    });
  }

  let engineChange: {dispose(): void} | undefined;
  const visibility = treeView.onDidChangeVisibility(isVisible => {
    visible = isVisible;
    if (isVisible) {
      events.start();
      rebuildLogged();
      // A switch of the Docker context is followed only while the view is shown.
      engineChange ??= ports.onEngineChange(engineMayHaveChanged);
    } else {
      events.stop();
      engineChange?.dispose();
      engineChange = undefined;
    }
  });
  /** The window may have another engine now: the events start again and the tree is read again, unless it holds one. */
  function engineMayHaveChanged(): void {
    if (dockerConnectionOf(ports.held()) !== undefined) {
      return;
    }
    events.stop();
    const stale = reading;
    if (stale === undefined) {
      rebuildLogged();
    } else {
      stale.then(rebuildLogged, rebuildLogged);
    }
  }
  const dockerPath = ports.onDockerPathChange(engineMayHaveChanged);
  const trustGranted = ports.onTrustGranted(engineMayHaveChanged);
  return {
    refresh: async () => {
      await rebuild();
    },
    changed: async () => {
      changedWhileReading = reading !== undefined;
      await rebuild();
    },
    dispose: () => {
      if (stopping.signal.aborted) {
        return;
      }
      stopping.abort();
      events.stop();
      engineChange?.dispose();
      dockerPath.dispose();
      trustGranted.dispose();
      visibility.dispose();
      treeView.dispose();
      listeners.clear();
    },
  };
}

/** Shows the view as soon as core has registered it, looking again every second until it is there. */
export function showTargetsWhenRegistered(
  ports: TargetsViewPorts,
): TargetsView {
  let shown: TargetsView | undefined;
  const handle = whenRegistered(
    async () => {
      shown = await showTargets(ports);
      return shown;
    },
    ports,
    'Dev Containers',
  );
  return {
    ...handle,
    // A change before core has registered the view has nothing to rebuild.
    changed: async () => {
      await shown?.changed();
    },
  };
}
