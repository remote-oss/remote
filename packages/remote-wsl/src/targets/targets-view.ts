/**
 * @fileoverview The WSL Targets view and the actions on its distro rows: the tree's model, the window's
 * last read of the installed distros, read again only on the first request, on Refresh and after this window's own
 * Set as Default Distro or Delete Distro. Nothing here asks the editor for more than its ports give.
 */

import type {Logger} from 'lib-log';
import type {OpenOutcome, OpenTarget} from 'lib-authority';
import {
  type DistroInventory,
  type DistroRow,
  matchDistro,
  type MatchResult,
} from 'lib-wsl';
import {
  byDistroName,
  type DistroDescriptionTexts,
  distroDescriptionOf,
  openDistro,
} from '../commands/connect-commands.ts';
import {withoutControls} from '../text/neutral-text.ts';

/** The texts of the view in the user's language. */
interface TargetsTexts extends DistroDescriptionTexts {
  /** STR:S011. */
  connected: string;
  /** STR:S035. */
  notConnected: string;
  /** STR:S006 with `{0}` for the distro's name, filled by `deleteQuestionOf`. */
  deleteQuestion: (name: string) => string;
  /** STR:S014. */
  deleteButton: string;
}

/** What the view asks of the window and the editor. */
export interface TargetsPorts {
  inventory: Pick<DistroInventory, 'distros' | 'setDefault' | 'unregister'>;
  /** The window's remote name and the authority it is connected to, each none for a local window. */
  windowOf(): {remoteName: string | undefined; authority: string | undefined};
  /** Shows the modal question of Delete Distro with its Delete button; whether Delete was pressed. */
  confirmDelete(question: string, deleteButton: string): PromiseLike<boolean>;
  /** Opens an empty window on `authority` in `target`. */
  openRemote(authority: string, target: OpenTarget): Promise<OpenOutcome>;
  texts: TargetsTexts;
  logger: Logger;
  /** Ends the reads when the window closes. */
  cancellation: AbortSignal;
}

/** A distro row of the tree. */
export interface DistroNode {
  /** `distro:<registered name>`, stable across reads. */
  readonly id: string;
  readonly registeredName: string;
  readonly label: string;
  readonly description: string | undefined;
  readonly tooltip: string;
  /** The codicon: `vm-active` on the distro this window is connected to, else `vm`. */
  readonly icon: 'vm' | 'vm-active';
  readonly contextValue: 'activeDistro' | 'inactiveDistro';
}

/** The tree provider and the handlers of the view. */
export interface TargetsView {
  /** The distro rows, read once on the first call and then kept until the model is read again. */
  children(): Promise<readonly DistroNode[]>;
  /** Reads the model again and tells the listener of the tree. */
  refresh(): Promise<void>;
  /** Registers the listener that is called whenever the tree's rows change. */
  onDidChange(listener: () => void): {dispose(): void};
  openInCurrentWindow(node: unknown): Promise<void>;
  openInNewWindow(node: unknown): Promise<void>;
  setDefault(node: unknown): Promise<void>;
  deleteDistro(node: unknown): Promise<void>;
}

/** The distro `authority` names, through D2's match, once its `wsl+` part is taken away. */
function connectedDistroOf(
  rows: readonly DistroRow[],
  window: {remoteName: string | undefined; authority: string | undefined},
): string | undefined {
  const prefix = 'wsl+';
  if (window.remoteName !== 'wsl' || !window.authority?.startsWith(prefix)) {
    return undefined;
  }
  const matched: MatchResult = matchDistro(
    rows,
    window.authority.slice(prefix.length),
  );
  return matched.kind === 'match' ? matched.registeredName : undefined;
}

/** The tooltip of `entry`'s row: its name, its WSL version when it has one, and whether the window is connected to it. */
function tooltipOf(
  entry: DistroRow,
  connected: boolean,
  texts: TargetsTexts,
): string {
  const state = connected ? texts.connected : texts.notConnected;
  const name = withoutControls(entry.name);
  return entry.version === 'unknown'
    ? `${name} ${state}`
    : `${name} (WSL ${String(entry.version)}) ${state}`;
}

