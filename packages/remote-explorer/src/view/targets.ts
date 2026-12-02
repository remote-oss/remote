/**
 * @fileoverview The targets of the Remotes view: the "SSH" group and a row for each configured host, built from the
 * two questions put to the SSH companion. The newest build decides what is shown, whatever order the answers come in.
 */

import type {
  CompanionDetector,
  FoldersHistory,
  Registration,
} from 'lib-companion';
import {SSH_COMPANION_ID} from 'lib-companion';
import type {ClientPlatform} from 'lib-ssh';
import {
  type ActivePull,
  CONNECTED_MARKER,
  markedRowIds,
} from '../model/connected-marker.ts';
import {
  buildSshRows,
  type FolderRow,
  type HostRow,
  hostItemId,
} from '../model/ssh-group.ts';
import type {CompanionCalls} from './companion-calls.ts';

/** The "SSH" group node. */
interface GroupNode {
  readonly kind: 'sshGroup';
}

/** A recent folder or workspace of a host. */
export interface FolderNode {
  readonly kind: 'sshFolder';
  readonly folderRow: FolderRow;
}

/** A configured host, whether the window is connected to it, and its recent folders. */
export interface HostNode {
  readonly kind: 'sshHost';
  readonly hostRow: HostRow;
  readonly connected: boolean;
  readonly folders: readonly FolderNode[];
}

/** A node of the Remotes view. */
export type TargetNode = GroupNode | HostNode | FolderNode;

/** Whether a node starts expanded, collapsed or with no children to open. */
type CollapsibleState = 'expanded' | 'collapsed' | 'none';

/** What the tree shows for a node. */
export interface TargetItem {
  id: string;
  label: string;
  tooltip: string;
  description?: string;
  iconId?: string;
  /** The id of the theme color of the icon, for a row whose state is coloured. */
  iconColourId?: string;
  contextValue: string;
  collapsibleState: CollapsibleState;
}

/** The two settings of the recent folders, as their user values are: nothing is checked here. */
export interface FolderSettings {
  sortOrder: unknown;
  collapse: unknown;
}

/** What the targets are built from. */
export interface TargetsOptions {
  calls: CompanionCalls;
  detector: Pick<CompanionDetector, 'isPresent' | 'onPresenceChanged'>;
  /** Subscribes to changes of the configuration file setting. */
  configFileChanges(listener: () => void): Registration;
  /** The description of the connected row, in the user's language. */
  connectedText: string;
  /** The user's values of the two folder settings, read when a full build renders. */
  folderSettings(): FolderSettings;
  /** The client's platform, which decides how the Windows forms of a recorded path read. */
  clientPlatform: ClientPlatform;
}

/** The nodes of the Remotes view and what rebuilds them. */
export interface Targets extends Registration {
  /** The roots for `undefined`; a group's hosts once the latest build has settled; a host's folders; `[]` for a folder. */
  children(node: TargetNode | undefined): Promise<readonly TargetNode[]>;
  itemOf(node: TargetNode): TargetItem;
  /** The "SSH" group node when the value is it and the companion is present; otherwise undefined. */
  groupOf(value: unknown): GroupNode | undefined;
  /** The value itself when it is a host node of the current list; otherwise undefined. */
  hostOf(value: unknown): HostNode | undefined;
  /** The value itself when it is a folder node of the current list; otherwise undefined. */
  folderOf(value: unknown): FolderNode | undefined;
  /** Drops every row of `path` under `hostKey` at once, without reading the history again. */
  dropFolder(hostKey: string, path: string): void;
  /** A full build: the pull, then the host list. Never rejects. */
  rebuild(): Promise<void>;
  /** The host list alone. Never rejects. */
  rebuildHosts(): Promise<void>;
  onDidChange(listener: () => void): Registration;
}

/** What the view's commands use once the view is shown. */
export interface ViewSession {
  readonly targets: Targets;
  readonly calls: CompanionCalls;
}

const GROUP_ITEM: TargetItem = {
  id: 'ssh-group',
  label: 'SSH',
  tooltip: 'SSH',
  contextValue: 'remote-explorer.sshGroup',
  collapsibleState: 'expanded',
};

const HOST_CONTEXT = 'remote-explorer.sshRemoteTarget';

const FOLDER_CONTEXT = 'remote-explorer.remoteFolder';

/** The recorded paths of each host key, in the order the companion sent them and with their repeats. */
function historyMapOf(
  history: FoldersHistory,
): ReadonlyMap<string, readonly string[]> {
  return new Map(
    history.hosts.map(host => [
      host.hostKey,
      host.entries.map(entry => entry.path),
    ]),
  );
}

/** The first of equal strings, in order. */
function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** The targets of the view over the companion's answers. */
export function createTargets(options: TargetsOptions): Targets {
  const group: GroupNode = {kind: 'sshGroup'};
  const listeners = new Set<() => void>();
  let pull: ActivePull | undefined;
  /**
   * The newest pull that said the window is connected, kept for the life of the window: the host it names stays marked
   * after the connection is lost, while it reconnects and after a reconnect fails, whatever a later pull
   * says. A window whose connection never succeeded has none.
   */
  let connectedPull: ActivePull | undefined;
  let aliases: readonly string[] = [];
  let history: ReadonlyMap<string, readonly string[]> = new Map();
  let settings: FolderSettings = {sortOrder: undefined, collapse: undefined};
  let hostNodes: readonly HostNode[] = [];
  let buildNumber = 0;
  let fullBuildNumber = 0;
  let newest: Promise<void> | undefined;
  let disposed = false;

  function present(): boolean {
    return options.detector.isPresent(SSH_COMPANION_ID) === 'present';
  }

  /** New host nodes from the stored aliases and pull. */
  function makeNodes(): void {
    const rows = buildSshRows(
      distinct(aliases),
      history,
      settings.sortOrder,
      options.clientPlatform,
    );
    const marked = new Set(markedRowIds(rows, connectedPull));
    hostNodes = rows.map(hostRow => ({
      kind: 'sshHost',
      hostRow,
      connected: marked.has(hostRow.rowId),
      folders: hostRow.folders.map(folderRow => ({
        kind: 'sshFolder',
        folderRow,
      })),
    }));
  }

  /** How a host row starts: collapsed when the setting says so, else expanded when it has folders, else a leaf. */
  function hostStateOf(node: HostNode): CollapsibleState {
    if (settings.collapse) {
      return 'collapsed';
    }
    return node.folders.length > 0 ? 'expanded' : 'none';
  }

  function tell(): void {
    for (const listener of [...listeners]) {
      listener();
    }
  }

  /** Runs a build whose numbers were taken already, and stores what it supersedes when it settles. */
  async function settle(
    build: number,
    fullBuild: number | undefined,
    pullCall: ReturnType<CompanionCalls['activeRemote']> | undefined,
    historyCall: ReturnType<CompanionCalls['history']> | undefined,
    hostsCall: ReturnType<CompanionCalls['hostnames']>,
  ): Promise<void> {
    const [pullOutcome, historyOutcome, hostsOutcome] = await Promise.all([
      pullCall,
      historyCall,
      hostsCall,
    ]);
    let stored = false;
    if (build === buildNumber) {
      aliases =
        hostsOutcome.status === 'answered' ? hostsOutcome.value.hostnames : [];
      stored = true;
    }
    if (fullBuild !== undefined && fullBuild === fullBuildNumber) {
      pull =
        pullOutcome?.status === 'answered'
          ? {
              connected: pullOutcome.value.connected,
              ...(pullOutcome.value.hostKey === undefined
                ? {}
                : {hostKey: pullOutcome.value.hostKey}),
            }
          : undefined;
      if (pull?.connected === true && pull.hostKey !== undefined) {
        connectedPull = pull;
      }
      history =
        historyOutcome?.status === 'answered'
          ? historyMapOf(historyOutcome.value)
          : new Map();
      settings = options.folderSettings();
      stored = true;
    }
    if (stored && !disposed) {
      makeNodes();
      tell();
    }
  }

  /** Takes the numbers of a build and starts it; the newest build is the one `children` waits for. */
  function start(full: boolean): Promise<void> {
    if (!present()) {
      return Promise.resolve();
    }
    buildNumber += 1;
    const build = buildNumber;
    let fullBuild: number | undefined;
    let pullCall: ReturnType<CompanionCalls['activeRemote']> | undefined;
    let historyCall: ReturnType<CompanionCalls['history']> | undefined;
    if (full) {
      fullBuildNumber += 1;
      fullBuild = fullBuildNumber;
      pullCall = options.calls.activeRemote();
      historyCall = options.calls.history();
    }
    const running = settle(
      build,
      fullBuild,
      pullCall,
      historyCall,
      options.calls.hostnames(),
    );
    newest = running;
    void running.then(() => {
      if (newest === running) {
        newest = undefined;
      }
    });
    return running;
  }

  const presence = options.detector.onPresenceChanged(() => {
    if (!disposed) {
      void start(true);
    }
  });
  const configuration = options.configFileChanges(() => {
    if (!disposed) {
      void start(false);
    }
  });

  return {
    children: async node => {
      if (node === undefined) {
        return present() ? [group] : [];
      }
      if (node.kind === 'sshFolder') {
        return [];
      }
      if (node.kind === 'sshHost') {
        return node.folders;
      }
      await newest;
      return hostNodes;
    },
    itemOf: node => {
      if (node.kind === 'sshGroup') {
        return {...GROUP_ITEM};
      }
      if (node.kind === 'sshFolder') {
        const {folderRow} = node;
        return {
          id: folderRow.rowId,
          label: folderRow.label,
          description: folderRow.description,
          tooltip: folderRow.tooltip,
          contextValue: FOLDER_CONTEXT,
          collapsibleState: 'none',
        };
      }
      return {
        // Core keeps a row's expansion by its id, so a host that gains its first folder, or loses its last, is a new row:
        // it starts as its state says, and not as the leaf it was.
        id: hostItemId(node.hostRow.rowId, node.folders.length > 0),
        label: node.hostRow.alias,
        tooltip: node.hostRow.alias,
        ...(node.connected ? {description: options.connectedText} : {}),
        iconId: node.connected ? CONNECTED_MARKER.icon : 'vm',
        ...(node.connected ? {iconColourId: CONNECTED_MARKER.colour} : {}),
        contextValue: HOST_CONTEXT,
        collapsibleState: hostStateOf(node),
      };
    },
    groupOf: value => (value === group && present() ? group : undefined),
    hostOf: value => hostNodes.find(node => node === value),
    folderOf: value =>
      hostNodes.flatMap(node => node.folders).find(node => node === value),
    dropFolder: (hostKey, path) => {
      if (disposed) {
        return;
      }
      history = new Map(history).set(
        hostKey,
        (history.get(hostKey) ?? []).filter(entry => entry !== path),
      );
      makeNodes();
      tell();
    },
    rebuild: () => start(true),
    rebuildHosts: () => start(false),
    onDidChange: listener => {
      listeners.add(listener);
      return {
        dispose: () => {
          listeners.delete(listener);
        },
      };
    },
    dispose: () => {
      disposed = true;
      presence.dispose();
      configuration.dispose();
      listeners.clear();
    },
  };
}