/** The rows of `rows` in the view's order (the picker's, with no default-first move), as nodes. */
function nodesOf(
  rows: readonly DistroRow[],
  window: {remoteName: string | undefined; authority: string | undefined},
  texts: TargetsTexts,
): DistroNode[] {
  const connectedName = connectedDistroOf(rows, window);
  return [...rows].sort(byDistroName).map(entry => {
    const connected = entry.name === connectedName;
    return {
      id: `distro:${entry.name}`,
      registeredName: entry.name,
      label: withoutControls(entry.name),
      description: distroDescriptionOf(entry, texts),
      tooltip: tooltipOf(entry, connected, texts),
      icon: connected ? 'vm-active' : 'vm',
      contextValue: connected ? 'activeDistro' : 'inactiveDistro',
    };
  });
}

/** The view over `ports`. */
export function createTargetsView(ports: TargetsPorts): TargetsView {
  const {inventory, logger, texts} = ports;
  const listeners = new Set<() => void>();
  const known = new WeakSet<object>();
  let nodes: readonly DistroNode[] | undefined;
  let reading: Promise<readonly DistroNode[]> | undefined;

  async function read(): Promise<readonly DistroNode[]> {
    logger.info('reading the WSL distro list for the WSL Targets view');
    const listed = await inventory.distros(
      {includeDockerDesktop: false},
      ports.cancellation,
    );
    if (listed.kind === 'rows') {
      nodes = nodesOf(listed.rows, ports.windowOf(), texts);
    } else {
      nodes = [];
      if (listed.kind !== 'noDistro') {
        const detail =
          listed.kind === 'failed' ? listed.failure.detail : listed.detail;
        logger.info(`the WSL distro list could not be read: ${detail}`);
      }
    }
    for (const node of nodes) {
      known.add(node);
    }
    return nodes;
  }

  /** Reads the model, once at a time. */
  function readOnce(): Promise<readonly DistroNode[]> {
    reading ??= read().finally(() => {
      reading = undefined;
    });
    return reading;
  }

  async function refresh(): Promise<void> {
    await readOnce();
    for (const listener of listeners) {
      listener();
    }
  }

  /** The row of a node this view gave, or none, which writes one line. */
  function rowOf(node: unknown, command: string): DistroNode | undefined {
    if (typeof node === 'object' && node !== null && known.has(node)) {
      return node as DistroNode;
    }
    logger.info(`${command} ignored: it was not given a distro row`);
    return undefined;
  }

  async function open(node: unknown, target: OpenTarget): Promise<void> {
    const chosen = rowOf(node, 'open distro');
    if (chosen !== undefined) {
      await openDistro(chosen.registeredName, target, ports);
    }
  }

  /** What a write of WSL that failed writes to the log: one line with the status when there is one. */
  function logFailure(
    what: string,
    result: Awaited<ReturnType<DistroInventory['setDefault']>>,
  ): void {
    if (result.kind === 'done') {
      return;
    }
    const detail =
      result.kind === 'failed'
        ? result.failure.detail
        : result.kind === 'refused'
          ? `exit status ${String(result.status)}: ${result.detail}`
          : 'the name is not one WSL accepts';
    logger.info(`${what} failed: ${detail}`);
  }

  return {
    async children() {
      return nodes ?? (await readOnce());
    },
    refresh,
    onDidChange(listener) {
      listeners.add(listener);
      return {
        dispose() {
          listeners.delete(listener);
        },
      };
    },
    openInCurrentWindow: node => open(node, 'current'),
    openInNewWindow: node => open(node, 'new'),
    async setDefault(node) {
      const chosen = rowOf(node, 'set default distro');
      if (chosen === undefined) {
        return;
      }
      logFailure(
        `setting ${chosen.registeredName} as the default distro`,
        await inventory.setDefault(chosen.registeredName, ports.cancellation),
      );
      await refresh();
    },
    async deleteDistro(node) {
      const chosen = rowOf(node, 'delete distro');
      if (chosen === undefined) {
        return;
      }
      const confirmed = await ports.confirmDelete(
        texts.deleteQuestion(chosen.label),
        texts.deleteButton,
      );
      if (!confirmed) {
        return;
      }
      logFailure(
        `deleting ${chosen.registeredName}`,
        await inventory.unregister(chosen.registeredName, ports.cancellation),
      );
      await refresh();
    },
  };
}
